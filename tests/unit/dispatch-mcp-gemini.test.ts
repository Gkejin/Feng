// 覆盖：派活插件（给群聊成员和主会话挂 Gemini 连接器 MCP）
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { createCenterService } from '../../plugins/task-board/center-service.mjs';

/**
 * 派活起成员会话前先过内存闸门：按 os.freemem() 留 1.5GB 给系统、每个会话按 0.6GB 算还剩几个空位，
 * 算出来是 0 就一件都不派（跳过原因是 slot_full），用例里的活永远等不到 acp/command 的 start。
 * 这台机器上并行跑着别的活时可用内存常掉到 2.1GB 以下，用例就随机挂在「executor 不挂 gemini」这一例
 * （2026-12-06 查到：同一份用例三次里挂一次，挂的那次可用内存 1.78GB）。
 * 这里把可用内存固定成够起好几件的量，用例只看派活自己的行为，不看当时机器剩多少内存。
 */
// 插件经 process.getBuiltinModule 取 node:os，Windows 上还另起 PowerShell 读 GlobalMemoryStatusEx，
// mock node:os 拦不住（以前这么写，固定 8GB 从没生效过，忙机上照样随机挂、单跑也会卡在 PowerShell 上超时）：
// 直接把读可用内存的那个模块换掉（2026-12-15）。
vi.mock('../../plugins/dispatch/available-memory.mjs', () => ({
  availableMemoryBytes: () => 8 * 1024 ** 3,
  clearAvailableMemoryCache: () => undefined,
}));

/**
 * 环境变量隔离：别的用例（member-launch-entry）会改 FENG_PLUGINS_ROOT，它决定成员入口往哪找。
 * 本文件按「没设」的源码相对路径跑：进来先清掉，跑完还原，不吃别的用例留下的值、也不留给后面的用例。
 */
const savedPluginsRoot = process.env['FENG_PLUGINS_ROOT'];
delete process.env['FENG_PLUGINS_ROOT'];

const dispatchUrl = new URL('../../plugins/dispatch/server/index.mjs', import.meta.url).href;
const { default: applyDispatch } = (await import(dispatchUrl)) as {
  default: (ctx: unknown, resources: unknown) => Promise<unknown>;
};

const ACP_EVENT = 'acp/command';
const BOARD_STATE_EVENT = 'task-board/state';

type Listener = (payload: Record<string, unknown>) => void | Promise<void>;

interface Server {
  readonly name: string;
  readonly command: string;
  readonly args: string[];
  readonly env: Record<string, string>;
}

interface Service {
  schedulerMcpServers: (payload: Record<string, unknown>) => Server[];
}

interface HarnessEvent {
  readonly event: string;
  readonly payload: Record<string, unknown>;
}

/** 连接器入口：拿一份真存在的文件当 args[0]，和 t800 给的启动配置同一个形状。 */
const dirs: string[] = [];
const tempDir = mkdtempSync(join(tmpdir(), 'feng-dispatch-gemini-'));
dirs.push(tempDir);
const entryFile = join(tempDir, 'connector-index.mjs');
writeFileSync(entryFile, '// 连接器入口\n', 'utf8');

const CONNECTOR_LAUNCH = {
  command: process.execPath,
  args: [entryFile],
  env: { ELECTRON_RUN_AS_NODE: '1', FENG_DATA_DIR: join(tempDir, '数据') },
};

afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  if (savedPluginsRoot === undefined) delete process.env['FENG_PLUGINS_ROOT'];
  else process.env['FENG_PLUGINS_ROOT'] = savedPluginsRoot;
});

