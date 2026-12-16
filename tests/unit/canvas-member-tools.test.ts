import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { createPluginCapabilities } from '../../apps/base/src/kernel/capabilities';

/** 成员读、改画布：纯函数、改名删除、插件命令、MCP 工具、派活挂载一起验。 */

interface Node {
  id: string;
  type: string;
  position: { x: number; y: number };
  data: Record<string, unknown>;
}
interface Canvas {
  version: number;
  name: string;
  createdAt: string;
  updatedAt: string;
  nodes: Node[];
  edges: { id: string; source: string; target: string }[];
}
interface Step {
  第几步: number;
  结果: string;
  id?: string;
}

const agent = (await import(
  new URL('../../plugins/canvas/server/agent.mjs', import.meta.url).href
)) as {
  MAX_ACTIONS: number;
  describeCanvas: (name: string, canvas: Canvas) => Record<string, unknown>;
  applyActions: (
    canvas: Canvas,
    actions: unknown,
  ) => { canvas: Canvas; results: Step[]; changed: boolean };
};
const store = (await import(
  new URL('../../plugins/canvas/server/store.mjs', import.meta.url).href
)) as {
  createCanvas: (fs: unknown, root: string, name: string) => Promise<{ ok: boolean }>;
  loadCanvas: (fs: unknown, root: string, name: string) => Promise<{ ok: boolean; canvas: Canvas }>;
  saveCanvas: (fs: unknown, root: string, name: string, canvas: Canvas) => Promise<{ ok: boolean }>;
  renameCanvas: (
    fs: unknown,
    root: string,
    from: string,
    to: string,
  ) => Promise<{ ok: boolean; error?: string; name?: string }>;
  deleteCanvas: (
    fs: unknown,
    root: string,
    name: string,
  ) => Promise<{ ok: boolean; error?: string }>;
};
const plugin = (await import(
  new URL('../../plugins/canvas/server/index.mjs', import.meta.url).href
)) as {
  default: (ctx: unknown, resources: Record<string, unknown>) => () => void;
};
const mcp = (await import(new URL('../../plugins/canvas/mcp/core.mjs', import.meta.url).href)) as {
  TOOLS: { name: string }[];
  createCanvasMcp: (deps: {
    send: (op: string, args: Record<string, unknown>) => Promise<Record<string, unknown>>;
  }) => { handleMessage: (message: unknown) => Promise<Record<string, unknown> | null> };
};
const mcpServer = (await import(
  new URL('../../plugins/canvas/mcp/server.mjs', import.meta.url).href
)) as {
  createBaseSender: (options: {
    port: string;
    token: string;
    WebSocketImpl?: unknown;
  }) => (op: string, args: Record<string, unknown>) => Promise<Record<string, unknown>>;
};
const planStartModule = (await import(
  new URL('../../plugins/dispatch/server/plan-start.mjs', import.meta.url).href
)) as {
  createPlanStart: (shared: Record<string, unknown>) => {
    mcpServersFor(payload: Record<string, unknown>): {
      name: string;
      command?: string;
      args?: string[];
      env?: Record<string, string>;
    }[];
  };
};

