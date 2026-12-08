import { Buffer } from 'node:buffer';
import { timingSafeEqual } from 'node:crypto';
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
  SOURCE_EXTENSION_DIR,
  dataFolderFromEnv,
  findDataFolder,
  isSite,
  loadPairedExtension,
  saveAnswer,
  savePairedExtension,
  syncExtension,
  writeBootstrap,
} from './config.mjs';

const NORMAL_TIMEOUT_MS = 5 * 60 * 1000;
const DEEP_TIMEOUT_MS = 60 * 60 * 1000;
const WAITING_STEP = '等 Chrome 里的扩展连上';
const DISCONNECT_ERROR = '扩展断开了';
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
  } = options;
  // 口令和配对落 stateDir；回答落 saveDir。没显式给 stateDir 时跟 saveDir 走（单测、单独调试）。
  const stateDir =
    typeof stateDirOption === 'string' && stateDirOption !== '' ? stateDirOption : saveDir;
  // 只有占住默认端口的连接器写配对：换端口的临时连接器一写，它退出后扩展就指着没人听的端口
  // （12-04 那次引导文件被临时连接器改成 18766 就是这么来的）。
  const writePairing =
    typeof writePairingOption === 'boolean' ? writePairingOption : port === DEFAULT_PORT;
  if (!writePairing) {
    process.stderr.write(
      'Gemini 连接器：非默认端口 ' +
        port +
        '，不刷新扩展目录和 bootstrap.js（配对仍由默认端口 ' +
        DEFAULT_PORT +
        ' 的连接器维护）。\n',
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
  // 最近一次交题暴露的问题：'' / 'not-logged-in' / 'page-error'；status 原样报给本机代问。
  let problem = '';
  let seq = 0;
  let disposed = false;
  const jobs = [];
  const runningJobs = new Map();
  const byId = new Map();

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
    if (listenError.code === 'EADDRINUSE') throw new Error('已有一个 Gemini 连接器在跑');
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
      syncExtension(SOURCE_EXTENSION_DIR, extensionDir);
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

  // 最多同时放行 maxTabs 件；限流时把 maxTabs 压到 1，正在跑的不打断，后续排队来。
  function pump() {
    if (disposed || !connected || current === null) return;
    while (runningJobs.size < maxTabs) {
      const job = jobs.find((item) => item.status === 'queued');
      if (job === undefined) return;
      job.status = 'running';
      job.step = '';
      runningJobs.set(job.id, job);
      const limit = job.deepResearch ? DEEP_TIMEOUT_MS : NORMAL_TIMEOUT_MS;
      job.timer = globalThis.setTimeout(() => {
        if (job.status === 'running') finish(job, 'failed', { error: 'timeout' });
      }, limit);
      send(current, {
        type: 'ask',
        id: job.id,
        prompt: job.prompt,
        deepResearch: job.deepResearch,
        site: job.site,
      });
      // 开页：这一题从这儿起在 Chrome 里有了自己的标签页。
      trace(job, '开页', 'site=' + job.site + ' 深度研究=' + (job.deepResearch ? '是' : '否'));
    }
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
    pump();
  }

  // 等着的调用方就在 finish() 这一下被叫醒，回答写完当场拿到全文。
  function wakeWaiters(job) {
    const waiters = Array.from(job.waiters);
    job.waiters.clear();
    for (const wake of waiters) wake();
  }

  function ask(prompt, deepResearch = false, site = DEFAULT_SITE) {
    if (typeof prompt !== 'string' || prompt.trim() === '') {
      return { status: 'failed', error: 'prompt 不能为空' };
    }
    const wantSite = site === undefined || site === null ? DEFAULT_SITE : String(site);
    if (!isSite(wantSite)) {
      return { status: 'failed', error: 'site 只能是 gemini 或 search' };
    }
    if (!connected || current === null) {
      return { status: 'failed', error: NOT_CONNECTED_ERROR };
    }
    const id = String(++seq);
    const job = {
      id,
      prompt,
      deepResearch: wantSite === 'gemini' && deepResearch === true,
      site: wantSite,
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
    pump();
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
          if (typeof payload['version'] === 'string') version = payload['version'];
          send(ws, { type: 'hello-ok' });
          pump();
          break;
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
      for (const job of jobs) {
        if (job.status === 'queued') job.step = WAITING_STEP;
      }
      for (const job of Array.from(runningJobs.values())) {
        finish(job, 'failed', { error: DISCONNECT_ERROR });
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
          ? ask(first['prompt'], first['deepResearch'] === true, first['site'])
          : ask(first, params[1] === true, params[2]);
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
    disposed = true;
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
