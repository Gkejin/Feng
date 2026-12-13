/**
 * 「Gemini 网页版」插件后端：只做连接器状态探针和启动配置。
 * 不监听端口、不排队转发题目：题目经连接器 MCP 走 connector/，回答由连接器落盘。
 * 设置页要的连接状态从独立连接器（connector/bridge.mjs 的 /gemini-client status）问来；
 * 端口被别的程序占着又问不到连接器时报 port-busy。
 */
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';
import {
  CONNECTOR_VERSION,
  DEFAULT_PORT,
  DEFAULT_SAVE_DIR,
  dataFolderExtensionDir,
  dataFolderMyGeminiDir,
  dataFolderStateDir,
  extensionHomeDir,
  findDataFolder,
  pluginSettingsPath,
  portRecordPath,
  tokenPath,
} from '../connector/config.mjs';

export const GEMINI_BRIDGE_PATH = '/gemini-bridge';
export const REJECT_CLOSE_CODE = 4001;

/** 独立连接器代问状态的路径，和 connector/bridge.mjs 的 CLIENT_PATH 一致。 */
const CONNECTOR_CLIENT_PATH = '/gemini-client';
const CONNECTOR_POLL_MS = 2000;
const CONNECTOR_QUERY_TIMEOUT_MS = 3000;
const HOST_CONNECTOR = 'connector';
const COMMAND_EVENT = 'gemini-bridge/command';
const STATE_EVENT = 'gemini-bridge/state';
const PLUGIN_ID = 'gemini-bridge';
/** 「连上过」标记落在插件私有数据目录；相对路径由 ctx.fs 按 dataDir 解析。 */
export const CONNECTED_FILE = 'gemini-bridge-connected.json';

/**
 * 连接器入口的回落位置：源码里插件目录旁边那份，只在基座没给 pluginDir 时用。
 * 打包版服务端跑在 build/bundle/plugins/gemini-bridge/server/index.mjs，按 import.meta.url 推会落到包里没有的位置。
 */
const CONNECTOR_ENTRY_FALLBACK_PATH = fileURLToPath(
  new URL('../connector/index.mjs', import.meta.url),
);

/** 设置页「给 AI 客户端接上连接器」那步要显示的入口：连接器程序的绝对路径。 */
export function connectorEntryOf(pluginDir) {
  const dir = typeof pluginDir === 'string' ? pluginDir.trim() : '';
  return dir === '' ? CONNECTOR_ENTRY_FALLBACK_PATH : join(dir, 'connector', 'index.mjs');
}

/**
 * 一整套连接器启动配置：别的插件挂 MCP、设置页生成客户端配置都从这里取，不各写一份。
 * command 用当前运行时（打包后的风靠 ELECTRON_RUN_AS_NODE=1 自己当 Node 跑，不指望用户装 node）；
 * env 带上 FENG_DATA_DIR，连接器才和插件认同一份口令（connector/config.mjs 的 dataFolderFromEnv）；
 * 端口不是默认的 18765 时再带 PORT，连接器听着同一个端口（connector/config.mjs 的 parseConfig 认 PORT）。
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

/** 环境变量给的端口：去空白后是 1 到 65535 的整数才用，没设或不合法就照旧 18765。 */
function portFromEnv(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!/^\d+$/.test(text)) return DEFAULT_PORT;
  const port = Number(text);
  return port >= 1 && port <= 65535 ? port : DEFAULT_PORT;
}

/** 扩展稳定目录：dataFolder 是风的数据文件夹；找不到时回落到口令旁边，和连接器同一口径。 */
export function extensionDirOf(dataFolder, saveDir) {
  const trimmed = typeof dataFolder === 'string' ? dataFolder.trim() : '';
  return trimmed === '' ? extensionHomeDir(saveDir) : dataFolderExtensionDir(trimmed);
}

/** 引导文件位置只留纯计算；写盘由连接器负责，风这边不再改写引导文件。 */
export function bootstrapPaths(extensionDir) {
  const dir = join(extensionDir, 'src');
  return { dir, file: join(dir, 'bootstrap.js') };
}

