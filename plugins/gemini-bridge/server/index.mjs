/**
 * 「Gemini 网页版」插件后端：连扩展、排队交题、收回答。
 * 在 127.0.0.1 的随机端口上开 WebSocket：扩展带口令连 /gemini-bridge，
 * 口令恒定时间比较，路径或口令不对的连接一律 4001 关掉。
 * 一次只跑一件，前一件 done 或 failed 后才发下一件；口令只写进不进 Git 的引导文件，不进日志。
 */
import { Buffer } from 'node:buffer';
import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket, WebSocketServer } from 'ws';
import {
  DEFAULT_PORT,
  EXTENSION_SUBDIR_NAME,
  TOKEN_BYTES,
  extensionHomeDir,
  parseConfig,
  tokenPath,
} from '../connector/config.mjs';

export const GEMINI_BRIDGE_PATH = '/gemini-bridge';
export const REJECT_CLOSE_CODE = 4001;

const NORMAL_TIMEOUT_MS = 5 * 60 * 1000;
const DEEP_TIMEOUT_MS = 30 * 60 * 1000;
const WAITING_STEP = '等 Chrome 里的扩展连上';
const DISCONNECT_ERROR = '扩展断开了';
const UNLOAD_ERROR = '插件已卸载';
const COMMAND_EVENT = 'gemini-bridge/command';
const STATE_EVENT = 'gemini-bridge/state';
const PLUGIN_ID = 'gemini-bridge';
/** 「连上过」标记落在插件私有数据目录；相对路径由 ctx.fs 按 dataDir 解析。 */
export const CONNECTED_FILE = 'gemini-bridge-connected.json';

/** 独立连接器（connector/client.mjs）代问的路径，和它那边的 CLIENT_PATH 一致。 */
const CONNECTOR_CLIENT_PATH = '/gemini-client';
// 端口被独立连接器占着时多久问一次：问到的连接情况变了才主动上报。
const CONNECTOR_POLL_MS = 2000;
const CONNECTOR_QUERY_TIMEOUT_MS = 3000;
const HOST_FENG = 'feng';
const HOST_CONNECTOR = 'connector';
/**
 * 连接器入口的回落位置：源码里插件目录旁边那份，只在基座没给 pluginDir 时用。
 * 打包版服务端跑在 build/bundle/plugins/gemini-bridge/server/index.mjs，按 import.meta.url 推会落到包里没有的位置。
 */
const CONNECTOR_ENTRY_FALLBACK_PATH = fileURLToPath(
  new URL('../connector/index.mjs', import.meta.url),
);

/**
 * 设置页「给 AI 客户端接上连接器」那步要显示的入口：连接器程序的绝对路径。
 * 按插件目录拼，和 session-cleanup 拼自带脚本同一取法；打包后服务端文件和连接器不在同一层，不能按它的位置推。
 */
export function connectorEntryOf(pluginDir) {
  const dir = typeof pluginDir === 'string' ? pluginDir.trim() : '';
  return dir === '' ? CONNECTOR_ENTRY_FALLBACK_PATH : join(dir, 'connector', 'index.mjs');
}

/**
 * 一整套连接器启动配置：别的插件挂 MCP、设置页生成客户端配置都从这里取，不各写一份。
 * command 用当前运行时（打包后的风靠 ELECTRON_RUN_AS_NODE=1 自己当 Node 跑，不指望用户装 node）；
 * env 带上 FENG_DATA_DIR，连接器才和插件认同一份口令（connector/config.mjs 的 dataFolderFromEnv）；
 * 端口不是默认的 18765 时再带 PORT，连接器听着和插件同一个端口（connector/config.mjs 的 parseConfig 认 PORT）。
 */
