import { Buffer } from 'node:buffer';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { appendFileSync, mkdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, sep } from 'node:path';
import process from 'node:process';
import { URL } from 'node:url';
import { WebSocketServer } from 'ws';
import {
  BRIDGE_PATH,
  CONNECTOR_VERSION,
  DEFAULT_PORT,
  DEFAULT_SITE,
  NOT_CONNECTED_ERROR,
  REJECT_CLOSE_CODE,
  RELOAD_DEFERRED_TYPE,
  SOURCE_EXTENSION_DIR,
  dataFolderFromEnv,
  findDataFolder,
  isSite,
  loadKeepChats,
  loadPairedExtension,
  loadRunningBuild,
  reloadPageUrl,
  saveAnswer,
  savePairedExtension,
  sameCodeBuild,
  saveRunningBuild,
  syncExtension,
  writeBootstrap,
} from './config.mjs';
import { createBrowserController } from './browser.mjs';
import {
  FILES_FEATURE,
  checkFiles,
  fileFrames,
  fileMeta,
  readAttachment,
  uploadAllowanceMs,
} from './attachments.mjs';

const NORMAL_TIMEOUT_MS = 5 * 60 * 1000;
const DEEP_TIMEOUT_MS = 60 * 60 * 1000;
const WAITING_STEP = '等 Chrome 里的扩展连上';
const DISCONNECT_ERROR = '扩展断开了';
// 扩展握手没报认附件：这种老扩展收到附件题会只发提示词、把附件丢掉，不派给它。
const OLD_EXTENSION_FILES_ERROR =
  'Chrome 里的 Gemini 扩展是旧版、不认附件：重启一次 Chrome（全部窗口关掉再打开）让扩展换上新代码再交';
const CLOSE_ERROR = '连接器已关闭';
const RATE_LIMIT_ERROR = 'Gemini 提示限流，已改成一次只跑一件';
const RATE_LIMIT_ERROR_SEARCH = '谷歌搜索提示限流，已改成一次只跑一件';
const DEFAULT_MAX_TABS = 3;
const CLIENT_PATH = '/gemini-client';
// 一次 wait 最多盯 9 分钟：低于客户端每次工具调用的墙钟上限，到点先回去让调用方再调一次。
const WAIT_MAX_MS = 9 * 60 * 1000;
const WAIT_DEFAULT_MS = 5 * 60 * 1000;
// 深度研究回传拟定方案后等调用方审核：等的是人，不按交题超时算。
const PLAN_REVIEW_TIMEOUT_MS = 2 * 60 * 60 * 1000;
// 后台开浏览器（browser.mjs）：题来了扩展没连上就开，冷启动加扩展连上一般十几秒，最多等这么久。
const BROWSER_CONNECT_WAIT_MS = 90 * 1000;
// 最后一件交回、也没有排队和等审方案的题，再等这么久就关掉风自己起的 Chrome（收回报告后自动关闭以省内存）；
// 留这一小会儿只为接住紧跟着的下一题，不用关了又开。
const BROWSER_IDLE_CLOSE_MS = 15 * 1000;
// 让扩展关浏览器后它不回话（老版本扩展不认这条）就别再等，后面的题照常派。
const BROWSER_CLOSE_REPLY_MS = 10 * 1000;
// 连上来的扩展版本比稳定目录里的旧：让它重载用上新代码；它不认重载（老版本）就等这么久照常派题。
const RELOAD_SETTLE_MS = 8 * 1000;
// 扩展回 reload-deferred、连接器这头却已经没题了（扩展还在删会话收尾）：隔这么久再补发一次 reload。
const RELOAD_RETRY_MS = 10 * 1000;
// 让扩展换新代码它没换上（不认 reload 的老扩展，或重载后还是旧代码）：状态里带这句，提示重启一次 Chrome。
const STALE_EXTENSION_NOTICE =
  'Chrome 里的 Gemini 扩展还在跑旧代码、没能自己换新：重启一次 Chrome（全部窗口关掉再打开）就生效';
const LAUNCHING_STEP = '正在后台打开 Chrome';
const CLOSING_STEP = '等上一轮的 Chrome 关完再重新打开';
const BROWSER_NO_EXTENSION_ERROR =
  '已在后台打开 Chrome，但扩展 90 秒内没连上：确认 Chrome 里的「风 · Gemini 助手」扩展已装、已开';
