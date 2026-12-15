/*
 * Gemini 连接器：后台开关浏览器、扩展换新代码、用完删会话、题号前缀。
 * 浏览器开关用假的（只记调用），不碰真 Chrome；等待时长用 timing 调短，不真等几十秒。
 */
import { Buffer } from 'node:buffer';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { WebSocket } from 'ws';
import { afterEach, describe, expect, it } from 'vitest';
import { createBridge } from './bridge.mjs';
import {
  NOT_CONNECTED_ERROR,
  RELOAD_DEFERRED_TYPE,
  loadOrCreateToken,
  loadRunningBuild,
  pluginSettingsPath,
  saveRunningBuild,
} from './config.mjs';

// 扩展清单里那把公钥算出的固定编号（tests/unit/gemini-extension-key.test.ts 也核对它）。
const EXTENSION_ID = 'dkfjckffdmlmjhciddfibbopjpnllnmd';
const RELOAD_PAGE = 'chrome-extension://' + EXTENSION_ID + '/src/reload.html';

const openBridges = [];
const openSockets = [];
const tempDirs = [];

afterEach(async () => {
  for (const ws of openSockets.splice(0)) ws.terminate();
  for (const bridge of openBridges.splice(0)) await bridge.close();
  for (const dir of tempDirs.splice(0))
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});

async function freePort() {
  const server = createServer();
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('没拿到空闲端口');
  const port = address.port;
  await new Promise((ok) => server.close(() => ok()));
  return port;
}

async function until(predicate, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() <= deadline) {
    if (await predicate()) return;
    await new Promise((ok) => globalThis.setTimeout(ok, 10));
  }
  throw new Error('等条件超时');
}

function sleep(ms) {
  return new Promise((ok) => globalThis.setTimeout(ok, ms));
}

/**
 * 假的浏览器开关：只记调用；ours 决定「是不是风起的」，open 决定开浏览器的结果。
 * order 按调用先后记 ensureClosed / ensureOpen；state.closedGate 给上就等它解开才退完（模拟旧 Chrome 还在退）。
 */
function fakeBrowser(open = { launched: true }) {
  const calls = { ensureOpen: [], isOurs: 0, forget: 0, ensureClosed: 0 };
  const state = { ours: true, marked: true, closedGate: undefined };
  const order = [];
  return {
    calls,
    state,
    order,
    async ensureOpen(options) {
      order.push('ensureOpen');
      calls.ensureOpen.push(options ?? {});
      return open;
    },
    async isOurs() {
      calls.isOurs += 1;
      return state.ours;
    },
    forget() {
      calls.forget += 1;
      state.ours = false;
      state.marked = false;
    },
    async ensureClosed() {
      order.push('ensureClosed');
      calls.ensureClosed += 1;
      if (state.closedGate !== undefined) await state.closedGate;
      state.ours = false;
      state.marked = false;
      return true;
    },
    markedSync() {
      return state.marked;
    },
  };
}

async function makeBridge(extra = {}) {
  const root = mkdtempSync(join(tmpdir(), 'gemini-lifecycle-'));
  tempDirs.push(root);
  const saveDir = join(root, 'save');
  const extensionDir = join(root, 'extension');
  const logDir = join(root, 'log');
  const token = loadOrCreateToken(saveDir);
  const port = await freePort();
  const bridge = await createBridge({
    port,
    extensionDir,
    saveDir,
    logDir,
    token,
    writePairing: true,
    session: '',
    timing: {
      connectWaitMs: 400,
      idleCloseMs: 80,
      closeReplyMs: 500,
      reloadSettleMs: 100,
      reloadRetryMs: 100,
    },
    ...extra,
  });
  openBridges.push(bridge);
  // 写配对的连接器启动时把扩展代码同步过来、清单版本按代码指纹改过、写代码版本文件（版本加指纹）；
  // 不写配对的不同步，都没有。expected 是握手该报的代码版本，manifestVersion 是清单里的版本号。
  let manifestVersion;
  try {
    manifestVersion = JSON.parse(readFileSync(join(extensionDir, 'manifest.json'), 'utf8')).version;
  } catch {
    manifestVersion = '';
  }
  let expected;
  try {
    const text = readFileSync(join(extensionDir, 'src', 'build.js'), 'utf8');
    expected = /FENG_BUILD = '([^']*)'/.exec(text)?.[1] ?? '';
  } catch {
    expected = '';
  }
  return { root, saveDir, extensionDir, logDir, token, port, bridge, expected, manifestVersion };
}