function connectorLaunchOf(entryPath = CONNECTOR_ENTRY_FALLBACK_PATH, port = DEFAULT_PORT) {
  const rawDataDir = process.env.FENG_DATA_DIR;
  const dataDir = typeof rawDataDir === 'string' ? rawDataDir.trim() : '';
  return {
    command: process.execPath,
    args: [entryPath],
    env: {
      ELECTRON_RUN_AS_NODE: '1',
      ...(dataDir === '' ? {} : { FENG_DATA_DIR: dataDir }),
      ...(port === DEFAULT_PORT ? {} : { PORT: String(port) }),
    },
  };
}

/**
 * 环境变量给的端口：去空白后是 1 到 65535 的整数才用，没设或不合法就照旧 18765。
 * 端到端拉起风时给一个空闲端口，免得和本机真实连接器抢。
 */
function portFromEnv(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!/^\d+$/.test(text)) return DEFAULT_PORT;
  const port = Number(text);
  return port >= 1 && port <= 65535 ? port : DEFAULT_PORT;
}

/**
 * 扩展的稳定目录：跟着插件数据目录走（基座下发的 resources.dataDir 就是 设置/插件数据/gemini-bridge），
 * 便携版的数据跟着风走，扩展不落到 C 盘用户目录；没有数据目录时回落到口令旁边，和连接器同一口径。
 */
export function extensionDirOf(dataDir, saveDir) {
  const trimmed = typeof dataDir === 'string' ? dataDir.trim() : '';
  return trimmed === '' ? extensionHomeDir(saveDir) : join(trimmed, EXTENSION_SUBDIR_NAME);
}

/**
 * 引导文件（配对结果）的位置：落在扩展稳定目录的 src 下，不放在插件目录里——
 * 换版只替换「程序」，放在那儿的配对文件会被一起换掉，扩展就连不回来了。
 */
export function bootstrapPaths(extensionDir) {
  // 扩展目录在插件目录之外（回落到口令旁边时也在），写盘前要把它加进 ctx.fs 的允许范围。
  const dir = join(extensionDir, 'src');
  return { dir, file: join(dir, 'bootstrap.js') };
}

