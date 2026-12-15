import { WebSocket } from 'ws';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { createBridge } from './bridge.mjs';
import {
  DEFAULT_PORT,
  DEFAULT_SITE,
  NOT_CONNECTED_ERROR,
  PORT_FALLBACK_SPAN,
  loadRecordedPort,
  saveRecordedPort,
  writeBootstrap,
} from './config.mjs';
import { TOOLS } from './mcp.mjs';
import { FILES_FEATURE, checkFiles } from './attachments.mjs';

/** 老版 bridge.mjs 占端口失败时抛的原文（新版带 EADDRINUSE 代号）。 */
const BUSY_MESSAGE = '已有一个 Gemini 连接器在跑';
const CLIENT_PATH = '/gemini-client';
// 探一下端口上是不是认这份口令的 Gemini 连接器：问一句 status，这么久不回就当是别的程序。
const PROBE_TIMEOUT_MS = 2000;
// 探活没答上来时退避一会儿再问一次：两个连接器同时起时，先起的那个可能还没挂好 /gemini-client，
// 一次探不通就判成「别的程序占着」，两边会各占一个端口、配对互相盖掉。
const PROBE_RETRY_DELAY_MS = 300;
const CLOSED_ERROR = '连接器已关闭';
// 代问对端是不认附件的老连接器：交过去它会只发提示词、把附件丢掉，所以不交。
const RELAY_NO_FILES_ERROR =
  '占着端口的是旧版 Gemini 连接器、不认附件：退出旧连接器（或重开风）后再交带附件的题';
const REQUEST_TIMEOUT_MS = 30 * 1000;
// 一次 wait 最多等 9 分钟（低于客户端每次工具调用的上限），到点没好就回 running 让调用方再调。
const WAIT_MAX_MINUTES = 9;
const WAIT_DEFAULT_MINUTES = 5;
// 代问那条路要给对端的等待留出比自己的等待更宽的回执时间。
const WAIT_SLACK_MS = 10 * 1000;

function positiveMs(value, fallback) {
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

function clampWaitMinutes(value) {
  const minutes = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(minutes) || minutes <= 0) return WAIT_DEFAULT_MINUTES;
  return Math.min(Math.max(minutes, 1), WAIT_MAX_MINUTES);
}

function isPortBusy(error) {
  if (typeof error !== 'object' || error === null) return false;
  if (error.code === 'EADDRINUSE') return true;
  return error.message === BUSY_MESSAGE;
}

function parseFrame(data) {
  try {
    const text = typeof data === 'string' ? data : data.toString('utf8');
    const payload = JSON.parse(text);
    if (typeof payload === 'object' && payload !== null && !Array.isArray(payload)) return payload;
  } catch {
    // 坏帧当作没收到，不回、不报错。
  }
  return null;
}

function toResult(reply) {
  if (reply['ok'] === true) return reply['data'];
  const error = reply['error'];
  return {
    status: 'failed',
    error: typeof error === 'string' && error !== '' ? error : NOT_CONNECTED_ERROR,
  };
}

/** status 一律回同一形状：对端答不上来就按没连上，原文当问题。 */
function toStatus(reply) {
  if (reply['ok'] === true) {
    const data = asRecord(reply['data']);
    return {
      connected: data['connected'] === true,
      problem: typeof data['problem'] === 'string' ? data['problem'] : '',
      version: typeof data['version'] === 'string' ? data['version'] : '',
    };
  }
  const error = reply['error'];
  return {
    connected: false,
    problem: typeof error === 'string' && error !== '' ? error : NOT_CONNECTED_ERROR,
    version: '',
  };
}

/**
 * 连接器的门面：能占住端口就用本机 bridge；端口被占就以客户端身份连对方的 /gemini-client 代问。
 * 每次调用都先试一次占端口，占端口的一方退出后，下一次调用就换回本机 bridge。
 */