/** 假扩展连上来；frames 收着连接器发来的每一帧。 */
function connectExtension(ctx, hello) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket('ws://127.0.0.1:' + ctx.port + '/gemini-bridge?token=' + ctx.token);
    openSockets.push(ws);
    const frames = [];
    ws.on('message', (data) => {
      try {
        frames.push(JSON.parse(Buffer.from(data).toString('utf8')));
      } catch {
        /* 不是 JSON 不管 */
      }
    });
    ws.on('error', () => undefined);
    ws.once('error', reject);
    ws.once('open', () => {
      ws.send(JSON.stringify({ type: 'hello', ...hello }));
      resolve({ ws, frames, send: (payload) => ws.send(JSON.stringify(payload)) });
    });
  });
}

async function frameOf(ext, predicate, timeoutMs = 3000) {
  let found;
  await until(() => {
    found = ext.frames.find(predicate);
    return found !== undefined;
  }, timeoutMs);
  return found;
}

describe('Gemini 连接器：后台开浏览器', () => {
  it('扩展没连上时交题：先排上、后台开浏览器（先换扩展新代码），扩展连上后派题并记下新代码已生效', async () => {
    const browser = fakeBrowser();
    const ctx = await makeBridge({ browser });
    expect(ctx.bridge.ask('你好')).toEqual({ id: '1' });
    expect(ctx.bridge.result('1').status).toBe('queued');
    await until(() => browser.calls.ensureOpen.length === 1);
    // 从没确认过新代码生效：起始页给换新代码页。
    expect(browser.calls.ensureOpen[0]).toEqual({ startUrl: RELOAD_PAGE });

    const ext = await connectExtension(ctx, { version: ctx.expected, build: ctx.expected });
    const ask = await frameOf(ext, (f) => f.type === 'ask');
    expect(ask).toMatchObject({ type: 'ask', id: '1', prompt: '你好', site: 'gemini' });
    expect(loadRunningBuild(ctx.saveDir)).toBe(ctx.expected);
    // 代码版本对得上，不让扩展重载。
    expect(ext.frames.some((f) => f.type === 'reload')).toBe(false);
  });

  it('新代码确认生效过：下次后台开浏览器不带换新代码页', async () => {
    const browser = fakeBrowser();
    const ctx = await makeBridge({ browser });
    saveRunningBuild(ctx.saveDir, ctx.expected);
    ctx.bridge.ask('再问一句');
    await until(() => browser.calls.ensureOpen.length === 1);
    expect(browser.calls.ensureOpen[0]).toEqual({ startUrl: '' });
  });

  it('生效过的代码指纹一样、只是清单版本号不同：也不带换新代码页', async () => {
    const browser = fakeBrowser();
    const ctx = await makeBridge({ browser });
    const fingerprint = ctx.expected.slice(ctx.expected.lastIndexOf('+') + 1);
    saveRunningBuild(ctx.saveDir, '1.0.0.4+' + fingerprint);
    ctx.bridge.ask('再问一句');
    await until(() => browser.calls.ensureOpen.length === 1);
    expect(browser.calls.ensureOpen[0]).toEqual({ startUrl: '' });
  });

  it('开浏览器出错：排着的题当场报错，带上原因', async () => {
    const browser = fakeBrowser({ launched: false, error: '没找到 Chrome：装好谷歌浏览器' });
    const ctx = await makeBridge({ browser });
    ctx.bridge.ask('问一句');
    await until(() => ctx.bridge.result('1').status === 'failed');
    expect(ctx.bridge.result('1')).toEqual({
      status: 'failed',
      error: '没找到 Chrome：装好谷歌浏览器',
    });
  });

  it('等不到扩展连上：到点把排着的题报错退回；自己开的和本来就开着的说法不同', async () => {
    const launched = await makeBridge({ browser: fakeBrowser({ launched: true }) });
    launched.bridge.ask('问一句');
    await until(() => launched.bridge.result('1').status === 'failed');
    expect(launched.bridge.result('1').error).toContain('已在后台打开 Chrome');

    const running = await makeBridge({ browser: fakeBrowser({ launched: false }) });
    running.bridge.ask('问一句');
    await until(() => running.bridge.result('1').status === 'failed');
    expect(running.bridge.result('1').error).toContain('Chrome 开着');
  });

  it('不写配对的连接器不自动开浏览器：扩展只连配对文件里那个，开了也白开', async () => {
    // 万一判断坏了也开不出真 Chrome：把找 Chrome 的几处都指到空目录。
    const saved = {};
    const keys = ['GEMINI_CHROME_PATH', 'ProgramFiles', 'ProgramFiles(x86)', 'LOCALAPPDATA'];
    const nowhere = mkdtempSync(join(tmpdir(), 'gemini-no-chrome-'));
    tempDirs.push(nowhere);
    for (const key of keys) {
      saved[key] = process.env[key];
      process.env[key] = key === 'GEMINI_CHROME_PATH' ? join(nowhere, 'chrome.exe') : nowhere;
    }
    try {
      const ctx = await makeBridge({ autoBrowser: true, writePairing: false });
      expect(ctx.bridge.ask('问一句')).toEqual({ status: 'failed', error: NOT_CONNECTED_ERROR });
    } finally {
      for (const key of keys) {
        if (saved[key] === undefined) delete process.env[key];
        else process.env[key] = saved[key];
      }
    }
  });
});