const PLUGIN_DIR = fileURLToPath(new URL('../../plugins/canvas', import.meta.url));
const temps: string[] = [];
afterAll(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

function blank(nodes: Node[] = [], edges: Canvas['edges'] = []): Canvas {
  return { version: 1, name: '草图', createdAt: '', updatedAt: '', nodes, edges };
}

/** 真文件系统：回收站换成挪进测试目录，Linux 上也能跑。 */
function realFs() {
  const dataDir = mkdtempSync(join(tmpdir(), 'feng-canvas-member-'));
  temps.push(dataDir);
  const trashDir = join(dataDir, '回收站');
  const capabilities = createPluginCapabilities('canvas', {
    pluginDir: PLUGIN_DIR,
    dataDir,
    trash: async (path: string) => {
      mkdirSync(trashDir, { recursive: true });
      const { renameSync } = await import('node:fs');
      renameSync(path, join(trashDir, `${Date.now()}-${path.split(/[\\/]/u).pop() ?? ''}`));
    },
  });
  return { dataDir, root: join(dataDir, '画布'), trashDir, fs: capabilities.fs() };
}

describe('成员改画布的动作', () => {
  const text: Node = {
    id: 'a',
    type: 'text',
    position: { x: 0, y: 0 },
    data: { text: '旧', width: 240, height: 140 },
  };
  const image: Node = {
    id: 'img',
    type: 'image',
    position: { x: 300, y: 0 },
    data: { src: '素材/x.png', width: 200, height: 100 },
  };

  it('读出来的块用中文讲清种类、位置和连线', () => {
    const view = agent.describeCanvas(
      '草图',
      blank([text, image], [{ id: 'e1', source: 'a', target: 'img' }]),
    );
    expect(view).toMatchObject({
      画布: '草图',
      块: [
        { id: 'a', 种类: '文字块', 文字: '旧' },
        { id: 'img', 种类: '图片块', 素材: '素材/x.png' },
      ],
      连线: [{ id: 'e1', 从: 'a', 到: 'img' }],
    });
  });

  it('每步单独判：做成的照做，认不得和找不到的写清没做的原因', () => {
    const { canvas, results, changed } = agent.applyActions(blank([text, image]), [
      { op: 'set_text', id: 'a', text: '新' },
      { op: 'add_text', text: '旁边', near: 'a' },
      { op: 'set_text', id: 'img', text: 'x' },
      { op: 'move', id: 'nope', x: 1, y: 1 },
      { op: 'add_label', id: 'img', text: '标题', x: 0.5, y: 0.1, color: '#ffffff' },
      { op: 'set_crop', id: 'img', x: 0.5, y: 0, width: 0.8, height: 1 },
      { op: 'fly' },
    ]);
    expect(changed).toBe(true);
    expect(canvas.nodes.find((node) => node.id === 'a')?.data['text']).toBe('新');
    const added = canvas.nodes.find((node) => node.data['text'] === '旁边');
    expect(added?.position).toEqual({ x: 280, y: 0 });
    expect(canvas.edges).toEqual([expect.objectContaining({ source: 'a', target: added?.id })]);
    expect(canvas.nodes.find((node) => node.id === 'img')?.data['labels']).toEqual([
      expect.objectContaining({ text: '标题', x: 0.5, y: 0.1, color: '#ffffff' }),
    ]);
    expect(results.map((step) => step.结果.startsWith('没做'))).toEqual([
      false,
      false,
      true,
      true,
      false,
      true,
      true,
    ]);
  });

  it('删块连着它的线一起删；原画布不动', () => {
    const source = blank([text, image], [{ id: 'e1', source: 'a', target: 'img' }]);
    const { canvas } = agent.applyActions(source, [{ op: 'delete', id: 'img' }]);
    expect(canvas.nodes.map((node) => node.id)).toEqual(['a']);
    expect(canvas.edges).toEqual([]);
    expect(source.nodes).toHaveLength(2);
  });

  it('连着加几块不叠在一起', () => {
    const { canvas } = agent.applyActions(blank([text]), [
      { op: 'add_text', text: '一' },
      { op: 'add_text', text: '二' },
    ]);
    const xs = canvas.nodes.map((node) => node.position.x);
    expect(new Set(xs).size).toBe(3);
  });

  it('一步没成就不算改过', () => {
    expect(agent.applyActions(blank([text]), [{ op: 'move', id: 'x', x: 0, y: 0 }]).changed).toBe(
      false,
    );
  });
});

describe('画布改名、删除', () => {
  it('改名连素材一起搬过去，旧文件夹进回收站', async () => {
    const { fs, root, trashDir } = realFs();
    await store.createCanvas(fs, root, '旧名');
    const assets = join(root, '旧名', '素材');
    mkdirSync(join(assets, '子'), { recursive: true });
    writeFileSync(join(assets, '子', 'a.png'), 'png');
    const loaded = await store.loadCanvas(fs, root, '旧名');
    await store.saveCanvas(fs, root, '旧名', {
      ...loaded.canvas,
      nodes: [{ id: 'i', type: 'image', position: { x: 0, y: 0 }, data: { src: '素材/子/a.png' } }],
    });
    const renamed = await store.renameCanvas(fs, root, '旧名', '新名');
    expect(renamed).toMatchObject({ ok: true, name: '新名' });
    expect(readFileSync(join(root, '新名', '素材', '子', 'a.png'), 'utf8')).toBe('png');
    const moved = await store.loadCanvas(fs, root, '新名');
    expect(moved.canvas.nodes).toHaveLength(1);
    expect(moved.canvas.name).toBe('新名');
    expect(existsSync(join(root, '旧名'))).toBe(false);
    expect(existsSync(trashDir)).toBe(true);
  });

  it('重名、空名不改，原画布留着', async () => {
    const { fs, root } = realFs();
    await store.createCanvas(fs, root, '甲');
    await store.createCanvas(fs, root, '乙');
    expect((await store.renameCanvas(fs, root, '甲', '乙')).ok).toBe(false);
    expect((await store.renameCanvas(fs, root, '甲', '')).ok).toBe(false);
    expect(existsSync(join(root, '甲'))).toBe(true);
  });

  it('删除送回收站，找不到的回 not-found', async () => {
    const { fs, root } = realFs();
    await store.createCanvas(fs, root, '丙');
    expect(await store.deleteCanvas(fs, root, '丙')).toEqual({ ok: true });
    expect(existsSync(join(root, '丙'))).toBe(false);
    expect(await store.deleteCanvas(fs, root, '丙')).toEqual({ ok: false, error: 'not-found' });
  });
});

/** 真起画布插件：命令经 canvas/command 进，回执和「别处改了」经 canvas/state 出。 */
function bootPlugin() {
  const { fs, dataDir } = realFs();
  const handlers = new Map<string, (payload: unknown) => void>();
  const emitted: Record<string, unknown>[] = [];
  const services = new Map<string, unknown>();
  const ctx = {
    on: (event: string, handler: (payload: unknown) => void) => {
      handlers.set(event, handler);
      return () => handlers.delete(event);
    },
    emit: (_event: string, payload: { state?: Record<string, unknown> }) => {
      if (payload.state !== undefined) emitted.push(payload.state);
    },
    effect: (fn: () => unknown) => fn(),
    fs: () => fs,
  };
  const stop = plugin.default(ctx, {
    dataDir,
    pluginDir: PLUGIN_DIR,
    provide: (name: string, service: unknown) => {
      services.set(`canvas:${name}`, service);
      return { dispose: () => services.delete(`canvas:${name}`) };
    },
  });
  let sequence = 0;
  async function send(op: string, args: Record<string, unknown> = {}) {
    const requestId = `t-${(sequence += 1)}`;
    handlers.get('canvas/command')?.({ ...args, op, requestId });
    for (let i = 0; i < 200; i += 1) {
      const reply = emitted.find((state) => state['requestId'] === requestId);
      if (reply !== undefined) return reply;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    throw new Error('没等到回执');
  }
  return { send, emitted, services, stop };
}

describe('画布插件给成员的命令', () => {
  it('成员能建、读、改画布，改完告诉界面换最新的', async () => {
    const boot = bootPlugin();
    const edited = await boot.send('canvas.agentEdit', {
      name: '成员画的',
      create: true,
      actions: [{ op: 'add_text', text: '你好' }],
    });
    expect(edited).toMatchObject({ ok: true, results: [expect.objectContaining({ 第几步: 1 })] });
    expect(boot.emitted).toContainEqual({ changed: { name: '成员画的', by: 'member' } });
    const listed = await boot.send('canvas.agentRead');
    expect(listed).toMatchObject({ ok: true, canvases: ['成员画的'] });
    const read = await boot.send('canvas.agentRead', { name: '成员画的' });
    expect(read['view']).toMatchObject({ 块: [{ 种类: '文字块', 文字: '你好' }] });
    boot.stop();
  });

  it('界面改名、删除也走命令，清单跟着刷新', async () => {
    const boot = bootPlugin();
    await boot.send('canvas.create', { name: '甲' });
    expect(await boot.send('canvas.rename', { name: '甲', to: '乙' })).toMatchObject({ ok: true });
    expect(await boot.send('canvas.delete', { name: '乙' })).toMatchObject({ ok: true });
    expect(boot.emitted.filter((state) => 'changed' in state)).toHaveLength(2);
    boot.stop();
  });

  it('服务给出画布工具的启动配置，插件关掉后回 null', () => {
    const boot = bootPlugin();
    const service = boot.services.get('canvas:service') as { mcpLaunch: unknown };
    expect(service.mcpLaunch).toMatchObject({
      args: [join(PLUGIN_DIR, 'mcp', 'server.mjs')],
      env: { ELECTRON_RUN_AS_NODE: '1' },
    });
    boot.stop();
    expect(service.mcpLaunch).toBeNull();
  });
});

describe('画布 MCP 工具', () => {
  async function ready(
    send: (op: string, args: Record<string, unknown>) => Promise<Record<string, unknown>>,
  ) {
    const server = mcp.createCanvasMcp({ send });
    await server.handleMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18' },
    });
    await server.handleMessage({ jsonrpc: '2.0', method: 'notifications/initialized' });
    return server;
  }

  it('列出列、读、改三个工具', async () => {
    const server = await ready(() => Promise.resolve({ ok: true }));
    const listed = await server.handleMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    expect(
      (listed?.['result'] as { tools: { name: string }[] }).tools.map((tool) => tool.name),
    ).toEqual(['canvas_list', 'canvas_read', 'canvas_edit']);
  });

  it('改画布把动作原样转给插件，参数不对当场回绝', async () => {
    const calls: [string, Record<string, unknown>][] = [];
    const server = await ready((op, args) => {
      calls.push([op, args]);
      return Promise.resolve({ ok: true, results: [{ 第几步: 1, 结果: '改了 a 的文字' }] });
    });
    const done = await server.handleMessage({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'canvas_edit',
        arguments: { name: ' 草图 ', actions: [{ op: 'set_text', id: 'a', text: 'x' }] },
      },
    });
    expect(calls).toEqual([
      [
        'canvas.agentEdit',
        { name: '草图', create: false, actions: [{ op: 'set_text', id: 'a', text: 'x' }] },
      ],
    ]);
    expect((done?.['result'] as { isError: boolean }).isError).toBe(false);
    const bad = await server.handleMessage({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'canvas_edit', arguments: { name: '草图', actions: [{ op: 'fly' }] } },
    });
    expect((bad?.['result'] as { isError: boolean }).isError).toBe(true);
    expect(calls).toHaveLength(1);
  });

  it('连不上风时回一句中文，不抛', async () => {
    const server = await ready(() => Promise.reject(new Error('风没开着或连不上')));
    const result = await server.handleMessage({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'canvas_list', arguments: {} },
    });
    const text = (result?.['result'] as { content: { text: string }[] }).content[0]?.text ?? '';
    expect(text).toContain('连不上风的画布');
  });

  it('经基座送命令：带口令连上，按请求号认回执', async () => {
    const sockets: FakeSocket[] = [];
    class FakeSocket extends EventTarget {
      sent: Record<string, unknown>[] = [];
      constructor(
        readonly url: string,
        readonly init: { headers: Record<string, string> },
      ) {
        super();
        sockets.push(this);
        queueMicrotask(() => this.dispatchEvent(new Event('open')));
      }
      send(text: string) {
        const message = JSON.parse(text) as { payload: { requestId: string } };
        this.sent.push(message);
        queueMicrotask(() => {
          const reply = new Event('message') as Event & { data: string };
          reply.data = JSON.stringify({
            type: 'canvas/state',
            state: { requestId: message.payload.requestId, ok: true, canvases: ['甲'] },
          });
          this.dispatchEvent(reply);
        });
      }
    }
    const send = mcpServer.createBaseSender({ port: '9', token: 'tk', WebSocketImpl: FakeSocket });
    expect(await send('canvas.agentRead', {})).toMatchObject({ ok: true, canvases: ['甲'] });
    await send('canvas.agentRead', { name: '甲' });
    expect(sockets).toHaveLength(1);
    expect(sockets[0]?.url).toBe('ws://127.0.0.1:9/events');
    expect(sockets[0]?.init.headers['x-assistant-token']).toBe('tk');
    expect(sockets[0]?.sent[0]).toMatchObject({
      type: 'plugin:event',
      pluginId: 'canvas',
      event: 'canvas/command',
    });
  });

  it('没拿到基座地址时回绝，不乱连', async () => {
    const send = mcpServer.createBaseSender({ port: '', token: '' });
    await expect(send('canvas.agentRead', {})).rejects.toThrow('没拿到风的地址');
  });
});