export function createGateway(options) {
  const pending = new Map();
  let local = null;
  let socket = null;
  let opening = null;
  let seq = 0;
  let disposed = false;
  // 代问连的端口：占端口的那个连接器在哪个端口，就连哪个（默认端口被占时它可能换过）。
  let relayPort = options.port;
  // 端口被别的程序占着、又没有连接器可代问时的原因；有值就直接回它，不再说成「扩展没连上」。
  let portTaken = '';
  // 「默认端口」：正常就是 18765；单测注入别的值，免得真去占用户机器上的 18765。
  const defaultPort = positiveMs(options.defaultPort, DEFAULT_PORT);
  // 记录里的端口被占时往后找几个；单测注入 1，不真占二十多个端口。
  const fallbackSpan = positiveMs(options.fallbackSpan, PORT_FALLBACK_SPAN);
  // 探活的时长和重试间隔：默认照常量，单测传短的，不真等两秒。
  const probeTimeoutMs = positiveMs(options.timing?.probeTimeoutMs, PROBE_TIMEOUT_MS);
  const probeRetryDelayMs = positiveMs(options.timing?.probeRetryDelayMs, PROBE_RETRY_DELAY_MS);
  // 探过、探不通的那份记录：同一份别反复探，免得一轮找端口白等好几次。
  let recordProbeFailed = -1;

  /** 端口记录放哪：和连接器的口令、配对同一处（没给 stateDir 时连接器用 saveDir，这里跟着走）。 */
  function stateDirOf() {
    if (typeof options.stateDir === 'string' && options.stateDir !== '') return options.stateDir;
    if (typeof options.saveDir === 'string' && options.saveDir !== '') return options.saveDir;
    return '';
  }

  function recordedPort() {
    const dir = stateDirOf();
    return dir === '' ? undefined : loadRecordedPort(dir);
  }

  function recordPort(port) {
    const dir = stateDirOf();
    if (dir === '') return;
    try {
      saveRecordedPort(dir, port);
    } catch {
      /* 记不下来：这次照样能用，只是别的连接器下回还得自己找 */
    }
  }

  /** 把配对写向某个端口：让给别人代问、或换回默认端口时，扩展得跟着改过来。 */
  function writePairingFor(port) {
    if (typeof options.extensionDir !== 'string' || options.extensionDir === '') return;
    try {
      writeBootstrap(options.extensionDir, port, options.token);
    } catch {
      /* 写不进去：等它自己占住端口时再写 */
    }
  }

  /**
   * 写记录前再读一次记录：别的连接器刚写下别的端口、那边探得通，就让给它、改走代问，
   * 不拿自己的端口盖掉它的记录（两个连接器同时找端口时，后写的记录会让扩展指到已经关掉的那份）。
   * seen 是这次开始找端口时读到的记录：那个端口已经试过，不再探。
   */
  async function adoptRecordedPort(own, seen) {
    const now = recordedPort();
    if (now === undefined || now === own || now === seen) return false;
    if (now === recordProbeFailed) return false;
    if (!(await probeConnector(now))) {
      recordProbeFailed = now;
      return false;
    }
    const bridge = local;
    local = null;
    if (bridge !== null) {
      try {
        await bridge.close();
      } catch {
        /* 已经关了 */
      }
    }
    dropRelay();
    relayPort = now;
    portTaken = '';
    writePairingFor(now);
    return true;
  }

  /** 连一次 /gemini-client 问一句 status：答了才算认这份口令的 Gemini 连接器。 */
  function probeOnce(port) {
    return new Promise((resolveProbe) => {
      let done = false;
      let ws = null;
      let timer;
      const finish = (ok) => {
        if (done) return;
        done = true;
        globalThis.clearTimeout(timer);
        try {
          ws?.close();
        } catch {
          /* 已经断了 */
        }
        resolveProbe(ok);
      };
      timer = globalThis.setTimeout(() => finish(false), probeTimeoutMs);
      try {
        ws = new WebSocket(
          'ws://127.0.0.1:' + port + CLIENT_PATH + '?token=' + encodeURIComponent(options.token),
        );
      } catch {
        finish(false);
        return;
      }
      ws.on('error', () => finish(false));
      ws.on('close', () => finish(false));
      ws.once('open', () => {
        try {
          ws.send(JSON.stringify({ id: 'probe', op: 'status' }));
        } catch {
          finish(false);
        }
      });
      ws.on('message', (data) => {
        const frame = parseFrame(data);
        if (frame !== null && frame['id'] === 'probe') finish(true);
      });
    });
  }

  /** 端口上是不是认这份口令的 Gemini 连接器：问一句 status，没答上来退避再问一次。 */
  async function probeConnector(port) {
    if (await probeOnce(port)) return true;
    await new Promise((ok) => globalThis.setTimeout(ok, probeRetryDelayMs));
    return probeOnce(port);
  }

  function settlePending(error) {
    for (const id of Array.from(pending.keys())) {
      const waiter = pending.get(id);
      pending.delete(id);
      if (waiter !== undefined) waiter({ ok: false, error });
    }
  }

  function dropRelay() {
    const ws = socket;
    socket = null;
    if (ws === null) return;
    try {
      ws.close();
    } catch {
      /* 已经断了 */
    }
  }

  function openRelay() {
    return new Promise((resolveOpen, rejectOpen) => {
      const url =
        'ws://127.0.0.1:' + relayPort + CLIENT_PATH + '?token=' + encodeURIComponent(options.token);
      const ws = new WebSocket(url);
      socket = ws;
      let opened = false;
      ws.on('message', (data) => {
        const frame = parseFrame(data);
        if (frame === null) return;
        const id = String(frame['id']);
        const waiter = pending.get(id);
        if (waiter === undefined) return;
        pending.delete(id);
        waiter(frame);
      });
      ws.on('error', () => undefined);
      ws.once('open', () => {
        opened = true;
        resolveOpen(ws);
      });
      ws.once('error', (error) => {
        if (socket === ws) socket = null;
        if (!opened) rejectOpen(error);
      });
      ws.on('close', () => {
        if (socket === ws) socket = null;
        settlePending(NOT_CONNECTED_ERROR);
      });
    });
  }

  async function ensureRelay() {
    if (socket !== null && socket.readyState === 1) return socket;
    if (opening !== null) return opening;
    opening = openRelay();
    try {
      return await opening;
    } finally {
      opening = null;
    }
  }

  async function request(op, args, timeoutMs = REQUEST_TIMEOUT_MS, extra = {}) {
    let ws;
    if (portTaken !== '') return { ok: false, error: portTaken };
    try {
      ws = await ensureRelay();
    } catch {
      return { ok: false, error: NOT_CONNECTED_ERROR };
    }
    const id = String(++seq);
    return new Promise((resolveReply) => {
      const timer = globalThis.setTimeout(() => {
        pending.delete(id);
        resolveReply({ ok: false, error: NOT_CONNECTED_ERROR });
      }, timeoutMs);
      pending.set(id, (frame) => {
        globalThis.clearTimeout(timer);
        resolveReply(frame);
      });
      try {
        ws.send(JSON.stringify({ ...extra, id, op, args }));
      } catch {
        globalThis.clearTimeout(timer);
        pending.delete(id);
        resolveReply({ ok: false, error: NOT_CONNECTED_ERROR });
      }
    });
  }

  /**
   * 试着占这个端口：'bound' 占住了；'relay' 端口上是认这份口令的连接器，走代问；
   * 'foreign' 被别的程序占着。
   */
  async function bindOrProbe(port, writePairing) {
    try {
      local = await createBridge({ ...options, port, writePairing });
      portTaken = '';
      dropRelay();
      return 'bound';
    } catch (error) {
      if (!isPortBusy(error)) throw error;
    }
    if (relayPort === port && socket !== null && socket.readyState === 1) return 'relay';
    if (await probeConnector(port)) {
      if (relayPort !== port) {
        dropRelay();
        relayPort = port;
      }
      portTaken = '';
      return 'relay';
    }
    return 'foreign';
  }

  /**
   * 占端口：显式给了端口就只用它；没给就用记下的端口（没记过是 18765）。
   * 被别的程序占着就往后找空端口占住并记下来，扩展照新写的配对文件、别的连接器照记录找过来，
   * 每台电脑无需手动配置端口即可开箱使用。
   * 后面一圈都占着时再回头试默认端口：记录里的端口可能早被别的程序占了，默认端口空着就该回默认。
   */
  async function takeLocal() {
    if (local !== null) return local;
    const recorded = recordedPort();
    const fixed = options.portFixed === true;
    const start = fixed ? options.port : (recorded ?? options.port);
    // 配对由「扩展会指过来的那个端口」的持有者写：默认端口，或记录里的那个端口。
    // 记录里是别的端口、这次显式用默认端口起时也得写，并把记录改成当前端口，
    // 否则扩展一直指着记录里的旧端口，换了电脑、换了端口都连不上。
    const writesPairing = start === defaultPort || start === recorded;
    const first = await bindOrProbe(start, writesPairing);
    if (first === 'bound') {
      if (writesPairing && recorded !== start) recordPort(start);
      return local;
    }
    if (first === 'relay') return null;
    if (fixed) {
      portTaken =
        '端口 ' +
        start +
        ' 被别的程序占着（不是 Gemini 连接器），连接器起不来：关掉占端口的程序，或换个 --port / PORT';
      return null;
    }
    const last = Math.min(start + fallbackSpan, 65535);
    for (let port = start + 1; port <= last; port += 1) {
      // 别的连接器可能在这段时间里先占住并写下记录：先探记录，探得通就跟着它代问，不抢端口。
      if (await adoptRecordedPort(port, recorded)) return null;
      const next = await bindOrProbe(port, true);
      if (next === 'relay') return null;
      if (next !== 'bound') continue;
      // 占住了再看一眼记录：两个连接器同时找端口时，别拿后写的记录盖掉先占住的那个。
      if (await adoptRecordedPort(port, recorded)) return null;
      recordPort(port);
      return local;
    }
    if (start !== defaultPort) {
      if (await adoptRecordedPort(defaultPort, recorded)) return null;
      const back = await bindOrProbe(defaultPort, true);
      if (back === 'relay') return null;
      if (back === 'bound') {
        if (await adoptRecordedPort(defaultPort, recorded)) return null;
        recordPort(defaultPort);
        return local;
      }
    }
    portTaken =
      '端口 ' +
      start +
      ' 到 ' +
      last +
      ' 都被别的程序占着，Gemini 连接器起不来：关掉一些占端口的程序再试';
    return null;
  }

  async function ask(prompt, deepResearch = false, site = DEFAULT_SITE, files = undefined) {
    if (disposed) return { status: 'failed', error: CLOSED_ERROR };
    const bridge = await takeLocal();
    if (bridge !== null) return bridge.ask(prompt, deepResearch, site, files);
    const list = Array.isArray(files) ? files : [];
    if (list.length > 0) {
      // 代问前先在本机查一遍附件（同一台电脑，路径一样），报错不用绕到对端；对端交题时还会再查。
      const checked = checkFiles(list, typeof site === 'string' ? site : DEFAULT_SITE);
      if (!checked.ok) return { status: 'failed', error: checked.error };
      // 对端得认附件：老连接器不认 files，会只发提示词、把附件丢掉。
      const probe = await request('status', undefined, REQUEST_TIMEOUT_MS, {
        withConnectorVersion: true,
      });
      const data = probe['ok'] === true ? asRecord(probe['data']) : {};
      const known = Array.isArray(data['features']) ? data['features'] : [];
      if (!known.includes(FILES_FEATURE)) {
        return toResult(probe['ok'] === true ? { ok: false, error: RELAY_NO_FILES_ERROR } : probe);
      }
      return toResult(await request('ask', { prompt, deepResearch, site, files: list }));
    }
    return toResult(await request('ask', { prompt, deepResearch, site }));
  }

  async function result(id) {
    if (disposed) return { status: 'failed', error: CLOSED_ERROR };
    const bridge = await takeLocal();
    if (bridge !== null) return bridge.result(id);
    return toResult(await request('result', { id: String(id) }));
  }

  async function wait(id, maxMinutes) {
    if (disposed) return { status: 'failed', error: CLOSED_ERROR };
    const maxWaitMs = Math.round(clampWaitMinutes(maxMinutes) * 60 * 1000);
    const bridge = await takeLocal();
    if (bridge !== null) return bridge.wait(id, maxWaitMs);
    const reply = await request('wait', { id: String(id), maxWaitMs }, maxWaitMs + WAIT_SLACK_MS);
    return toResult(reply);
  }

  /**
   * 深度研究审方案：action 是 start（点「开始研究」等最终报告）或 revise（带 feedback 改方案）。
   * 占端口的就走本机 bridge，被占就发 op: 'plan' 让对端代办。
   */
  async function planAction(id, action, feedback) {
    if (disposed) return { status: 'failed', error: CLOSED_ERROR };
    const bridge = await takeLocal();
    if (bridge !== null) return bridge.planAction(id, action, feedback);
    const note = typeof feedback === 'string' ? feedback : '';
    return toResult(await request('plan', { id: String(id), action, feedback: note }));
  }

  async function status() {
    if (disposed) return { connected: false, problem: CLOSED_ERROR, version: '' };
    const bridge = await takeLocal();
    if (bridge !== null) return bridge.status();
    return toStatus(await request('status', undefined));
  }

  function isConnected() {
    if (local !== null) return local.isConnected();
    return socket !== null && socket.readyState === 1;
  }

  async function close() {
    if (disposed) return;
    disposed = true;
    dropRelay();
    settlePending(CLOSED_ERROR);
    const bridge = local;
    local = null;
    if (bridge !== null) await bridge.close();
  }

  return {
    ask,
    result,
    wait,
    planAction,
    status,
    isConnected,
    close,
    port: options.port,
    usingRelay: () => local === null,
  };
}

function asRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value : {};
}

function textResult(value, isError = false) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return { content: [{ type: 'text', text }], ...(isError ? { isError: true } : {}) };
}

/**
 * 工具层：工具名和参数沿用 mcp.mjs 的 TOOLS，接线是异步版——代问要过一次网络。
 */
export async function startGatewayStdio(gateway) {
  const server = new Server(
    { name: 'gemini-connector', version: '1.0.0' },
    { capabilities: { tools: {} } },
  );
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const name = request.params.name;
    const args = asRecord(request.params.arguments);
    if (name === 'gemini_ask') {
      const prompt = args['prompt'];
      if (typeof prompt !== 'string' || prompt === '') return textResult('prompt 不能为空', true);
      const site = typeof args['site'] === 'string' ? args['site'] : undefined;
      const files = args['files'];
      if (files !== undefined && !Array.isArray(files)) {
        return textResult('files 要是本机文件路径的数组', true);
      }
      return textResult(await gateway.ask(prompt, args['deepResearch'] === true, site, files));
    }
    if (name === 'gemini_result') {
      const id = args['id'];
      if (typeof id !== 'string' || id === '') return textResult('id 不能为空', true);
      return textResult(await gateway.result(id));
    }
    if (name === 'gemini_wait') {
      const id = args['id'];
      if (typeof id !== 'string' || id === '') return textResult('id 不能为空', true);
      return textResult(await gateway.wait(id, args['maxMinutes']));
    }
    if (name === 'gemini_plan_action') {
      const id = args['id'];
      if (typeof id !== 'string' || id === '') return textResult('id 不能为空', true);
      const action = args['action'];
      if (action !== 'start' && action !== 'revise') {
        return textResult('action 只能是 start 或 revise', true);
      }
      return textResult(await gateway.planAction(id, action, args['feedback']));
    }
    return textResult('不认识的工具：' + String(name), true);
  });
  await server.connect(new StdioServerTransport());
  return server;
}