describe('Gemini 连接器：用完关浏览器', () => {
  async function answeredOnce(browser) {
    const ctx = await makeBridge({ browser });
    const ext = await connectExtension(ctx, { version: ctx.expected, build: ctx.expected });
    ctx.bridge.ask('问一句');
    await frameOf(ext, (f) => f.type === 'ask');
    ext.send({ type: 'answer', id: '1', text: '答', links: [] });
    await until(() => ctx.bridge.result('1').status === 'done');
    return { ctx, ext };
  }

  it('答完空闲到点：确认是风起的才让扩展关窗口，扩展回已关后等进程退出', async () => {
    const browser = fakeBrowser();
    const { ext } = await answeredOnce(browser);
    const close = await frameOf(ext, (f) => f.type === 'close-browser');
    expect(close).toEqual({ type: 'close-browser', id: 'close-1' });
    expect(browser.calls.isOurs).toBeGreaterThan(0);
    ext.send({ type: 'close-browser-result', id: 'close-1', closed: true });
    await until(() => browser.calls.ensureClosed === 1);
    expect(browser.calls.forget).toBe(0);
  });

  it('扩展说里面有用户自己的页：这次不关、标记留着，下次空闲再问一次', async () => {
    const browser = fakeBrowser();
    const { ext } = await answeredOnce(browser);
    await frameOf(ext, (f) => f.type === 'close-browser');
    ext.send({ type: 'close-browser-result', id: 'close-1', closed: false, reason: 'user-tabs' });
    // 标记没删：那个 Chrome 还是风起的，用户的页关掉以后还能关得掉。
    const again = await frameOf(ext, (f) => f.type === 'close-browser' && f.id === 'close-2');
    expect(again).toEqual({ type: 'close-browser', id: 'close-2' });
    expect(browser.calls.forget).toBe(0);
    expect(browser.state.marked).toBe(true);
    expect(browser.calls.ensureClosed).toBe(0);
  });

  it('扩展没连上到点：走进程级关（只关 isOurs 认准的那个），不发关闭请求', async () => {
    const browser = fakeBrowser();
    const ctx = await makeBridge({ browser });
    ctx.bridge.ask('问一句');
    await until(() => ctx.bridge.result('1').status === 'failed');
    await until(() => browser.calls.ensureClosed === 1);
    expect(browser.calls.isOurs).toBeGreaterThan(0);
    expect(browser.calls.forget).toBe(0);

    // 不是风起的（用户自己开的 Chrome）：进程级兜底也不碰。
    const theirs = fakeBrowser();
    theirs.state.ours = false;
    const other = await makeBridge({ browser: theirs });
    other.bridge.ask('问一句');
    await until(() => other.bridge.result('1').status === 'failed');
    await sleep(300);
    expect(theirs.calls.ensureClosed).toBe(0);
  });

  it('不是风起的浏览器（用户自己开的）：不发关窗口', async () => {
    const browser = fakeBrowser();
    browser.state.ours = false;
    const { ext } = await answeredOnce(browser);
    await until(() => browser.calls.isOurs > 0);
    await sleep(200);
    expect(ext.frames.some((f) => f.type === 'close-browser')).toBe(false);
  });

  it('连接器退出：发的关闭请求带 closeRequestId，扩展回已关后等进程退出', async () => {
    const browser = fakeBrowser();
    const ctx = await makeBridge({ browser });
    const ext = await connectExtension(ctx, { version: ctx.expected, build: ctx.expected });
    await frameOf(ext, (f) => f.type === 'hello-ok');
    const closing = ctx.bridge.close();
    const frame = await frameOf(ext, (f) => f.type === 'close-browser');
    expect(frame).toEqual({ type: 'close-browser', id: 'close-1' });
    ext.send({ type: 'close-browser-result', id: frame.id, closed: true });
    await closing;
    expect(browser.calls.ensureClosed).toBe(1);
    expect(browser.calls.forget).toBe(0);
  });

  it('连接器退出：标记在但不是风起的（残留标记）不发关闭请求', async () => {
    const browser = fakeBrowser();
    browser.state.ours = false;
    browser.state.marked = true;
    const ctx = await makeBridge({ browser });
    const ext = await connectExtension(ctx, { version: ctx.expected, build: ctx.expected });
    await frameOf(ext, (f) => f.type === 'hello-ok');
    await ctx.bridge.close();
    expect(ext.frames.some((f) => f.type === 'close-browser')).toBe(false);
    expect(browser.calls.ensureClosed).toBe(0);
  });

  it('刚发关闭请求扩展就断线：新题先等旧 Chrome 退完再开浏览器', async () => {
    const browser = fakeBrowser();
    const { ctx, ext } = await answeredOnce(browser);
    await frameOf(ext, (f) => f.type === 'close-browser');
    // 让进程级关闭停住：模拟旧 Chrome 还在退。
    let release;
    browser.state.closedGate = new Promise((ok) => {
      release = ok;
    });
    // 这一轮之前可能已经开过浏览器（题到得比扩展握手早），只看这次新开没新开。
    const openedBefore = browser.calls.ensureOpen.length;
    ext.ws.terminate();
    await until(() => browser.calls.ensureClosed === 1);
    expect(ctx.bridge.ask('再问一句')).toEqual({ id: '2' });
    await sleep(150);
    expect(browser.calls.ensureOpen.length).toBe(openedBefore);
    release();
    await until(() => browser.calls.ensureOpen.length === openedBefore + 1);
    // 旧 Chrome 退完才开新的。
    expect(browser.order.at(-1)).toBe('ensureOpen');
  });

  it('深度研究等审方案时不关；点开始研究、报告收回后才关', async () => {
    const browser = fakeBrowser();
    const ctx = await makeBridge({ browser });
    const ext = await connectExtension(ctx, { version: ctx.expected, build: ctx.expected });
    ctx.bridge.ask('研究一下', true);
    await frameOf(ext, (f) => f.type === 'ask' && f.deepResearch === true);
    ext.send({ type: 'plan', id: '1', plan: '拟定方案' });
    await until(() => ctx.bridge.result('1').status === 'awaiting_plan');
    await sleep(250);
    expect(ext.frames.some((f) => f.type === 'close-browser')).toBe(false);

    expect(ctx.bridge.planAction('1', 'start')).toMatchObject({ status: 'running' });
    await frameOf(ext, (f) => f.type === 'plan-action');
    await sleep(250);
    expect(ext.frames.some((f) => f.type === 'close-browser')).toBe(false);

    ext.send({ type: 'answer', id: '1', text: '报告', links: [] });
    await until(() => ctx.bridge.result('1').status === 'done');
    await frameOf(ext, (f) => f.type === 'close-browser');
  });
});