/** 让排着的异步活跑几轮：插件起来先异步查连接器入口在不在，查完才能把 gemini 挂上去。 */
async function settle(): Promise<void> {
  for (let turn = 0; turn < 5; turn += 1) {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
}

async function harness(options: { connectorLaunch?: Record<string, unknown> } = {}) {
  const listeners = new Map<string, Listener[]>();
  const events: HarnessEvent[] = [];
  const files = new Map<string, string>();
  const provided: unknown[] = [];
  const center = createCenterService({ now: () => 1_000 });
  const ctx: Record<string, unknown> = {
    emit(event: string, payload: Record<string, unknown>): void {
      events.push({ event, payload });
      for (const handler of [...(listeners.get(event) ?? [])]) void handler(payload);
    },
    on(event: string, handler: Listener) {
      const current = [...(listeners.get(event) ?? []), handler];
      listeners.set(event, current);
      return () => {
        listeners.set(
          event,
          current.filter((item) => item !== handler),
        );
      };
    },
    effect(run: () => (() => void) | void) {
      run();
      return () => undefined;
    },
    fs() {
      return {
        // 插件服务端经 ctx.fs 异步查文件在不在：这里照真能力的样子答。
        exists: (path: string) => Promise.resolve(existsSync(path)),
        readText: (path: string) => Promise.resolve(files.get(path) ?? ''),
        writeTextAtomic: (path: string, text: string) => {
          files.set(path, text);
          return Promise.resolve();
        },
      };
    },
    'settings:service': { all: () => ({ values: {} as Record<string, unknown> }) },
    'task-board:center': center,
    // 任务中心挑成员照旧走规则服务：这里只关心会话起来时挂了哪些 MCP。
    'dispatch-rules:service': {
      get: () => ({ members: [{ memberId: 'marvis' }] }),
      plan: () => ({ memberId: 'marvis', fallbacks: [] }),
    },
  };
  if (options.connectorLaunch !== undefined) {
    ctx['gemini-bridge:service'] = { connectorLaunch: options.connectorLaunch };
  }
  await applyDispatch(ctx, {
    dataDir: join(tempDir, '派活'),
    pluginDir: '/plugins/dispatch',
    timer: { setInterval: () => ({ dispose: () => undefined }) },
    provide(name: string, service: unknown) {
      expect(name).toBe('service');
      provided.push(service);
      return () => undefined;
    },
  });
  // 起来先异步查一次连接器入口：等它落地再让用例取服务。
  await settle();
  return {
    center,
    events,
    service: provided[0] as Service,
    /** 起过的成员会话（acp/command 的 start）。 */
    starts(): { memberId: string; servers: Server[] }[] {
      return events
        .filter((item) => item.event === ACP_EVENT && item.payload['op'] === 'start')
        .map((item) => ({
          memberId: String(item.payload['memberId']),
          servers: (item.payload['mcpServers'] ?? []) as Server[],
        }));
    },
    async emit(event: string, payload: Record<string, unknown>) {
      for (const handler of [...(listeners.get(event) ?? [])]) await handler(payload);
      await settle();
    },
  };
}

/** 任务中心那一拍是异步的：等到会话起来（或超时）再断言。 */
async function waitForStart(h: Awaited<ReturnType<typeof harness>>): Promise<void> {
  // 忙机上派活一拍要等几个异步活跑完，留足 10 秒；真起不来照样在 3 秒内就报出来。
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline && h.starts().length === 0) {
    await new Promise<void>((resolve) => setTimeout(resolve, 20));
  }
}

describe('派活给成员和主会话挂 Gemini 连接器 MCP', () => {
  it('取得到连接器启动配置：不是 executor 的会话多挂一项 gemini，启动配置照搬', async () => {
    const h = await harness({ connectorLaunch: CONNECTOR_LAUNCH });
    const servers = h.service.schedulerMcpServers({
      memberId: 'claude',
      sessionId: 'g1:claude',
      basePort: '2222',
      baseToken: 'sched-token',
    });
    expect(servers).toHaveLength(2);
    expect(servers[1]).toEqual({
      name: 'gemini',
      command: CONNECTOR_LAUNCH.command,
      args: CONNECTOR_LAUNCH.args,
      env: CONNECTOR_LAUNCH.env,
    });
  });

  it('任务中心派出去的辅助会话（executor）不挂 gemini', async () => {
    const h = await harness({ connectorLaunch: CONNECTOR_LAUNCH });
    h.center.publish(
      { role: 'scheduler' },
      {
        dispatchNow: true,
        id: 'ex-gemini',
        title: '读一下现状',
        goal: '说清现状',
        readOnly: true,
        repoPath: '',
        writeScope: [],
        steps: ['看现状'],
        verify: '人看一眼',
        pinnedMember: 'marvis',
      },
    );
    await h.emit(BOARD_STATE_EVENT, {
      pluginId: 'task-board',
      state: { center: h.center.view(), tasks: [] },
    });
    await waitForStart(h);

    const starts = h.starts();
    expect(starts).toHaveLength(1);
    expect(starts[0]?.memberId).toBe('marvis');
    expect(starts[0]?.servers.map((server) => server.name)).not.toContain('gemini');
    expect(starts[0]?.servers).toHaveLength(1);
  });

  it('取不到连接器服务：不挂 gemini，也不报错', async () => {
    const h = await harness();
    const servers = h.service.schedulerMcpServers({
      memberId: 'claude',
      sessionId: 'g2:claude',
      basePort: '3333',
      baseToken: 't',
    });
    expect(servers).toHaveLength(1);
    expect(servers.map((server) => server.name)).not.toContain('gemini');
  });

  it('连接器入口文件不在了：同样不挂', async () => {
    const h = await harness({
      connectorLaunch: { ...CONNECTOR_LAUNCH, args: [join(tempDir, '没有这个文件.mjs')] },
    });
    const servers = h.service.schedulerMcpServers({
      memberId: 'claude',
      sessionId: 'g3:claude',
      basePort: '4444',
      baseToken: 't',
    });
    expect(servers).toHaveLength(1);
  });
});