/** 恒定时间比较口令；长度不等直接不等，口令本身是定长的。 */
function tokenEquals(input, expected) {
  const a = Buffer.from(String(input ?? ''), 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function send(ws, payload) {
  if (ws.readyState === ws.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function readFrame(data) {
  try {
    const payload = JSON.parse(typeof data === 'string' ? data : data.toString('utf8'));
    if (payload !== null && typeof payload === 'object' && !Array.isArray(payload)) {
      return payload;
    }
  } catch {
    // 坏帧当作没收到，不回、不报错。
  }
  return null;
}

export default function apply(ctx, resources) {
  if (!isRecord(resources)) {
    throw new Error('gemini-bridge：resources 不是对象，定不出扩展引导文件的位置');
  }
  // 连接器入口按插件目录拼：打包版服务端跑在 build/bundle 里，按它的位置推会落到包里没有的地方。
  const connectorEntryPath = connectorEntryOf(resources['pluginDir']);
  // 口令文件和独立连接器共用一份：默认目录直接取 connector/config.mjs 的 parseConfig，
  // 单测可经 connectorSaveDir 指到临时目录，不碰用户真实数据。
  const saveDir =
    typeof resources['connectorSaveDir'] === 'string'
      ? resources['connectorSaveDir']
      : parseConfig([], {}).saveDir;
  // 扩展目录跟着风的数据文件夹走（<数据>/设置/插件数据/gemini-bridge/扩展），
  // 没有数据目录时回落到口令旁边，和连接器同一口径（connector/config.mjs 的 extensionHomeDir）。
  const dataDir =
    isRecord(resources) && typeof resources['dataDir'] === 'string' ? resources['dataDir'] : '';
  const bootstrapFiles = bootstrapPaths(extensionDirOf(dataDir, saveDir));
  const tokenFile = tokenPath(saveDir);
  const tokenDir = dirname(tokenFile);
  // 生产固定 18765；端到端经 FENG_GEMINI_PORT、单测经 resources 注入空闲端口，不和本机真实连接器抢。
  const port =
    typeof resources['connectorPort'] === 'number'
      ? resources['connectorPort']
      : portFromEnv(process.env.FENG_GEMINI_PORT);
  // 引导文件和口令文件都在插件目录之外，按 ctx.fs(scope) 的 allow 放行：
  // 扩展稳定目录（插件数据里那份，或回落时口令旁边那份）和口令目录一并加上。
  const scopedFs = ctx.fs({ allow: [bootstrapFiles.dir, tokenDir] });

  // 口令在成功监听后异步从同一份文件读出（没有就按连接器同格式建），连接校验用这个变量。
  let token = '';
  async function ensureToken() {
    try {
      const text = await scopedFs.readText(tokenFile);
      const trimmed = text.trim();
      if (trimmed !== '') return trimmed;
    } catch (error) {
      if (!isEnoent(error)) throw error;
    }
    const created = randomBytes(TOKEN_BYTES).toString('hex');
    await scopedFs.mkdir(tokenDir, { recursive: true });
    await scopedFs.writeText(tokenFile, created);
    return created;
  }

  // 引导文件写不出去扩展就连不上：记下原因，在状态里明说，不静默吞掉。
  let bootstrapError = '';

  // 扩展连接：未连接 / 已连接，顺带记下扩展在 hello 里报来的版本。
  let current = null;
  let connected = false;
  let version = '';

  // 「连上过」读自私有数据目录，风重启后仍认得。
  let everConnected = false;
  // 最近一次交题暴露的问题：'' / 'not-logged-in' / 'page-error'。
  let problem = '';
  // 主动上报用：只在连接状态或 problem 变化时发，记住上次发过什么。
  let lastStatusSig = null;
  // 转交端口在谁手里：'feng' 本进程 / 'connector' 独立连接器 / '' 没人替扩展转交。
  let host = '';
  // 独立连接器问回来的连接情况；问不到（没答、没口令）时是 null。
  let connectorStatus = null;
  // 本进程没占上端口（EADDRINUSE），才会去问独立连接器。
  let portBusy = false;
  let pollTimer = null;
  // 问连接器时开着的探针连接，卸载时一并断掉。
  const probeSockets = new Set();

  // 交题队列：一次只跑一件，按进来的顺序发。
  let seq = 0;
  const jobs = [];
  const byId = new Map();
  let runningJob = null;
  let disposed = false;

  /** 取下一件排队的交给扩展；没连上、已有在跑的、已经卸载都不动。 */
  function pump() {
    if (disposed || runningJob !== null || !connected || current === null) return;
    const job = jobs.find((item) => item.status === 'queued');
    if (job === undefined) return;
    runningJob = job;
    job.status = 'running';
    job.step = '';
    const limit = job.deepResearch ? DEEP_TIMEOUT_MS : NORMAL_TIMEOUT_MS;
    job.timer = globalThis.setTimeout(() => {
      if (job.status === 'running') finish(job, 'failed', { error: 'timeout' });
    }, limit);
    send(current, {
      type: 'ask',
      id: job.id,
      prompt: job.prompt,
      deepResearch: job.deepResearch,
    });
  }

  /** 单件落地：清掉自己的超时定时器，写结果，再试着发下一件。 */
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
    if (runningJob === job) runningJob = null;
    pump();
  }

  /** 交一道题，立刻返回编号；没连上扩展也照样排队。 */
  function ask(input, deepResearchArg) {
    const prompt =
      typeof input === 'string'
        ? input
        : isRecord(input) && typeof input['prompt'] === 'string'
          ? input['prompt']
          : '';
    const deepResearch =
      typeof input === 'string'
        ? deepResearchArg === true
        : isRecord(input) && input['deepResearch'] === true;
    const id = String(++seq);
    const job = {
      id,
      prompt,
      deepResearch,
      status: 'queued',
      step: connected ? '' : WAITING_STEP,
      answer: '',
      links: [],
      error: '',
      timer: undefined,
    };
    byId.set(id, job);
    jobs.push(job);
    pump();
    return id;
  }

  /** 按编号取结果：status 加对应字段，和 gemini_result 的说明一致。 */
  function result(id) {
    const job = byId.get(String(id));
    if (job === undefined) return { status: 'failed', error: '没有这个编号' };
    const out = { status: job.status };
    if ((job.status === 'queued' || job.status === 'running') && job.step !== '') {
      out.step = job.step;
    }
    if (job.status === 'done') {
      out.answer = job.answer;
      out.links = job.links;
    } else if (job.status === 'failed') {
      out.error = job.error;
    }
    return out;
  }

  /** 命令回执放进状态事件，外壳按 requestId 认是哪一条。 */
  function emitState(fields) {
    ctx.emit(STATE_EVENT, {
      type: STATE_EVENT,
      pluginId: PLUGIN_ID,
      state: fields,
    });
  }

  /**
   * 三种连接状态：正连着 / 连过但断了 / 从没连过。
   * 端口在自己手里就看自己的扩展；端口被独立连接器占着就看它报来的连接情况。
   */
  function connectionState() {
    if (host === HOST_CONNECTOR && connectorStatus !== null) {
      if (connectorStatus.connected) return 'connected';
      return everConnected ? 'disconnected' : 'never';
    }
    if (connected) return 'connected';
    return everConnected ? 'disconnected' : 'never';
  }

  /**
   * 问题跟着转交的一方走：连接器在转交就报它记下的问题。
   * 端口被别的程序占着、又问不到独立连接器（host 为空）时没人替扩展转交，报 port-busy：
   * 设置页据此提示关掉占着的程序，不当成没装扩展。
   */
  function currentProblem() {
    if (host === HOST_CONNECTOR && connectorStatus !== null) return connectorStatus.problem;
    if (portBusy && host === '') return 'port-busy';
    return problem;
  }

  /** 扩展版本同理：连接器在转交时是它那边扩展报来的版本。 */
  function currentVersion() {
    return host === HOST_CONNECTOR && connectorStatus !== null ? connectorStatus.version : version;
  }

  /** 状态命令和主动上报共用同一组字段，形状保持一致。 */
  function statusFields() {
    return {
      op: 'status',
      ok: true,
      connection: connectionState(),
      problem: currentProblem(),
      extensionVersion: currentVersion(),
      // 谁在替扩展转交、连接器入口在哪儿：设置页照这两个字段显示在不在线、给 AI 客户端接哪一步。
      host,
      connectorPath: connectorEntryPath,
      // 设置页照着这套起连接器、写客户端配置，和 service 上的同一份。
      connectorLaunch: connectorLaunchOf(connectorEntryPath, port),
    };
  }

  /** 命令回执带 requestId；主动上报留空，仍是同一种事件。 */
  function emitStatus(requestId) {
    emitState({ requestId: typeof requestId === 'string' ? requestId : '', ...statusFields() });
  }

  /** 连接状态、问题或谁在转交变了就重发。 */
  function statusSig() {
    return connectionState() + '|' + currentProblem() + '|' + host;
  }

  /** 连接状态或 problem 变了才主动发，避免重复刷屏。 */
  function maybeEmitStatus() {
    const sig = statusSig();
    if (sig === lastStatusSig) return;
    lastStatusSig = sig;
    emitStatus();
  }

  /** 问题只在变化时改，顺带触发上报。 */
  function setProblem(next) {
    if (problem === next) return;
    problem = next;
    maybeEmitStatus();
  }

  /**
   * 问独立连接器的连接情况：读它写的那同一份口令，走 /gemini-client 的 status 口子
   * （connector/client.mjs 的「占端口 / 代问」那套，bridge.mjs 回 connected、problem、version）。
   * 问不到就回 null——没口令、没人答、答的不是那形状，都算问不到。
   */
  async function queryConnector() {
    let sharedToken = '';
    try {
      const text = await scopedFs.readText(tokenFile);
      sharedToken = text.trim();
    } catch {
      // 口令还没落盘，问不到。
      return null;
    }
    if (sharedToken === '' || disposed) return null;
    return await new Promise((resolveQuery) => {
      const probe = new WebSocket(
        'ws://127.0.0.1:' +
          port +
          CONNECTOR_CLIENT_PATH +
          '?token=' +
          encodeURIComponent(sharedToken),
      );
      probeSockets.add(probe);
      let settled = false;
      let timer;
      const settle = (value) => {
        if (settled) return;
        settled = true;
        globalThis.clearTimeout(timer);
        probeSockets.delete(probe);
        try {
          probe.close();
        } catch {
          // 已经断了。
        }
        resolveQuery(value);
      };
      timer = globalThis.setTimeout(() => settle(null), CONNECTOR_QUERY_TIMEOUT_MS);
      probe.once('open', () => {
        try {
          probe.send(JSON.stringify({ id: 'status', op: 'status' }));
        } catch {
          settle(null);
        }
      });
      probe.on('message', (data) => {
        const frame = readFrame(data);
        if (frame === null) return;
        const payload = frame['data'];
        settle(
          frame['ok'] === true && isRecord(payload)
            ? {
                connected: payload['connected'] === true,
                problem: typeof payload['problem'] === 'string' ? payload['problem'] : '',
                version: typeof payload['version'] === 'string' ? payload['version'] : '',
              }
            : null,
        );
      });
      probe.on('error', () => settle(null));
      probe.once('close', () => settle(null));
    });
  }

  /** 端口在独立连接器手里：问一次。连接器上线、下线、扩展断连都会让签名变化，跟着主动上报。 */
  async function refreshConnector() {
    if (disposed || !portBusy) return;
    const snapshot = await queryConnector();
    if (disposed || !portBusy) return;
    connectorStatus = snapshot;
    // 问到了才算它在转交；没人答就是没人占着这活，host 留空。
    host = snapshot === null ? '' : HOST_CONNECTOR;
    if (snapshot !== null && snapshot.connected) void markEverConnected();
    maybeEmitStatus();
  }

  /** 起轮询：先立刻问一次，之后按间隔问，连接器后起来也认得。 */
  function startPolling() {
    if (pollTimer !== null || disposed) return;
    void refreshConnector();
    pollTimer = globalThis.setInterval(() => {
      void refreshConnector();
    }, CONNECTOR_POLL_MS);
  }

  /** 停轮询、断探针连接：卸载时把自己开的连接和定时器全释放。 */
  function stopPolling() {
    if (pollTimer !== null) {
      globalThis.clearInterval(pollTimer);
      pollTimer = null;
    }
    for (const probe of probeSockets) {
      try {
        probe.terminate();
      } catch {
        // 已经断了。
      }
    }
    probeSockets.clear();
  }

  /** status 命令：连接器在转交时先问一次再回，回的是当下的事实。 */
  async function answerStatus(requestId) {
    if (portBusy) await refreshConnector();
    if (disposed) return;
    emitStatus(requestId);
  }

  /** 连上过一次就落盘，相对路径走 ctx.fs 落进插件私有数据目录。 */
  async function markEverConnected() {
    if (everConnected) return;
    everConnected = true;
    try {
      await scopedFs.writeText(CONNECTED_FILE, JSON.stringify({ everConnected: true }));
    } catch {
      // 写不进去不影响本次会话，重启后可能记不得，但不拖累交题。
    }
  }

  /** 启动时读回标记；首次读盘算初始化，只记签名并发一条当前状态。 */
  async function loadEverConnected() {
    try {
      const text = await scopedFs.readText(CONNECTED_FILE);
      const parsed = JSON.parse(text);
      everConnected = isRecord(parsed) && parsed['everConnected'] === true;
    } catch {
      everConnected = false;
    }
    lastStatusSig = statusSig();
    emitStatus();
  }

  void loadEverConnected();

  /** 外壳转来的任务中心命令：ask 排队给编号，result 按编号取，未知 op 回错误。 */
  function command(payload) {
    const record = isRecord(payload) ? payload : {};
    const op = typeof record['op'] === 'string' ? record['op'] : '';
    const requestId = typeof record['requestId'] === 'string' ? record['requestId'] : '';
    if (op === 'ask') {
      const id = ask(record);
      emitState({ requestId, op, ok: true, id, ...result(id) });
    } else if (op === 'result') {
      const id = typeof record['id'] === 'string' ? record['id'] : '';
      emitState({ requestId, op, ok: true, id, ...result(id) });
    } else if (op === 'status') {
      void answerStatus(requestId);
    } else {
      emitState({
        requestId,
        op,
        ok: false,
        error: '不认识的命令：' + (op === '' ? '没给 op' : op),
      });
    }
  }

  ctx.effect(() => {
    const stopCommand = ctx.on(COMMAND_EVENT, command);
    return () => {
      if (typeof stopCommand === 'function') stopCommand();
    };
  }, 'gemini-bridge:events');

  const wss = new WebSocketServer({ noServer: true });

  wss.on('connection', (ws) => {
    ws.on('message', (data) => {
      const payload = readFrame(data);
      if (payload === null) return;
      switch (payload['type']) {
        case 'hello':
          current = ws;
          connected = true;
          if (typeof payload['version'] === 'string') version = payload['version'];
          void markEverConnected();
          maybeEmitStatus();
          send(ws, { type: 'hello-ok' });
          pump();
          break;
        case 'ping':
          send(ws, { type: 'pong' });
          break;
        case 'progress':
          if (
            runningJob !== null &&
            payload['id'] === runningJob.id &&
            typeof payload['step'] === 'string'
          ) {
            runningJob.step = payload['step'];
          }
          break;
        case 'answer':
          if (runningJob !== null && payload['id'] === runningJob.id) {
            setProblem('');
            finish(runningJob, 'done', {
              answer: typeof payload['text'] === 'string' ? payload['text'] : '',
              links: Array.isArray(payload['links']) ? payload['links'] : [],
            });
          }
          break;
        case 'error':
          if (runningJob !== null && payload['id'] === runningJob.id) {
            const reason = typeof payload['reason'] === 'string' ? payload['reason'] : '';
            if (reason === 'not-logged-in') setProblem('not-logged-in');
            // 扩展会在 page-changed 后面带步骤后缀（如 page-changed:deep-research:plus），按前缀认。
            else if (reason.startsWith('page-changed') || reason === 'no-page')
              setProblem('page-error');
            finish(runningJob, 'failed', {
              error: reason !== '' ? reason : '扩展报错',
            });
          }
          break;
        default:
          break;
      }
    });
    const drop = () => {
      if (current !== ws) return;
      current = null;
      connected = false;
      maybeEmitStatus();
      for (const job of jobs) {
        if (job.status === 'queued') job.step = WAITING_STEP;
      }
      if (runningJob !== null) finish(runningJob, 'failed', { error: DISCONNECT_ERROR });
    };
    ws.on('close', drop);
    ws.on('error', drop);
  });

  const server = createServer();
  server.on('upgrade', (req, socket, head) => {
    let pathOk;
    let tokenOk;
    try {
      const url = new URL(req.url ?? '', 'http://127.0.0.1');
      pathOk = url.pathname === GEMINI_BRIDGE_PATH;
      tokenOk = tokenEquals(url.searchParams.get('token'), token);
    } catch {
      pathOk = false;
      tokenOk = false;
    }
    if (!pathOk || !tokenOk) {
      // 先接住这条连接再 4001 关掉，客户端能明确知道是被拒的，不是网络断了。
      wss.handleUpgrade(req, socket, head, (ws) => {
        ws.close(REJECT_CLOSE_CODE);
      });
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  });

  /** 先建出 extension/src，再把固定地址和同一份口令写进引导文件；两步都异步。 */
  async function writeBootstrap(port, currentToken) {
    if (disposed) return;
    // 和 connector/config.mjs 的 writeBootstrap 拼出逐字相同的一行，扩展不分是谁写的。
    const bootstrap =
      "self.FENG_BRIDGE = { url: 'ws://127.0.0.1:" +
      port +
      GEMINI_BRIDGE_PATH +
      "', token: '" +
      currentToken +
      "' };";
    try {
      if (disposed) return;
      await scopedFs.mkdir(bootstrapFiles.dir, { recursive: true });
      if (disposed) return;
      await scopedFs.writeText(bootstrapFiles.file, bootstrap);
      if (disposed) {
        try {
          await scopedFs.remove(bootstrapFiles.file);
        } catch {
          // 删不掉不影响卸载流程，afterEach 还会再删一次。
        }
      }
    } catch (error) {
      bootstrapError = error instanceof Error ? error.message : String(error);
    }
  }

  // 端口被独立连接器占着时本插件不接管扩展：不写、也不删已有引导文件。
  server.on('error', (error) => {
    if (isEnoent(error) || !isRecord(error) || error['code'] !== 'EADDRINUSE') {
      // 其他监听错误照旧报出去，不在这里吞。
      throw error;
    }
    bootstrapError =
      '扩展由另一个连接器占着：127.0.0.1:' + port + ' 已被监听，本插件不改写引导文件';
    // 转交交给独立连接器：隔一会儿问一次扩展连没连上，别只看本进程。
    portBusy = true;
    startPolling();
  });

  // 和独立连接器共用固定端口；端口定了才读口令、写引导文件。
  let currentPort = 0;
  server.listen(port, '127.0.0.1', () => {
    const address = server.address();
    currentPort = typeof address === 'object' && address !== null ? address.port : port;
    // 端口自己占着，扩展就连到自己这里，状态照旧看本进程。
    host = HOST_FENG;
    void (async () => {
      try {
        const sharedToken = await ensureToken();
        token = sharedToken;
        await writeBootstrap(currentPort, sharedToken);
      } catch (error) {
        bootstrapError = error instanceof Error ? error.message : String(error);
      }
    })();
  });

  const service = {
    status: () => ({
      state: connected ? '已连接' : '未连接',
      port: currentPort,
      version,
      ...(bootstrapError === '' ? {} : { bootstrapError }),
    }),
    ask,
    result,
    // 连接器入口和整套启动配置：别的插件挂 MCP 用，只读。
    connectorEntry: connectorEntryPath,
    get connectorLaunch() {
      return connectorLaunchOf(connectorEntryPath, port);
    },
  };

  const stopProvide =
    isRecord(resources) && typeof resources.provide === 'function'
      ? resources.provide('service', service)
      : null;

  return () => {
    if (disposed) return;
    disposed = true;
    // 问连接器的轮询和探针连接先断，别留着定时器。
    stopPolling();
    host = '';
    connectorStatus = null;
    // 定时器全清，排队和在跑的一并拒掉，不留永远查不到结果的编号。
    for (const job of jobs) {
      if (job.timer !== undefined) {
        globalThis.clearTimeout(job.timer);
        job.timer = undefined;
      }
      if (job.status === 'queued' || job.status === 'running') {
        job.status = 'failed';
        job.error = UNLOAD_ERROR;
      }
    }
    runningJob = null;
    for (const ws of wss.clients) {
      try {
        ws.terminate();
      } catch {
        // 已经断了的连接，忽略。
      }
    }
    try {
      wss.close();
    } catch {
      // 重复释放不再动它。
    }
    try {
      server.close();
    } catch {
      // 同上。
    }
    if (isRecord(stopProvide) && typeof stopProvide.dispose === 'function') {
      stopProvide.dispose();
    }
  };
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isEnoent(error) {
  return isRecord(error) && error['code'] === 'ENOENT';
}