describe('派活起会话时挂「画布」', () => {
  function planStart(role: string, services: Map<string, unknown>) {
    return planStartModule.createPlanStart({
      state: { mcpServerName: 'feng-task' },
      resources: { pluginDir: 'D:/fake/plugins/dispatch' },
      ctx: { reflect: { get: (name: string) => services.get(name) } },
      CANVAS_SERVICE: 'canvas:service',
      taskMcpRoleOf: () => role,
      durationFromResources: (_key: string, fallback: number) => fallback,
    });
  }
  const payload = { basePort: '12345', baseToken: 'test-token', memberId: 'feng', sessionId: 's1' };

  it('直接对话的成员挂上，补基座地址和口令；辅助蜂群不挂', () => {
    const boot = bootPlugin();
    const canvas = planStart('member', boot.services)
      .mcpServersFor(payload)
      .find((server) => server.name === 'canvas');
    expect(canvas?.env).toMatchObject({
      ELECTRON_RUN_AS_NODE: '1',
      FENG_BASE_PORT: '12345',
      FENG_BASE_TOKEN: 'test-token',
    });
    expect(
      planStart('executor', boot.services)
        .mcpServersFor(payload)
        .some((server) => server.name === 'canvas'),
    ).toBe(false);
    boot.stop();
    expect(
      planStart('member', boot.services)
        .mcpServersFor(payload)
        .some((server) => server.name === 'canvas'),
    ).toBe(false);
  });
});