function readFrame(data) {
  try {
    const payload = JSON.parse(typeof data === 'string' ? data : data.toString('utf8'));
    if (payload !== null && typeof payload === 'object' && !Array.isArray(payload)) {
      return payload;
    }
  } catch {
    // 坏帧当作没收到。
  }
  return null;
}

export default function apply(ctx, resources) {
  if (!isRecord(resources)) {
    throw new Error('gemini-bridge：resources 不是对象，定不出连接器入口和口令位置');
  }
  const connectorEntryPath = connectorEntryOf(resources['pluginDir']);
  const dataFolder = findDataFolder(process.env);
  // 回答默认落 我的/Gemini；口令和配对仍在 设置/插件数据/gemini-bridge，不随回答进「我的」。
  const defaultSaveDir =
    dataFolder === undefined ? DEFAULT_SAVE_DIR : dataFolderMyGeminiDir(dataFolder);
  const hasSaveOverride = typeof resources['connectorSaveDir'] === 'string';
  const saveDir = hasSaveOverride ? resources['connectorSaveDir'] : defaultSaveDir;
  // 口令/配对目录：显式 connectorSaveDir（单测或嵌入方指定）时跟它走；
  // 否则留在风的数据文件夹的 设置/插件数据/gemini-bridge。
  const stateDir =
    hasSaveOverride || dataFolder === undefined ? saveDir : dataFolderStateDir(dataFolder);
  // 没带 FENG_DATA_DIR 时也和连接器认同一个扩展目录；显式换了 saveDir 就跟口令走。
  const extensionDir =
    dataFolder !== undefined && resolve(saveDir) === resolve(defaultSaveDir)
      ? extensionDirOf(dataFolder, saveDir)
      : extensionHomeDir(saveDir);
  const { file: bootstrapFile } = bootstrapPaths(extensionDir);
  const tokenFile = tokenPath(stateDir);
  const scopedFs = ctx.fs({ allow: [dirname(tokenFile)] });
  const extensionFs = ctx.fs({
    allow: [extensionDir, dirname(bootstrapFile)],
  });
  const envPort =
    typeof process.env.FENG_GEMINI_PORT === 'string' && process.env.FENG_GEMINI_PORT.trim() !== ''
      ? portFromEnv(process.env.FENG_GEMINI_PORT)
      : undefined;
  // 显式给了端口就只问它；没给时连接器可能因 18765 被别的程序占着换过端口，探之前读它记下的那个。
  const explicitPort =
    typeof resources['connectorPort'] === 'number' ? resources['connectorPort'] : envPort;
  const port = explicitPort ?? DEFAULT_PORT;
  const portFile = portRecordPath(stateDir);
  // 用完留不留 Gemini 里的会话：设置页开关写这份，连接器每次交题现读；默认 false = 用完当即删掉。
  const settingsFile = pluginSettingsPath(stateDir);
  let keepChats = false;

  async function loadSettings() {
    try {
      const settings = JSON.parse(await scopedFs.readText(settingsFile));
      keepChats = isRecord(settings) && settings['keepChats'] === true;
    } catch {
      keepChats = false;
    }
  }

  async function setKeepChats(requestId, value) {
    keepChats = value === true;
    try {
      // .连接器 文件夹要连接器跑过才有：新装、连接器还没起过时先建出来，否则开关存不上。
      await scopedFs.mkdir(dirname(settingsFile));
      await scopedFs.writeText(settingsFile, JSON.stringify({ keepChats }, null, 2) + '\n');
    } catch {
      await loadSettings();
      emitState({
        requestId,
        op: 'set-keep-chats',
        ok: false,
        error: '开关没存上：风的数据文件夹写不进去，稍后再点一次',
      });
      return;
    }
    emitStatus(requestId);
  }

  async function probePort() {
    if (explicitPort !== undefined) return explicitPort;
    try {
      const text = (await scopedFs.readText(portFile)).trim();
      if (/^\d+$/.test(text)) {
        const recorded = Number(text);
        if (recorded >= 1024 && recorded <= 65535) return recorded;
      }
    } catch {
      // 没记过：连接器用的就是默认端口。
    }
    return DEFAULT_PORT;
  }

  let everConnected = false;
  let lastStatusSig = null;
  // 'connector' 独立连接器在代问 / 答；'' 没人替扩展转交，端口可能被别的程序占着。
  let host = '';
  let connectorStatus = null;
  let connectorVersion = '';
  let portBusy = false;
  let extensionReady = false;
  let bootstrapReady = false;
  let pollTimer = null;
  const probeSockets = new Set();
  let disposed = false;

  function emitState(fields) {
    ctx.emit(STATE_EVENT, { type: STATE_EVENT, pluginId: PLUGIN_ID, state: fields });
  }

  function connectionState() {
    if (host === HOST_CONNECTOR && connectorStatus !== null) {
      if (connectorStatus.connected) return 'connected';
      return everConnected ? 'disconnected' : 'never';
    }
    return everConnected ? 'disconnected' : 'never';
  }

  /** 占着端口的连接器版本不对：按旧连接器处理，不静默当它还在正常代问。 */
  function isOldConnector() {
    return connectorStatus !== null && connectorVersion !== CONNECTOR_VERSION;
  }

  function connectorNotice() {
    if (!isOldConnector()) return '';
    return (
      '有旧连接器占着端口（它报的版本 ' +
      (connectorVersion === '' ? '未知' : connectorVersion) +
      '，当前连接器版本 ' +
      CONNECTOR_VERSION +
      '），不再静默代问；退出旧连接器后重开风。'
    );
  }

  function currentProblem() {
    if (isOldConnector()) return 'port-busy';
    if (host === HOST_CONNECTOR && connectorStatus !== null) return connectorStatus.problem;
    if (portBusy && host === '') return 'port-busy';
    return '';
  }

  function currentVersion() {
    if (isOldConnector()) return '';
    return host === HOST_CONNECTOR && connectorStatus !== null ? connectorStatus.version : '';
  }

  /** 文件在不在走 ctx.fs 的能力口子，不在插件服务端直接读盘。 */
  async function canRead(file) {
    try {
      await extensionFs.readText(file);
      return true;
    } catch {
      return false;
    }
  }

  async function refreshExtensionFiles() {
    const manifest = await canRead(join(extensionDir, 'manifest.json'));
    const worker = await canRead(join(extensionDir, 'src', 'service-worker.js'));
    extensionReady = manifest && worker;
    bootstrapReady = await canRead(bootstrapFile);
  }

  function statusFields() {
    return {
      op: 'status',
      ok: true,
      connection: connectionState(),
      problem: currentProblem(),
      extensionVersion: currentVersion(),
      connectorVersion,
      connectorNotice: connectorNotice(),
      extensionDir,
      extensionReady,
      bootstrapReady,
      host,
      connectorPath: connectorEntryPath,
      connectorLaunch: connectorLaunchOf(connectorEntryPath, port),
      keepChats,
    };
  }

  function emitStatus(requestId) {
    emitState({ requestId: typeof requestId === 'string' ? requestId : '', ...statusFields() });
  }

  function statusSig() {
    return (
      connectionState() +
      '|' +
      currentProblem() +
      '|' +
      host +
      '|' +
      connectorVersion +
      '|' +
      String(extensionReady) +
      '|' +
      String(bootstrapReady) +
      '|' +
      String(keepChats)
    );
  }

  function maybeEmitStatus() {
    const sig = statusSig();
    if (sig === lastStatusSig) return;
    lastStatusSig = sig;
    emitStatus();
  }

  /**
   * 问独立连接器的连接情况：走 /gemini-client 的 status 口子，读它写的同一份口令。
   * 连不上又不是「端口没人听」（ECONNREFUSED）就算被别的程序占着，报 port-busy。
   */
  async function queryConnector() {
    let sharedToken = '';
    try {
      sharedToken = (await scopedFs.readText(tokenFile)).trim();
    } catch {
      // 口令还没落盘。
    }
    // 没口令就别拿空口令去撞连接器：被 4001 拒掉会被误判成端口被占。
    if (sharedToken === '') return { kind: 'no-token' };
    if (disposed) return { kind: 'free' };
    const askPort = await probePort();
    if (disposed) return { kind: 'free' };
    return await new Promise((resolveQuery) => {
      const url =
        'ws://127.0.0.1:' +
        askPort +
        CONNECTOR_CLIENT_PATH +
        (sharedToken === '' ? '' : '?token=' + encodeURIComponent(sharedToken));
      const probe = new WebSocket(url);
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
      timer = globalThis.setTimeout(() => settle({ kind: 'busy' }), CONNECTOR_QUERY_TIMEOUT_MS);
      probe.once('open', () => {
        try {
          probe.send(JSON.stringify({ id: 'status', op: 'status', withConnectorVersion: true }));
        } catch {
          settle({ kind: 'busy' });
        }
      });
      probe.on('message', (data) => {
        const frame = readFrame(data);
        if (frame === null) return;
        const payload = frame['data'];
        settle(
          frame['ok'] === true && isRecord(payload)
            ? {
                kind: 'status',
                connected: payload['connected'] === true,
                problem: typeof payload['problem'] === 'string' ? payload['problem'] : '',
                version: typeof payload['version'] === 'string' ? payload['version'] : '',
                connectorVersion:
                  typeof payload['connectorVersion'] === 'string'
                    ? payload['connectorVersion']
                    : '',
              }
            : { kind: 'busy' },
        );
      });
      probe.on('error', (error) => {
        const code = isRecord(error) && typeof error['code'] === 'string' ? error['code'] : '';
        settle(code === 'ECONNREFUSED' ? { kind: 'free' } : { kind: 'busy' });
      });
      probe.once('close', () => settle({ kind: 'busy' }));
    });
  }

  /** 问一次，更新状态；连接器上线、下线、扩展断连都会让签名变化，跟着主动上报。 */
  async function refreshConnector() {
    if (disposed) return;
    await refreshExtensionFiles();
    await loadSettings();
    const snapshot = await queryConnector();
    if (disposed) return;
    connectorStatus = snapshot.kind === 'status' ? snapshot : null;
    connectorVersion = snapshot.kind === 'status' ? snapshot.connectorVersion : '';
    portBusy = snapshot.kind === 'busy';
    host = snapshot.kind === 'status' && !isOldConnector() ? HOST_CONNECTOR : '';
    if (snapshot.kind === 'status' && snapshot.connected && !isOldConnector()) {
      void markEverConnected();
    }
    maybeEmitStatus();
  }

  function startPolling() {
    if (pollTimer !== null || disposed) return;
    void refreshConnector();
    pollTimer = globalThis.setInterval(() => {
      void refreshConnector();
    }, CONNECTOR_POLL_MS);
  }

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

  /** status 命令：先问一次再回，回的是当下的事实。 */
  async function answerStatus(requestId) {
    if (disposed) return;
    await refreshConnector();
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
      // 写不进去不影响本次会话。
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

  /** 外壳只发状态命令；ask/result 和转发已搬进连接器。 */
  function command(payload) {
    const record = isRecord(payload) ? payload : {};
    const op = typeof record['op'] === 'string' ? record['op'] : '';
    const requestId = typeof record['requestId'] === 'string' ? record['requestId'] : '';
    if (op === 'status') {
      void answerStatus(requestId);
    } else if (op === 'set-keep-chats') {
      void setKeepChats(requestId, record['keepChats'] === true);
    } else {
      emitState({
        requestId,
        op,
        ok: false,
        error: '不认识的命令，风暂时不支持这个操作；换个操作再试',
      });
    }
  }

  ctx.effect(() => {
    const stopCommand = ctx.on(COMMAND_EVENT, command);
    return () => {
      if (typeof stopCommand === 'function') stopCommand();
    };
  }, 'gemini-bridge:events');

  void loadEverConnected();
  startPolling();

  const service = {
    // 连接器入口和整套启动配置：别的插件挂 MCP 用，只读。
    connectorEntry: connectorEntryPath,
    get connectorLaunch() {
      return connectorLaunchOf(connectorEntryPath, port);
    },
  };

  const stopProvide =
    typeof resources.provide === 'function' ? resources.provide('service', service) : null;

  return () => {
    if (disposed) return;
    disposed = true;
    stopPolling();
    host = '';
    connectorStatus = null;
    connectorVersion = '';
    portBusy = false;
    if (isRecord(stopProvide) && typeof stopProvide.dispose === 'function') {
      stopProvide.dispose();
    }
  };
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