const BROWSER_RUNNING_NO_EXTENSION_ERROR =
  'Chrome 开着，但里面的 Gemini 扩展 90 秒内没连上：确认扩展已装、已开';

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function tokenEquals(input, expected) {
  const a = Buffer.from(String(input ?? ''), 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function isLoopbackOrigin(origin) {
  // 本机非浏览器进程通常不带 Origin；浏览器带的话只认 127.0.0.1。
  if (origin === undefined) return true;
  if (typeof origin !== 'string') return false;
  try {
    return new URL(origin).hostname === '127.0.0.1';
  } catch {
    return false;
  }
}

function send(ws, payload) {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(payload));
}

function readFrame(data) {
  try {
    const text = typeof data === 'string' ? data : data.toString('utf8');
    const payload = JSON.parse(text);
    if (isRecord(payload)) return payload;
  } catch {
    // 坏帧当作没收到，不回、不报错。
  }
  return null;
}

function pad(value) {
  return String(value).padStart(2, '0');
}

/** 流水行首的时间戳：到毫秒，同一题里几个信号的先后一眼能看出来。 */
function traceStamp(now) {
  return (
    now.getFullYear() +
    '-' +
    pad(now.getMonth() + 1) +
    '-' +
    pad(now.getDate()) +
    ' ' +
    pad(now.getHours()) +
    ':' +
    pad(now.getMinutes()) +
    ':' +
    pad(now.getSeconds()) +
    '.' +
    String(now.getMilliseconds()).padStart(3, '0')
  );
}

/** 给了正整数毫秒就用它，否则用默认值。 */
function positiveMs(value, fallback) {
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

export async function createBridge(options) {
  const {
    port,
    extensionDir,
    saveDir,
    stateDir: stateDirOption,
    logDir: logDirOption,
    token,
    maxTabs: maxTabsOption,
    writePairing: writePairingOption,
    autoBrowser,
    browser: browserOption,
    session: sessionOption,
    timing: timingOption,
  } = options;
  // 几段等待的时长：默认照上面的常量；单测传短的，不真等几十秒。
  const timing = {
    connectWaitMs: positiveMs(timingOption?.connectWaitMs, BROWSER_CONNECT_WAIT_MS),
    idleCloseMs: positiveMs(timingOption?.idleCloseMs, BROWSER_IDLE_CLOSE_MS),
    closeReplyMs: positiveMs(timingOption?.closeReplyMs, BROWSER_CLOSE_REPLY_MS),
    reloadSettleMs: positiveMs(timingOption?.reloadSettleMs, RELOAD_SETTLE_MS),
    reloadRetryMs: positiveMs(timingOption?.reloadRetryMs, RELOAD_RETRY_MS),
  };
  // 口令和配对落 stateDir；回答落 saveDir。没显式给 stateDir 时跟 saveDir 走（单测、单独调试）。
  const stateDir =
    typeof stateDirOption === 'string' && stateDirOption !== '' ? stateDirOption : saveDir;
  // 写不写配对由门面定（client.mjs 的 takeLocal）：占住扩展会指过来的那个端口的连接器才写——
  // 默认端口，或 .连接器/端口 记下的端口；默认端口被别的程序占着、往后换到空端口占住的，也写并记下新端口。
  // 显式给了别的端口（--port / PORT）临时起的连接器不写：它一写，退出后扩展就指着没人听的端口
  // （12-04 那次引导文件被临时连接器改成 18766 就是这么来的）。没经门面直接建桥时才按是不是默认端口兜底。
  const writePairing =
    typeof writePairingOption === 'boolean' ? writePairingOption : port === DEFAULT_PORT;
  if (!writePairing) {
    process.stderr.write(
      'Gemini 连接器：端口 ' +
        port +
        ' 不是扩展指向的端口，不刷新扩展目录和 bootstrap.js（配对由扩展指向的那个端口上的连接器维护：默认 ' +
        DEFAULT_PORT +
        '，被占时是 .连接器/端口 里记下的端口）。\n',
    );
  }
  // 每题流水落 风数据目录/缓存/日志/gemini-<日期>.log：按天一份、一题一个编号。
  // 只记到了哪一步、按哪个信号判的完成、正文多长，不记提问和回答正文。
  // 只有回答真的落在这个数据文件夹里时才写：单测、单独调试把回答指到临时目录，
  // 往用户的数据文件夹里塞流水只会添乱，那种情况不写（logDir 显式给定时除外）。
  const dataFolder = dataFolderFromEnv() ?? findDataFolder();
  const insideDataFolder =
    dataFolder !== undefined && (saveDir === dataFolder || saveDir.startsWith(dataFolder + sep));
  const logDir =
    logDirOption === false
      ? ''
      : typeof logDirOption === 'string' && logDirOption !== ''
        ? logDirOption
        : insideDataFolder
          ? join(dataFolder, '缓存', '日志')
          : '';
  let logDirReady = false;
  let maxTabs =
    Number.isInteger(maxTabsOption) && maxTabsOption >= 1 ? maxTabsOption : DEFAULT_MAX_TABS;
  const wss = new WebSocketServer({ noServer: true });
  const server = createServer();
  let current = null;
  let connected = false;
  let version = '';
  // 连上来的扩展握手时报的能力（如 files）：没报 files 的扩展不派附件题。
  let features = new Set();
  // 最近一次交题暴露的问题：'' / 'not-logged-in' / 'page-error'；status 原样报给本机代问。
  let problem = '';
  let seq = 0;
  // 本次连接器的会话号：题目编号带上它，连接器重启后编号又从 1 起，旧标签页回报的 1 号也对不上新 1 号。
  // 默认每次启动随机 6 位十六进制；单测可传空串，编号就是 1、2、3。
  const session =
    typeof sessionOption === 'string' ? sessionOption : randomBytes(3).toString('hex');
  const idOf = (tail) => (session === '' ? String(tail) : session + '-' + String(tail));
  let disposed = false;
  const jobs = [];
  const runningJobs = new Map();
  const byId = new Map();
  // 后台开关浏览器：显式传 browser 的用它（单测传假的）；真机那套只给写配对的连接器用——
  // 扩展只连配对文件里写的那个连接器，别的连接器（临时端口、单测拉起的进程）开了 Chrome 也等不到扩展，
  // 白开一个浏览器还可能抢到前台，所以不写配对就不开。
  const browser =
    browserOption !== undefined && browserOption !== null
      ? browserOption
      : autoBrowser === true && writePairing
        ? createBrowserController({ stateDir })
        : null;
  let launching = false;
  let launchedThisTime = false;
  let connectTimer;
  let idleTimer;
  let closeTimer;
  let closing = false;
  let closeRequestId = '';
  let closeSeq = 0;
  let closedPromise = null;
  // 稳定目录里扩展的代码版本（清单版本加代码指纹，config.mjs 的 buildStamp）；
  // 连上来的扩展报的对不上（或压根没报），就是 Chrome 还在用旧代码。
  let expectedBuild = '';
  // 已经为哪个版本让扩展换过新（发过 reload，或后台开浏览器时带了换新代码页）：每个版本只要一次。
  let reloadAsked = '';
  let reloadTimer;
  // 扩展回了 reload-deferred（手上有题）：等题收完补发。
  let reloadDeferred = false;
  let reloadRetryTimer;
  // 这次后台开浏览器带了换新代码页当起始页：扩展连上来还是旧代码时，那一页自己会重载，不另发 reload。
  let launchedWithReload = false;
  // 给状态的提示：扩展没换上新代码时提示重启一次 Chrome。
  let notice = '';

  const ready = new Promise((resolveReady) => {
    server.once('error', (error) => resolveReady(error));
    server.listen(port, '127.0.0.1', () => resolveReady(null));
  });
  const listenError = await ready;
  if (listenError !== null) {
    try {
      wss.close();
    } catch {
      /* 忽略 */
    }
    if (listenError.code === 'EADDRINUSE') {
      // 只说端口被占：占着的是不是 Gemini 连接器，由门面探过 /gemini-client 再定（client.mjs）。
      throw Object.assign(new Error('端口 ' + port + ' 被占着'), { code: 'EADDRINUSE' });
    }
    throw listenError;
  }
  server.on('error', () => undefined);
  // 普通 HTTP 请求（含根路径 /）不是 WebSocket 端点：以前这里没处理器，fetch 一问就永远挂着。
  // 立刻回一个非 200 和原因，别让探测干等扩展握手到超时。
  server.on('request', (_req, res) => {
    const body =
      NOT_CONNECTED_ERROR +
      '\n这个地址只接受 WebSocket 连接（' +
      BRIDGE_PATH +
      '、' +
      CLIENT_PATH +
      '），请用 MCP 走连接器。';
    res.writeHead(503, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Content-Length': Buffer.byteLength(body),
    });
    res.end(body);
  });
  try {
    if (writePairing) {
      // 先把扩展代码刷到稳定目录，再写配对文件：两者都在换版碰不到的地方。
      const synced = syncExtension(SOURCE_EXTENSION_DIR, extensionDir);
      expectedBuild = typeof synced.build === 'string' ? synced.build : '';
      writeBootstrap(extensionDir, port, token);
    }
  } catch (error) {
    try {
      wss.close();
    } catch {
      /* 忽略 */
    }
    try {
      server.close();
    } catch {
      /* 忽略 */
    }
    throw error;
  }

  /** 写一条流水。日志写不了（目录只读、磁盘满）也不能把交题带崩，吞掉就好。 */
  function trace(job, phase, detail) {
    if (logDir === '' || job === undefined) return;
    const now = new Date();
    const date = now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate());
    const extra = typeof detail === 'string' && detail !== '' ? ' ' + detail : '';
    const line = traceStamp(now) + ' #' + job.id + ' ' + phase + extra + '\n';
    try {
      if (!logDirReady) {
        mkdirSync(logDir, { recursive: true });
        logDirReady = true;
      }
      appendFileSync(join(logDir, 'gemini-' + date + '.log'), line, 'utf8');
    } catch {
      /* 写不进流水就不写，交题照旧 */
    }
  }

  /** 浏览器和扩展这一层的事（开浏览器、扩展换新代码）记到手上每件没完的题下面，排查时按题号就能看全。 */
  function traceOpen(phase, detail) {
    for (const job of jobs) {
      if (job.status === 'queued' || job.status === 'running' || job.status === 'awaiting_plan') {
        trace(job, phase, detail);
      }
    }
  }

  // 最多同时放行 maxTabs 件；限流时把 maxTabs 压到 1，正在跑的不打断，后续排队来。
  function pump() {
    // 正在关浏览器、或等扩展重载换新代码时先不派，免得题交给马上要没的标签页。
    if (disposed || !connected || current === null || closing || reloadTimer !== undefined) return;
    while (runningJobs.size < maxTabs) {
      const job = jobs.find((item) => item.status === 'queued');
      if (job === undefined) return;
      // 带附件的题先把文件读进来：老扩展不认附件、文件交题后被删被改，都当场判失败，不派半截题。
      const attached = readJobFiles(job);
      if (attached.error !== '') {
        runningJobs.set(job.id, job);
        finish(job, 'failed', { error: attached.error });
        continue;
      }
      job.status = 'running';
      job.step = '';
      runningJobs.set(job.id, job);
      const limit = (job.deepResearch ? DEEP_TIMEOUT_MS : NORMAL_TIMEOUT_MS) + job.uploadTimeoutMs;
      job.timer = globalThis.setTimeout(() => {
        if (job.status === 'running') finish(job, 'failed', { error: 'timeout' });
      }, limit);
      send(current, {
        type: 'ask',
        id: job.id,
        prompt: job.prompt,
        deepResearch: job.deepResearch,
        site: job.site,
        deleteChat: job.deleteChat,
        ...(job.files.length > 0
          ? { files: job.files.map(fileMeta), uploadTimeoutMs: job.uploadTimeoutMs }
          : {}),
      });
      // 附件内容紧跟 ask 按段发：同一条连接保序，扩展收齐了才把题交给页面。
      for (const frames of attached.frames) {
        for (const frame of frames) {
          if (current !== null && current.readyState === current.OPEN) current.send(frame);
        }
      }
      // 开页：这一题从这儿起在 Chrome 里有了自己的标签页。
      trace(
        job,
        '开页',
        'site=' +
          job.site +
          ' 深度研究=' +
          (job.deepResearch ? '是' : '否') +
          (job.files.length > 0
            ? ' 附件=' + job.files.length + ' 个 共 ' + attached.bytes + ' 字节'
            : ''),
      );
    }
  }

  /**
   * 派题前读附件：回 { error, frames, bytes }。不认附件的老扩展、读不出来的文件都回 error（中文原因）。
   * 没附件回空 frames。分段帧在这里一次切好，每帧不超过单条消息上限（attachments.mjs）。
   */
  function readJobFiles(job) {
    if (job.files.length === 0) return { error: '', frames: [], bytes: 0 };
    if (!features.has(FILES_FEATURE))
      return { error: OLD_EXTENSION_FILES_ERROR, frames: [], bytes: 0 };
    const frames = [];
    let bytes = 0;
    try {
      job.files.forEach((file, index) => {
        const data = readAttachment(file);
        if (data.length !== file.size) {
          // 大小变了：段数和交题时报给扩展的对不上，按变了之后的算。
          file.size = data.length;
        }
        bytes += data.length;
        frames.push(fileFrames(job.id, index, data));
      });
    } catch (error) {
      return {
        error: error instanceof Error ? error.message : String(error),
        frames: [],
        bytes: 0,
      };
    }
    return { error: '', frames, bytes };
  }

  function finish(job, status, fields) {
    if (job.timer !== undefined) {
      globalThis.clearTimeout(job.timer);
      job.timer = undefined;
    }
    job.status = status;
    if (typeof fields.step === 'string') job.step = fields.step;
    if (typeof fields.answer === 'string') job.answer = fields.answer;
    if (Array.isArray(fields.links)) job.links = fields.links;
    if (typeof fields.error === 'string') job.error = fields.error;
    if (typeof fields.file === 'string') job.file = fields.file;
    runningJobs.delete(job.id);
    if (status === 'done') {
      trace(job, '交回回答', '正文长度=' + job.answer.length);
    } else if (status === 'failed') {
      trace(job, '失败', '原因=' + (job.error !== '' ? job.error : '扩展没给原因'));
    }
    wakeWaiters(job);
    // 扩展先前说手上有题、重载往后放：最后一件收完就补发，补发后先不派新题（pump 等重载落定）。
    resendDeferredReload();
    pump();
    scheduleIdleClose();
  }

  /** 扩展手上还有没收完的题（在跑的、等审方案的）：这时让它重载会把题丢掉。 */
  function hasBusyJobs() {
    return (
      runningJobs.size > 0 ||
      jobs.some((item) => item.status === 'running' || item.status === 'awaiting_plan')
    );
  }

  function clearReloadTimer() {
    if (reloadTimer !== undefined) {
      globalThis.clearTimeout(reloadTimer);
      reloadTimer = undefined;
    }
  }

  function clearReloadRetry() {
    if (reloadRetryTimer !== undefined) {
      globalThis.clearTimeout(reloadRetryTimer);
      reloadRetryTimer = undefined;
    }
  }

  /** 扩展没换上新代码：状态里带上提示，流水和日志各记一次。 */
  function markStale() {
    if (notice === STALE_EXTENSION_NOTICE) return;
    notice = STALE_EXTENSION_NOTICE;
    traceOpen('扩展换新代码', '没换上，需重启一次 Chrome');
    process.stderr.write('Gemini 连接器：' + STALE_EXTENSION_NOTICE + '。\n');
  }

  /**
   * 等重载落定：真重载了连接会断（drop 里清掉这个计时器）；到点连接还是这一条、扩展也没说往后放，
   * 就是不认 reload 的老扩展（或换新代码页没能重载），写提示。先不派题，到点照常派。
   */
  function awaitReload(ws) {
    clearReloadTimer();
    reloadTimer = globalThis.setTimeout(() => {
      reloadTimer = undefined;
      if (disposed) return;
      if (current === ws && !reloadDeferred) markStale();
      pump();
    }, timing.reloadSettleMs);
  }

  /** 让扩展重载换新代码：扩展自开换新代码页（reload.html）去重载。 */
  function requestReload(ws) {
    reloadAsked = expectedBuild;
    reloadDeferred = false;
    clearReloadRetry();
    traceOpen('扩展换新代码', '让扩展重载');
    send(ws, { type: 'reload', version: expectedBuild });
    awaitReload(ws);
  }

  /** 先前被往后放的重载：连着、没在关浏览器、手上没题了才补发；补发了回 true。 */
  function resendDeferredReload() {
    if (!reloadDeferred || disposed || closing || !connected || current === null) return false;
    if (hasBusyJobs()) return false;
    requestReload(current);
    return true;
  }

  function hasActiveJobs() {
    return jobs.some(
      (item) =>
        item.status === 'queued' || item.status === 'running' || item.status === 'awaiting_plan',
    );
  }

  function failQueued(error) {
    for (const job of jobs.filter((item) => item.status === 'queued')) {
      finish(job, 'failed', { error });
    }
  }

  function clearConnectTimer() {
    if (connectTimer !== undefined) {
      globalThis.clearTimeout(connectTimer);
      connectTimer = undefined;
    }
  }

  /**
   * 题来了扩展没连上：Chrome 没开就后台开（不抢前台），开着就等扩展自己连回来；
   * 等满 BROWSER_CONNECT_WAIT_MS 还没连上，把排着的题报错退回，不让调用方干等。
   */
  function ensureBrowser() {
    if (browser === null || disposed || (connected && current !== null)) return;
    if (connectTimer === undefined) {
      connectTimer = globalThis.setTimeout(() => {
        connectTimer = undefined;
        if (connected && current !== null) return;
        failQueued(
          launchedThisTime ? BROWSER_NO_EXTENSION_ERROR : BROWSER_RUNNING_NO_EXTENSION_ERROR,
        );
      }, timing.connectWaitMs);
    }
    if (launching || closing) return;
    launching = true;
    // 上回握手时 Chrome 还在跑旧后台代码（或从没确认过新代码生效）：这次开浏览器先打开换新代码页，
    // 让扩展重载、按磁盘上的新代码重新注册；已确认生效就正常开。
    let startUrl = '';
    if (expectedBuild !== '' && writePairing) {
      let confirmed;
      try {
        confirmed = loadRunningBuild(stateDir);
      } catch {
        confirmed = '';
      }
      if (!sameCodeBuild(confirmed, expectedBuild)) startUrl = reloadPageUrl(extensionDir);
    }
    Promise.resolve()
      .then(() => browser.ensureOpen({ startUrl }))
      .then(
        (outcome) => {
          launching = false;
          if (disposed) return;
          const error = typeof outcome?.error === 'string' ? outcome.error : '';
          if (error !== '') {
            traceOpen('开浏览器', '失败：' + error);
            clearConnectTimer();
            failQueued(error);
            return;
          }
          if (outcome?.launched === true) {
            launchedThisTime = true;
            launchedWithReload = startUrl !== '';
            traceOpen(
              '开浏览器',
              '已在后台打开' + (startUrl !== '' ? '，先换扩展新代码 版本=' + expectedBuild : ''),
            );
          } else {
            traceOpen('开浏览器', '已有 Chrome 在跑，不另开，等扩展连上');
          }
          for (const job of jobs) {
            if (job.status === 'queued') job.step = WAITING_STEP;
          }
        },
        (error) => {
          launching = false;
          if (disposed) return;
          clearConnectTimer();
          failQueued(
            '后台打开 Chrome 失败：' + (error instanceof Error ? error.message : String(error)),
          );
        },
      );
  }

  function cancelIdleClose() {
    if (idleTimer !== undefined) {
      globalThis.clearTimeout(idleTimer);
      idleTimer = undefined;
    }
  }

  /** 题都做完了：等一小会儿还没有新题，就关掉风自己起的 Chrome；有题在排、在跑、在等审方案都不关。 */
  function scheduleIdleClose() {
    if (browser === null || disposed || closing) return;
    if (hasActiveJobs()) {
      cancelIdleClose();
      return;
    }
    if (idleTimer !== undefined) return;
    idleTimer = globalThis.setTimeout(() => {
      idleTimer = undefined;
      void closeIfIdle();
    }, timing.idleCloseMs);
  }

  /** 标记在、那个 Chrome 还活着才算风起的；查不准按不是算，宁可不关。 */
  async function oursNow() {
    if (browser === null) return false;
    try {
      return (await browser.isOurs()) === true;
    } catch {
      return false;
    }
  }

  /**
   * 关掉风自己起的 Chrome：先核 isOurs（只看标记文件会去关别人的 Chrome），再让扩展关窗口；
   * 扩展没连上就没回执可等，直接按进程关，同样只关 isOurs 认准的那个。
   */
  async function closeIfIdle() {
    if (browser === null || disposed || closing || hasActiveJobs()) return;
    if (!(await oursNow())) return;
    if (disposed || closing || hasActiveJobs()) return;
    if (!connected || current === null) {
      // 扩展没连上（或刚断线）：等不到回执，走进程级兜底，别让风起的 Chrome 一直开着。
      await Promise.resolve()
        .then(() => browser.ensureClosed())
        .catch(() => false);
      return;
    }
    closing = true;
    closedPromise = null;
    closeRequestId = idOf('close-' + String(++closeSeq));
    send(current, { type: 'close-browser', id: closeRequestId });
    // 扩展不回话：多半是还没换上新代码的老扩展，不认这条；别让后面的题一直排着。
    closeTimer = globalThis.setTimeout(() => {
      closeTimer = undefined;
      if (!closing) return;
      closing = false;
      pump();
    }, timing.closeReplyMs);
  }

  /** 等扩展回话：回执到了（closing 变回 false）或扩展说在关（closedPromise 有了）就往下走，最多等 limitMs。 */
  async function waitCloseReply(limitMs) {
    const deadline = Date.now() + limitMs;
    while (closing && closedPromise === null && Date.now() < deadline) {
      await new Promise((resolveWait) => globalThis.setTimeout(resolveWait, 20));
    }
  }

  /** 上一轮的 Chrome 还在退（扩展没回执就断了线）：等它退完再办下一件事，别在它退的时候又开一个。 */
  function whenClosed(then) {
    const pending = closedPromise;
    if (pending === null) {
      then();
      return;
    }
    void pending.then(() => {
      closedPromise = null;
      if (disposed) return;
      then();
    });
  }

  function clearCloseTimer() {
    if (closeTimer !== undefined) {
      globalThis.clearTimeout(closeTimer);
      closeTimer = undefined;
    }
  }

  // 等着的调用方就在 finish() 这一下被叫醒，回答写完当场拿到全文。
  function wakeWaiters(job) {
    const waiters = Array.from(job.waiters);
    job.waiters.clear();
    for (const wake of waiters) wake();
  }

  function ask(prompt, deepResearch = false, site = DEFAULT_SITE, files = undefined) {
    if (typeof prompt !== 'string' || prompt.trim() === '') {
      return { status: 'failed', error: 'prompt 不能为空' };
    }
    const wantSite = site === undefined || site === null ? DEFAULT_SITE : String(site);
    if (!isSite(wantSite)) {
      return { status: 'failed', error: 'site 只能是 gemini 或 search' };
    }
    // 附件交题时就查：超出个数、大小、类型，路径不对，当场报错，不排队。
    const checked = checkFiles(files, wantSite);
    if (!checked.ok) return { status: 'failed', error: checked.error };
    const linked = connected && current !== null;
    // 没开自动开浏览器时照旧当场报没连上；开了就先排上，后台开 Chrome 等扩展连上再派。
    if (!linked && browser === null) {
      return { status: 'failed', error: NOT_CONNECTED_ERROR };
    }
    const id = idOf(++seq);
    const job = {
      id,
      prompt,
      deepResearch: wantSite === 'gemini' && deepResearch === true,
      site: wantSite,
      // 用完删会话：插件设置每题现读，设置页一改下一题就照新的来；谷歌搜索 AI 模式没有会话可删。
      deleteChat: wantSite === 'gemini' && !loadKeepChats(stateDir),
      files: checked.files,
      uploadTimeoutMs:
        checked.files.length > 0
          ? uploadAllowanceMs(checked.files.reduce((sum, file) => sum + file.size, 0))
          : 0,
      status: 'queued',
      step: '',
      answer: '',
      links: [],
      plan: '',
      error: '',
      file: '',
      timer: undefined,
      waiters: new Set(),
    };
    byId.set(id, job);
    jobs.push(job);
    cancelIdleClose();
    if (closing) {
      // 上一轮用完的 Chrome 正在关：等它关完（连接断开时）再重新打开派这件。
      job.step = CLOSING_STEP;
    } else if (!linked) {
      job.step = LAUNCHING_STEP;
      // 上一轮的 Chrome 还在退（扩展没回执就断了线）：等它退完再开，不然会以为 Chrome 还开着、干等扩展。
      whenClosed(() => {
        if (connected && current !== null) pump();
        else if (jobs.some((item) => item.status === 'queued')) ensureBrowser();
      });
    } else {
      pump();
    }
    return { id };
  }

  function result(id) {
    const job = byId.get(String(id));
    if (job === undefined) return { status: 'failed', error: '没有这个编号' };
    const out = { status: job.status };
    if ((job.status === 'queued' || job.status === 'running') && job.step !== '') {
      out.step = job.step;
    }
    // 深度研究先回拟定方案：调用方拿到 plan 决定「开始研究」还是提修改意见。
    if (job.status === 'awaiting_plan') {
      out.plan = job.plan;
      if (job.step !== '') out.step = job.step;
    }
    if (job.status === 'done') {
      out.answer = job.answer;
      out.links = job.links;
      if (job.file !== '') out.file = job.file;
    } else if (job.status === 'failed') {
      out.error = job.error;
    }
    return out;
  }

  // 盯着一个 job：done/failed 立刻返回，等满 maxWaitMs 还没好就返回当前状态（running/queued）。
  function wait(id, maxWaitMs) {
    const key = String(id);
    const job = byId.get(key);
    if (job === undefined) return Promise.resolve({ status: 'failed', error: '没有这个编号' });
    // 等审核方案时也当场返回，别让调用方干等超时。
    if (job.status === 'done' || job.status === 'failed' || job.status === 'awaiting_plan') {
      return Promise.resolve(result(key));
    }
    const limit =
      Number.isFinite(maxWaitMs) && maxWaitMs > 0
        ? Math.min(maxWaitMs, WAIT_MAX_MS)
        : WAIT_DEFAULT_MS;
    return new Promise((resolveWait) => {
      let timer;
      const wake = () => {
        globalThis.clearTimeout(timer);
        job.waiters.delete(wake);
        resolveWait(result(key));
      };
      timer = globalThis.setTimeout(() => {
        job.waiters.delete(wake);
        resolveWait(result(key));
      }, limit);
      job.waiters.add(wake);
    });
  }

  /**
   * 审核完方案交给扩展去办：action 是 start（点「开始研究」等最终报告落盘）或
   * revise（点「修改方案」并把 feedback 发回同一会话，等新方案再回传）。
   */
  function planAction(id, action, feedback) {
    const job = byId.get(String(id));
    if (job === undefined) return { status: 'failed', error: '没有这个编号' };
    if (job.status !== 'awaiting_plan') return { status: 'failed', error: '这件不在等方案审核' };
    const act = String(action ?? '');
    if (act !== 'start' && act !== 'revise') {
      return { status: 'failed', error: 'action 只能是 start 或 revise' };
    }
    if (!connected || current === null) return { status: 'failed', error: NOT_CONNECTED_ERROR };
    const note = typeof feedback === 'string' ? feedback : '';
    job.status = 'running';
    job.step = act === 'start' ? '点开始研究' : '按意见改方案';
    if (job.timer !== undefined) {
      globalThis.clearTimeout(job.timer);
      job.timer = undefined;
    }
    job.timer = globalThis.setTimeout(() => {
      if (job.status === 'running') finish(job, 'failed', { error: 'timeout' });
    }, DEEP_TIMEOUT_MS);
    send(current, { type: 'plan-action', id: job.id, action: act, feedback: note });
    return { status: 'running', step: job.step };
  }

  function isConnected() {
    return connected;
  }

  // 给本机代问问状态：不碰扩展、不交题，只回本进程记着的连接和问题。
  function status(withConnectorVersion = false) {
    const out = { connected: connected && current !== null, problem, version };
    // 老客户端的 status 帧仍是三件；本机探针带上标记才多报连接器版本。
    if (withConnectorVersion === true) out.connectorVersion = CONNECTOR_VERSION;
    // 扩展没换上新代码：给本机探针带一句提示（需重启一次 Chrome）；没有就不带，老三件不受影响。
    if (withConnectorVersion === true && notice !== '') out.notice = notice;
    // 本机探针带上这个连接器认的能力：代问方交附件题前先看对端认不认 files，老连接器会把附件丢掉。
    if (withConnectorVersion === true) out.features = [FILES_FEATURE];
    return out;
  }

  wss.on('connection', (ws) => {
    ws.on('message', (data) => {
      const payload = readFrame(data);
      if (payload === null) return;
      switch (payload['type']) {
        case 'hello':
          current = ws;
          connected = true;
          clearConnectTimer();
          if (typeof payload['version'] === 'string') version = payload['version'];
          features = new Set(
            Array.isArray(payload['features'])
              ? payload['features'].filter((item) => typeof item === 'string')
              : [],
          );
          send(ws, { type: 'hello-ok' });
          // 后台脚本报的代码版本（src/build.js，版本加代码指纹）：和稳定目录里的一样就记下「新代码已生效」；
          // 对不上（或压根没报）说明 Chrome 还在跑旧代码（清单版本会跟着磁盘变，后台脚本不会，所以只认这个）。
          {
            // 压根不带 build 的是还不会报版本的老后台脚本：它也不认 reload，发了也白发，
            // 直接写提示（重启一次 Chrome 才换得上），题照常派。带了 build 却是空串（版本文件没载上）
            // 或对不上的，都让它重载。
            const hasBuild = typeof payload['build'] === 'string';
            const build = hasBuild ? payload['build'] : '';
            // 只比代码指纹：清单版本号对不上、指纹一样的是同一份代码（见 sameCodeBuild）。
            const stale = expectedBuild !== '' && !sameCodeBuild(build, expectedBuild);
            const startedWithReload = launchedWithReload;
            launchedWithReload = false;
            traceOpen(
              '扩展连上',
              '代码版本=' +
                (build === '' ? '未知' : build) +
                (expectedBuild !== '' ? ' 应为=' + expectedBuild : ''),
            );
            if (expectedBuild !== '' && !stale) {
              try {
                saveRunningBuild(stateDir, build);
              } catch {
                /* 记不下来下次开浏览器多换一次新，不碍事 */
              }
              notice = '';
              reloadDeferred = false;
              clearReloadRetry();
            }
            if (stale && !hasBuild) {
              markStale();
            } else if (stale && reloadAsked !== expectedBuild) {
              if (startedWithReload) {
                // 刚带着换新代码页后台开的 Chrome：那一页自己会重载，不另发；到点还是这条连接就写提示。
                reloadAsked = expectedBuild;
                traceOpen('扩展换新代码', '等换新代码页重载');
                awaitReload(ws);
                break;
              }
              if (!hasBusyJobs()) {
                // Chrome 已经开着、手上没题：让扩展自开换新代码页重载。不认 reload 的老扩展到点写提示。
                requestReload(ws);
                break;
              }
              // 手上还有上一条连接留下没收完的题：等收完（finish 里）再发。
              reloadDeferred = true;
            } else if (stale && !reloadDeferred) {
              // 这个版本已经让它换过一次新、连上来还是旧代码：要么不认 reload，要么重载没换上，只能重启 Chrome。
              markStale();
            }
          }
          pump();
          // 连上时手上没题（比如上一个连接器起的 Chrome 留着没关）：照样到点就关。
          scheduleIdleClose();
          break;
        case RELOAD_DEFERRED_TYPE: {
          // 扩展手上有题，重载往后放：先照常派题，等题收完（finish 里）补发；连接器这头已经没题、
          // 扩展还在收尾（删会话）的，隔一会儿再补发。
          if (ws !== current || reloadAsked !== expectedBuild || expectedBuild === '') break;
          clearReloadTimer();
          reloadDeferred = true;
          traceOpen('扩展换新代码', '扩展手上有题，等收完再重载');
          pump();
          if (!hasBusyJobs()) {
            clearReloadRetry();
            reloadRetryTimer = globalThis.setTimeout(() => {
              reloadRetryTimer = undefined;
              resendDeferredReload();
            }, timing.reloadRetryMs);
          }
          break;
        }
        case 'close-browser-result': {
          if (String(payload['id'] ?? '') !== closeRequestId || !closing) break;
          clearCloseTimer();
          if (payload['closed'] === true) {
            // 扩展在关窗口：连接马上会断；兜底等主进程退出，退了就删「风起的」标记。
            // 关的这会儿来了新题，等进程真退了再重新开（drop 里接着办）。
            closedPromise =
              browser === null
                ? Promise.resolve(true)
                : Promise.resolve()
                    .then(() => browser.ensureClosed())
                    .catch(() => false);
            // 窗口关了连接却一直不断（后台常驻之类）：别让新题一直排着。
            closeTimer = globalThis.setTimeout(() => {
              closeTimer = undefined;
              if (!closing) return;
              closing = false;
              pump();
            }, timing.closeReplyMs * 3);
            break;
          }
          closing = false;
          pump();
          // 用户在这个 Chrome 里开了自己的页：这次不关，但标记留着——它还是风起的那个 Chrome，
          // 等他的页关掉、下次空闲再问一次扩展（直接删标记就再也没人关得掉它了）。
          if (payload['reason'] === 'user-tabs') scheduleIdleClose();
          // 扩展还在收尾（删会话没删完）：过一会儿再试着关。
          if (payload['reason'] === 'busy') scheduleIdleClose();
          break;
        }
        case 'cleanup-done': {
          const job = byId.get(String(payload['id']));
          if (job === undefined) break;
          const step = typeof payload['step'] === 'string' ? payload['step'] : '';
          trace(
            job,
            '删会话',
            (payload['ok'] === true ? '完成' : '没删成') + (step !== '' ? ' 停在=' + step : ''),
          );
          break;
        }
        case 'ping':
          send(ws, { type: 'pong' });
          break;
        case 'progress': {
          const job = runningJobs.get(String(payload['id']));
          if (job !== undefined && typeof payload['step'] === 'string') {
            job.step = payload['step'];
          }
          break;
        }
        case 'trace': {
          // 页面侧的节点流水：开写、见停止按钮、停止按钮消失、见完成标记、判完成、关页。
          // 用 byId 取（不只看正在跑的）：判完成之后紧跟着的「关页」也得落到同一题上。
          const job = byId.get(String(payload['id']));
          if (job === undefined) break;
          const phase = typeof payload['phase'] === 'string' ? payload['phase'] : '';
          const detail = typeof payload['detail'] === 'string' ? payload['detail'] : '';
          trace(job, phase === '' ? '步骤' : phase, detail.slice(0, 300));
          break;
        }
        case 'plan': {
          // 深度研究先给方案：这件停在等审核，标签页留着，超时换成等人的窗口。
          const job = runningJobs.get(String(payload['id']));
          if (job === undefined) break;
          job.plan = typeof payload['plan'] === 'string' ? payload['plan'] : '';
          job.status = 'awaiting_plan';
          job.step = '等审核方案';
          if (job.timer !== undefined) {
            globalThis.clearTimeout(job.timer);
            job.timer = undefined;
          }
          job.timer = globalThis.setTimeout(() => {
            if (job.status === 'awaiting_plan') finish(job, 'failed', { error: 'timeout' });
          }, PLAN_REVIEW_TIMEOUT_MS);
          wakeWaiters(job);
          break;
        }
        case 'answer': {
          const job = runningJobs.get(String(payload['id']));
          if (job === undefined) break;
          const answer = typeof payload['text'] === 'string' ? payload['text'] : '';
          const links = Array.isArray(payload['links']) ? payload['links'] : [];
          let file;
          try {
            file = saveAnswer(saveDir, {
              prompt: job.prompt,
              answer,
              links,
              deepResearch: job.deepResearch,
              site: job.site,
              attachments: job.files.map((item) => item.name),
            });
          } catch (error) {
            finish(job, 'failed', {
              error: '回答写文件失败：' + (error instanceof Error ? error.message : String(error)),
            });
            break;
          }
          problem = '';
          finish(job, 'done', { answer, links, file });
          break;
        }
        case 'error': {
          const job = runningJobs.get(String(payload['id']));
          if (job === undefined) break;
          const reason = typeof payload['reason'] === 'string' ? payload['reason'] : '';
          // 问题只在变化时记：没登录、页面出错（page-changed 后面可能还带步骤后缀）。
          if (reason === 'not-logged-in') problem = 'not-logged-in';
          else if (reason.startsWith('page-changed') || reason === 'no-page')
            problem = 'page-error';
          if (reason === 'rate-limited') {
            maxTabs = 1;
            finish(job, 'failed', {
              error: job.site === 'search' ? RATE_LIMIT_ERROR_SEARCH : RATE_LIMIT_ERROR,
            });
          } else {
            finish(job, 'failed', { error: reason !== '' ? reason : '扩展报错' });
          }
          break;
        }
        default:
          break;
      }
    });
    const drop = () => {
      if (current !== ws) return;
      current = null;
      connected = false;
      cancelIdleClose();
      clearReloadTimer();
      clearReloadRetry();
      // 往后放的重载还没真做：下次连上照新握手重来一遍（再发一次 reload），别当成已经换过。
      if (reloadDeferred) {
        reloadDeferred = false;
        reloadAsked = '';
      }
      const wasClosing = closing;
      closing = false;
      clearCloseTimer();
      // 刚让它关、扩展还没回执就断了线：按进程等旧 Chrome 退（只关 isOurs 认准的），
      // 记在 closedPromise 上——后面来的新题先等它退完再开浏览器。
      if (wasClosing && closedPromise === null && browser !== null) {
        closedPromise = Promise.resolve()
          .then(() => browser.ensureClosed())
          .catch(() => false);
      }
      if (wasClosing) launchedThisTime = false;
      for (const job of jobs) {
        if (job.status === 'queued') job.step = WAITING_STEP;
      }
      for (const job of Array.from(runningJobs.values())) {
        finish(job, 'failed', { error: DISCONNECT_ERROR });
      }
      // 还有排着的题（关浏览器那会儿来的、或扩展掉线）：重新开浏览器或等扩展连回来。
      // 刚让它关的，等旧进程真退了再开，不然会以为 Chrome 还开着、干等扩展。
      if (jobs.some((item) => item.status === 'queued')) {
        whenClosed(() => {
          if (connected && current !== null) pump();
          else if (jobs.some((item) => item.status === 'queued')) ensureBrowser();
        });
      }
    };
    ws.on('close', drop);
    ws.on('error', drop);
  });

  // 本机代问：占着端口的这一方把消息交给上面那套 ask/result，回执原路送回。
  wss.on('gemini-client', (ws) => {
    ws.on('message', async (data) => {
      const payload = readFrame(data);
      if (payload === null) return;
      const id = payload['id'];
      const args = payload['args'];
      const params = Array.isArray(args) ? args : [args];
      let out;
      if (payload['op'] === 'ask') {
        const first = params[0];
        out = isRecord(first)
          ? ask(first['prompt'], first['deepResearch'] === true, first['site'], first['files'])
          : ask(first, params[1] === true, params[2], params[3]);
      } else if (payload['op'] === 'result') {
        const first = params[0];
        out = result(isRecord(first) ? first['id'] : first);
      } else if (payload['op'] === 'wait') {
        const first = params[0];
        const waiting = isRecord(first)
          ? wait(first['id'], first['maxWaitMs'])
          : wait(first, params[1]);
        out = await waiting;
      } else if (payload['op'] === 'plan') {
        const first = params[0];
        out = isRecord(first)
          ? planAction(first['id'], first['action'], first['feedback'])
          : planAction(first, params[1], params[2]);
      } else if (payload['op'] === 'status') {
        out = status(payload['withConnectorVersion'] === true);
      } else {
        send(ws, { id, ok: false, error: 'op 只能是 ask、result、wait、plan 或 status' });
        return;
      }
      if (out['status'] === 'failed' && typeof out['error'] === 'string') {
        send(ws, { id, ok: false, error: out['error'] });
      } else {
        send(ws, { id, ok: true, data: out });
      }
    });
    ws.on('error', () => undefined);
  });

  server.on('upgrade', (req, socket, head) => {
    let pathname = '';
    let tokenOk = false;
    let originOk = false;
    let extensionId;
    let paired;
    let rejectReason = '';
    try {
      const url = new URL(req.url ?? '', 'http://127.0.0.1');
      pathname = url.pathname;
      tokenOk = tokenEquals(url.searchParams.get('token'), token);
      const origin = req.headers.origin;
      if (pathname === BRIDGE_PATH) {
        const record = loadPairedExtension(stateDir);
        // 换口令后旧配对作废：带新口令连上的第一个扩展重新配对。
        paired = record !== undefined && record.token === token ? record : undefined;
        if (origin === undefined) {
          if (paired === undefined) {
            // 还没记过编号，照旧放行；没有来源可记，也就不会占住配对。
            originOk = true;
          } else {
            originOk = false;
            rejectReason = '来源没带扩展编号';
          }
        } else if (typeof origin === 'string' && /^chrome-extension:\/\//i.test(origin)) {
          extensionId = origin;
          if (paired !== undefined && paired.extensionId !== extensionId) {
            originOk = false;
            rejectReason = '来源 ' + origin + ' 不是已配对的 ' + paired.extensionId;
          } else {
            originOk = true;
          }
        } else {
          originOk = false;
          rejectReason = '来源 ' + String(origin) + ' 不是扩展';
        }
      } else if (pathname === CLIENT_PATH) {
        originOk = isLoopbackOrigin(origin);
      }
    } catch {
      // 地址和头都不靠谱，按拒绝处理。
    }
    const isBridge = pathname === BRIDGE_PATH;
    const isClient = pathname === CLIENT_PATH;
    if ((!isBridge && !isClient) || !tokenOk || !originOk) {
      if (isBridge && rejectReason !== '') {
        process.stderr.write(
          'Gemini 连接器：拒绝连接，' +
            rejectReason +
            '；只认已配对扩展' +
            (paired === undefined ? '' : ' ' + paired.extensionId) +
            '。重新配对：换口令后重新连一次。\n',
        );
      }
      wss.handleUpgrade(req, socket, head, (ws) => {
        ws.on('error', () => undefined);
        ws.close(REJECT_CLOSE_CODE);
      });
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      if (isBridge && extensionId !== undefined && paired === undefined) {
        try {
          savePairedExtension(stateDir, token, extensionId);
        } catch {
          // 记不下来下次连接再记，不因此断掉已经放行的扩展。
        }
      }
      wss.emit(isClient ? 'gemini-client' : 'connection', ws, req);
    });
  });

  async function close() {
    if (disposed) return;
    // 连接器要退了：风起的 Chrome 手上又没题，顺手让扩展关掉，别留着占内存（扩展只关它自己开的页，用户的页一页不碰）。
    // 走和空闲关同一条路：先核 isOurs（只看标记文件会去关别人的 Chrome），回执按 closeRequestId 认；
    // 扩展没连上就走进程级兜底。
    if (browser !== null && !hasActiveJobs()) {
      // 已经发过关闭请求（空闲关刚好在路上）：等它的回执，别把发出去的那次丢下就退出。
      if (!closing) await closeIfIdle();
      if (closing) {
        await waitCloseReply(timing.closeReplyMs);
        const pending = closedPromise;
        if (pending !== null) {
          // 扩展说在关：等进程真退，但有上限，别把连接器退出拖成几十秒。
          await Promise.race([
            pending.catch(() => false),
            new Promise((resolveWait) => globalThis.setTimeout(resolveWait, timing.closeReplyMs)),
          ]);
        } else if (closing) {
          // 扩展不回话（老扩展不认这条）：按进程兜底，只关 isOurs 认准的那个。
          closing = false;
          clearCloseTimer();
          await Promise.resolve()
            .then(() => browser.ensureClosed())
            .catch(() => false);
        }
      }
    }
    disposed = true;
    clearConnectTimer();
    cancelIdleClose();
    clearCloseTimer();
    clearReloadTimer();
    clearReloadRetry();
    for (const job of jobs) {
      if (job.timer !== undefined) {
        globalThis.clearTimeout(job.timer);
        job.timer = undefined;
      }
      if (job.status === 'queued' || job.status === 'running' || job.status === 'awaiting_plan') {
        job.status = 'failed';
        job.error = CLOSE_ERROR;
        wakeWaiters(job);
      }
    }
    runningJobs.clear();
    for (const ws of wss.clients) {
      try {
        ws.terminate();
      } catch {
        /* 已经断了 */
      }
    }
    await new Promise((resolveClose) => {
      try {
        wss.close(() => resolveClose());
      } catch {
        resolveClose();
      }
    });
    await new Promise((resolveClose) => {
      try {
        server.close(() => resolveClose());
      } catch {
        resolveClose();
      }
    });
  }

  return {
    ask,
    result,
    wait,
    planAction,
    status,
    isConnected,
    close,
    port,
    token,
    saveDir,
    stateDir,
    extensionDir,
    version: () => version,
    maxTabs: () => maxTabs,
  };
}