describe('Gemini 连接器：扩展换新代码', () => {
  it('扩展报的代码版本对不上：没题在跑就让它重载，同一版本只要一次', async () => {
    const ctx = await makeBridge({ browser: fakeBrowser() });
    const first = await connectExtension(ctx, { version: ctx.expected, build: '0.0.0.1' });
    const reload = await frameOf(first, (f) => f.type === 'reload');
    expect(reload).toEqual({ type: 'reload', version: ctx.expected });
    first.ws.terminate();

    const again = await connectExtension(ctx, { version: ctx.expected, build: '0.0.0.1' });
    await frameOf(again, (f) => f.type === 'hello-ok');
    await sleep(150);
    expect(again.frames.some((f) => f.type === 'reload')).toBe(false);
  });

  it('不报代码版本的老扩展：它也不认重载，不发，照常派题；状态里提示重启一次 Chrome', async () => {
    const ctx = await makeBridge({ browser: fakeBrowser() });
    const ext = await connectExtension(ctx, { version: '1.0.0' });
    ctx.bridge.ask('问一句');
    await frameOf(ext, (f) => f.type === 'ask');
    expect(ext.frames.some((f) => f.type === 'reload')).toBe(false);
    expect(loadRunningBuild(ctx.saveDir)).toBe('');
    expect(ctx.bridge.status(true).notice).toContain('重启');
    // 老三件的 status 不多带东西。
    expect(ctx.bridge.status()).not.toHaveProperty('notice');
  });

  it('代码版本未知（报了空串）且 Chrome 开着：让扩展重载；扩展不认、连接一直不断，到点写提示、照常派题', async () => {
    const ctx = await makeBridge({ browser: fakeBrowser() });
    const ext = await connectExtension(ctx, { version: ctx.manifestVersion, build: '' });
    expect(await frameOf(ext, (f) => f.type === 'reload')).toEqual({
      type: 'reload',
      version: ctx.expected,
    });
    ctx.bridge.ask('问一句');
    // 重载落定前先不派题。
    await sleep(40);
    expect(ext.frames.some((f) => f.type === 'ask')).toBe(false);
    await frameOf(ext, (f) => f.type === 'ask');
    expect(ctx.bridge.status(true).notice).toContain('重启');
  });

  it('真重载了（连接断开、新代码连回来）：不写提示，记下新代码已生效', async () => {
    const ctx = await makeBridge({ browser: fakeBrowser() });
    const old = await connectExtension(ctx, { version: ctx.manifestVersion, build: '0.0.0.1' });
    await frameOf(old, (f) => f.type === 'reload');
    old.ws.terminate();
    const fresh = await connectExtension(ctx, {
      version: ctx.manifestVersion,
      build: ctx.expected,
    });
    await frameOf(fresh, (f) => f.type === 'hello-ok');
    await sleep(200);
    expect(ctx.bridge.status(true)).not.toHaveProperty('notice');
    expect(loadRunningBuild(ctx.saveDir)).toBe(ctx.expected);
  });

  it('让它重载过一次、连回来还是旧代码：不再发，写提示重启一次 Chrome', async () => {
    const ctx = await makeBridge({ browser: fakeBrowser() });
    const first = await connectExtension(ctx, { version: ctx.manifestVersion, build: '0.0.0.1' });
    await frameOf(first, (f) => f.type === 'reload');
    first.ws.terminate();
    const again = await connectExtension(ctx, { version: ctx.manifestVersion, build: '0.0.0.1' });
    await frameOf(again, (f) => f.type === 'hello-ok');
    await until(() => ctx.bridge.status(true).notice !== undefined);
    expect(again.frames.some((f) => f.type === 'reload')).toBe(false);
  });

  it('扩展手上有题回 reload-deferred：先照常派题、不写提示，最后一件收完再补发 reload', async () => {
    const ctx = await makeBridge({ browser: fakeBrowser() });
    const ext = await connectExtension(ctx, { version: ctx.manifestVersion, build: '0.0.0.1' });
    await frameOf(ext, (f) => f.type === 'reload');
    ext.send({ type: RELOAD_DEFERRED_TYPE, version: ctx.expected, busy: 1 });
    // 往后放了就不用等重载落定：题当场派出去。
    ctx.bridge.ask('问一句');
    await frameOf(ext, (f) => f.type === 'ask');
    await sleep(250);
    expect(ext.frames.filter((f) => f.type === 'reload')).toHaveLength(1);
    expect(ctx.bridge.status(true)).not.toHaveProperty('notice');

    ext.send({ type: 'answer', id: '1', text: '答', links: [] });
    await until(() => ext.frames.filter((f) => f.type === 'reload').length === 2);
    expect(ext.frames.filter((f) => f.type === 'reload')[1]).toEqual({
      type: 'reload',
      version: ctx.expected,
    });
  });

  it('连接器这头没题、扩展还在收尾也回 reload-deferred：隔一会儿再补发', async () => {
    const ctx = await makeBridge({ browser: fakeBrowser() });
    const ext = await connectExtension(ctx, { version: ctx.manifestVersion, build: '0.0.0.1' });
    await frameOf(ext, (f) => f.type === 'reload');
    ext.send({ type: RELOAD_DEFERRED_TYPE, version: ctx.expected, busy: 1 });
    await until(() => ext.frames.filter((f) => f.type === 'reload').length === 2);
  });

  it('清单版本号一样、代码指纹不同（清单丢了版本号重数撞上旧号）：照样认成旧代码、让它重载', async () => {
    const ctx = await makeBridge({ browser: fakeBrowser() });
    expect(ctx.expected.startsWith(ctx.manifestVersion + '+')).toBe(true);
    const ext = await connectExtension(ctx, {
      version: ctx.manifestVersion,
      build: ctx.manifestVersion + '+000000000000',
    });
    expect(await frameOf(ext, (f) => f.type === 'reload')).toEqual({
      type: 'reload',
      version: ctx.expected,
    });
    expect(loadRunningBuild(ctx.saveDir)).toBe('');
  });

  it('代码指纹一样、清单版本号不同（稳定目录清单被重写、计数回退）：算新代码，不重载、不提示重启（2026-12-15）', async () => {
    const ctx = await makeBridge({ browser: fakeBrowser() });
    const fingerprint = ctx.expected.slice(ctx.expected.lastIndexOf('+') + 1);
    const cached = '1.0.0.4+' + fingerprint;
    expect(cached).not.toBe(ctx.expected);
    const ext = await connectExtension(ctx, { version: '1.0.0.4', build: cached });
    await frameOf(ext, (f) => f.type === 'hello-ok');
    ctx.bridge.ask('问一句');
    await frameOf(ext, (f) => f.type === 'ask');
    await sleep(150);
    expect(ext.frames.some((f) => f.type === 'reload')).toBe(false);
    expect(ctx.bridge.status(true)).not.toHaveProperty('notice');
    expect(loadRunningBuild(ctx.saveDir)).toBe(cached);
  });

  it('刚带着换新代码页后台开的 Chrome：扩展连上还是旧代码时不另发 reload，那一页重载不成到点写提示', async () => {
    const browser = fakeBrowser();
    const ctx = await makeBridge({ browser });
    ctx.bridge.ask('问一句');
    await until(() => browser.calls.ensureOpen.length === 1);
    expect(browser.calls.ensureOpen[0]).toEqual({ startUrl: RELOAD_PAGE });
    await sleep(20);
    const ext = await connectExtension(ctx, { version: ctx.manifestVersion, build: '0.0.0.1' });
    await frameOf(ext, (f) => f.type === 'ask');
    expect(ext.frames.some((f) => f.type === 'reload')).toBe(false);
    expect(ctx.bridge.status(true).notice).toContain('重启');
  });
});

describe('Gemini 连接器：用完删会话', () => {
  it('默认交题带 deleteChat；设置里改成留着就不带；谷歌搜索 AI 模式没有会话可删', async () => {
    const ctx = await makeBridge({ browser: fakeBrowser() });
    const ext = await connectExtension(ctx, { version: ctx.expected, build: ctx.expected });
    ctx.bridge.ask('第一句');
    expect(await frameOf(ext, (f) => f.type === 'ask' && f.id === '1')).toMatchObject({
      deleteChat: true,
    });

    const settings = pluginSettingsPath(ctx.saveDir);
    mkdirSync(join(settings, '..'), { recursive: true });
    writeFileSync(settings, JSON.stringify({ keepChats: true }), 'utf8');
    ctx.bridge.ask('第二句');
    expect(await frameOf(ext, (f) => f.type === 'ask' && f.id === '2')).toMatchObject({
      deleteChat: false,
    });

    writeFileSync(settings, JSON.stringify({ keepChats: false }), 'utf8');
    ctx.bridge.ask('第三句', false, 'search');
    expect(await frameOf(ext, (f) => f.type === 'ask' && f.id === '3')).toMatchObject({
      site: 'search',
      deleteChat: false,
    });
  });

  it('扩展报回删会话的结果：记进这一题的流水', async () => {
    const ctx = await makeBridge({ browser: fakeBrowser() });
    const ext = await connectExtension(ctx, { version: ctx.expected, build: ctx.expected });
    ctx.bridge.ask('问一句');
    await frameOf(ext, (f) => f.type === 'ask');
    ext.send({ type: 'answer', id: '1', text: '答', links: [] });
    ext.send({ type: 'cleanup-done', id: '1', ok: false, step: 'rejected' });
    await until(() => {
      const files = readdirSync(ctx.logDir, { withFileTypes: true }).filter((d) => d.isFile());
      return files.some((d) =>
        readFileSync(join(ctx.logDir, d.name), 'utf8').includes('#1 删会话 没删成 停在=rejected'),
      );
    });
  });
});

describe('Gemini 连接器：题号', () => {
  it('默认带本次连接器的随机前缀：重启后旧标签页报回的旧题号对不上新题', async () => {
    const a = await makeBridge({ browser: fakeBrowser(), session: undefined });
    const b = await makeBridge({ browser: fakeBrowser(), session: undefined });
    const idA = a.bridge.ask('一').id;
    const idB = b.bridge.ask('二').id;
    expect(idA).toMatch(/^[0-9a-f]{6}-1$/);
    expect(idB).toMatch(/^[0-9a-f]{6}-1$/);
    expect(idA).not.toBe(idB);
  });
});
