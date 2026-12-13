/**
 * 后台服务（脱离窗口单独跑的基座）的验收场景：
 * 基座自己写地址文件、自己开任务中心管道、管道带令牌、单实例锁、正常关停收尾，
 * 以及没有后台时 MCP 那侧照地址自己拉起一个。
 *
 * 每个场景都用自己的临时数据文件夹和随机管道名（FENG_MCP_PIPE），不碰真数据文件夹。
 *
 * 场景 5 的「真换版本」只能手工验（测试里不装两套版本），手工验法：
 * 1. 用仓库源码起一个基座（tests/unit/base-standalone-boot.ts 的 spawnStandaloneBase，带 --standalone），
 *    记下 数据文件夹/运行/基座地址.json 里的 version、port、pid。
 * 2. 换个版本再起一次：设 FENG_APP_VERSION=别的版本（或改 package.json 的 version），同一个数据文件夹起第二个基座，
 *    单实例锁会拦下它并以 0 退出，地址文件里还是旧版本。
 * 3. 打开窗口（同一个数据文件夹）：apps/shell/src/daemon.ts 的 matchRunningBase 比对地址文件里的 version
 *    和 electron.app.getVersion()，对不上就判成 'stale'（旧后台），窗口发 SIGTERM 请它退出再起新版的。
 * 4. 验完把 FENG_APP_VERSION / package.json 改回去。
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  ensureBasePipeAddress,
  isTaskMcpCommand,
  taskMcpPipeName,
  type BaseRuntimeAddress,
} from '@feng/contracts';
import { matchRunningBase } from '../../apps/shell/src/daemon';
import { runtimeAddressPath } from '../../apps/base/src/data-dir';
import { instanceLockPath } from '../../apps/base/src/single-instance';
import {
  createBaseBootDir,
  spawnStandaloneBase,
  stopBase,
  type BaseProcess,
} from './base-standalone-boot';

// daemon.ts 会 import electron：单测里没有 Electron，给最小的一份，只让 matchRunningBase 读得到版本。
vi.mock('electron', () => ({
  app: { isPackaged: false, getVersion: () => '0.0.0-测试' },
  utilityProcess: { fork: vi.fn() },
}));

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const serverUrl = new URL('../../plugins/dispatch/mcp/server.mjs', import.meta.url).href;
const { connectPipeBridge } = (await import(serverUrl)) as unknown as {
  connectPipeBridge: (
    path: string,
    onclose?: null,
    token?: string,
  ) => Promise<{
    close: () => Promise<void>;
    sendCommand: (command: Record<string, unknown>) => Promise<unknown>;
    send: (command: Record<string, unknown>) => Promise<unknown>;
  }>;
};

/** 每次用一个带随机后缀的管道名：别和本机正开着的风抢同一个名字。 */
function testPipePath(): string {
  return taskMcpPipeName(`后台服务场景-${Date.now()}-${Math.random()}`);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const bootDirs: string[] = [];
const tempDirs: string[] = [];
const children: BaseProcess[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'feng-bg-scenario-'));
  tempDirs.push(dir);
  return dir;
}

/** 起一个单独跑的基座，登记到收尾清单里；返回它和它的数据文件夹。 */
function startBase(options: {
  readonly bootDir: string;
  readonly tmp: string;
  readonly dataDir: string;
  readonly pipePath: string;
}): BaseProcess {
  const base = spawnStandaloneBase({
    bootDir: options.bootDir,
    tmp: options.tmp,
    dataDir: options.dataDir,
    env: { FENG_MCP_PIPE: options.pipePath },
  });
  children.push(base);
  return base;
}

async function waitForAddress(
  file: string,
  base: BaseProcess,
  accept: (address: BaseRuntimeAddress) => boolean = () => true,
): Promise<BaseRuntimeAddress> {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (base.child.exitCode !== null) {
      throw new Error(`基座没起来就退了（退出码 ${String(base.child.exitCode)}）：${base.text()}`);
    }
    try {
      const address = JSON.parse(readFileSync(file, 'utf8')) as BaseRuntimeAddress;
      if (accept(address)) return address;
    } catch {
      // 还没写出来，接着等。
    }
    await sleep(100);
  }
  throw new Error(`限时内没读到基座地址文件 ${file}：${base.text()}`);
}

/** 端口还接不接连接：关停之后这里要变成 false。 */
async function portAccepts(port: number): Promise<boolean> {
  return await new Promise<boolean>((resolve) => {
    const socket = createConnection({ port, host: '127.0.0.1' });
    let settled = false;
    const finish = (value: boolean): void => {
      if (settled) return;
      settled = true;
      socket.removeAllListeners();
      socket.destroy();
      resolve(value);
    };
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
    setTimeout(() => finish(false), 1000);
  });
}

async function waitForPortClosed(port: number): Promise<boolean> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (!(await portAccepts(port))) return true;
    await sleep(100);
  }
  return false;
}

/** 窗口那边（调度者）发的任务中心命令：和 plugins/dispatch/mcp/core.mjs 拼的一个形状。 */
const SCHEDULER = { role: 'scheduler', memberId: 'main-brain' };

function centerCommand(
  action: string,
  input: Record<string, unknown>,
  requestId: string,
): Record<string, unknown> {
  return {
    pluginId: 'task-board',
    event: 'task-board/command',
    payload: { op: 'center', action, actor: SCHEDULER, input, requestId },
  };
}

interface BoardState {
  readonly center: {
    readonly tasks?: readonly { id: string; title: string; status: string }[];
    readonly lastResult?: {
      readonly requestId: string;
      readonly action: string;
      readonly ok: boolean;
      readonly error?: string;
      readonly task?: { id: string; status: string };
    };
  };
}

function boardState(result: unknown): BoardState {
  const states = (result as { states?: Record<string, { state?: BoardState }> }).states;
  const board = states?.['task-board/state'];
  if (board?.state === undefined) throw new Error('回包里没有任务中心状态');
  return board.state;
}

function lastResultOf(result: unknown): NonNullable<BoardState['center']['lastResult']> {
  const lastResult = boardState(result).center.lastResult;
  if (lastResult === undefined) throw new Error('回包里没有任务中心的回执');
  return lastResult;
}

describe.runIf(process.platform === 'win32')('后台服务的验收场景', () => {
  let bootDir = '';

  beforeAll(() => {
    bootDir = createBaseBootDir();
    bootDirs.push(bootDir);
  }, 120_000);

  afterEach(() => {
    for (const base of children.splice(0)) {
      if (base.child.exitCode === null && base.child.signalCode === null) {
        base.child.kill('SIGKILL');
      }
    }
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
  });

  afterAll(() => {
    for (const dir of bootDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
  });

  it('基座单独起后，带地址文件里的令牌发 list、publish、accept 都成功；令牌不对被拒', async () => {
    const pipePath = testPipePath();
    const tmp = makeTempDir();
    const dataDir = join(tmp, '数据');
    const base = startBase({ bootDir, tmp, dataDir, pipePath });
    const address = await waitForAddress(runtimeAddressPath(dataDir), base);
    expect(address.pid).toBe(base.child.pid);
    expect(address.token).not.toBe('');

    // 令牌不对：当场被拒，命令一条都不执行，后面的请求也发不出去。
    const wrong = await connectPipeBridge(pipePath, null, '不是这把令牌');
    try {
      await expect(wrong.sendCommand(centerCommand('state', {}, 'r-错令牌'))).rejects.toThrow(
        '令牌不对',
      );
      await expect(wrong.sendCommand(centerCommand('state', {}, 'r-错令牌-再来'))).rejects.toThrow(
        /管道断了|closed|关闭/,
      );
    } finally {
      try {
        await wrong.close();
      } catch {
        // 服务端已经断开。
      }
    }

    const bridge = await connectPipeBridge(pipePath, null, address.token);
    try {
      // list：拿一份任务清单快照。
      const listed = await bridge.sendCommand(centerCommand('state', {}, 'r-清单'));
      expect(Array.isArray(boardState(listed).center.tasks)).toBe(true);

      // publish：发一件任务，回执里带着新任务的编号。
      // 发的是只用来记事的上级任务（container）：普通任务会被派活程序当场领走（状态变「进行中」），
      // 这件不领不做，留在「待接手」，下面 accept 才走得到「主脑自己做完直接打勾」那条。
      const published = await bridge.sendCommand(
        centerCommand(
          'publish',
          {
            container: true,
            title: '后台服务验收：管道发任务',
            goal: '验任务中心命令能经基座自己的管道走通',
            steps: ['发一件任务', '验收通过'],
            verify: 'npx vitest run tests/unit/background-service-scenarios.test.ts',
          },
          'r-发布',
        ),
      );
      const publishResult = lastResultOf(published);
      expect(publishResult.requestId).toBe('r-发布');
      expect(publishResult.ok).toBe(true);
      const taskId = publishResult.task?.id ?? '';
      expect(taskId).not.toBe('');
      expect(publishResult.task?.status).toBe('open');

      // 发完再 list 一次：新任务在清单里。
      const listedAgain = await bridge.sendCommand(centerCommand('state', {}, 'r-清单-二'));
      const tasks = boardState(listedAgain).center.tasks ?? [];
      expect(tasks.some((task) => task.id === taskId)).toBe(true);

      // accept：主脑自己做完的，note 写明在哪做的就能直接打勾。
      const accepted = await bridge.sendCommand(
        centerCommand(
          'accept',
          { taskId, note: '在 tests/unit/background-service-scenarios.test.ts 里验的' },
          'r-验收',
        ),
      );
      const acceptResult = lastResultOf(accepted);
      expect(acceptResult.requestId).toBe('r-验收');
      expect(acceptResult.ok).toBe(true);
      expect(acceptResult.task?.status).toBe('accepted');
    } finally {
      await bridge.close();
    }

    expect(await stopBase(base)).toBe(0);
  }, 120_000);

  it('没有基座时 ensureBasePipeAddress 自己拉起一个：15 秒内地址文件出现、管道连得上，测完停掉', async () => {
    const pipePath = testPipePath();
    const tmp = makeTempDir();
    const dataDir = join(tmp, '数据');
    const env: Record<string, string> = { ...process.env } as Record<string, string>;
    env['FENG_MCP_PIPE'] = pipePath;
    // 这条验的就是「自己拉起」：别让外面设的不拉起开关把测试搞成假过。
    delete env['FENG_NO_AUTOSTART'];
    let spawned: BaseProcess | null = null;
    /** 拉起的那一个：ensureBasePipeAddress 只把 ChildProcess 交回来，收尾要用带日志的这层。 */
    const launched = (): BaseProcess => {
      if (spawned === null) throw new Error('ensureBasePipeAddress 没拉起基座');
      return spawned;
    };

    const startedAt = Date.now();
    const access = await ensureBasePipeAddress({
      dataRoot: dataDir,
      repoRoot,
      env,
      timeoutMs: 15_000,
      launch: ({ dataRoot: root }) => {
        spawned = startBase({ bootDir, tmp, dataDir: root, pipePath });
        return launched().child;
      },
    });

    expect(access).not.toBeNull();
    if (access === null) return;
    expect(access.started).toBe(true);
    // 15 秒内地址文件就位：ensureBasePipeAddress 的等待上限就是 15 秒，这里再量一次实际用时。
    expect(Date.now() - startedAt).toBeLessThan(15_000);
    expect(existsSync(runtimeAddressPath(dataDir))).toBe(true);
    expect(access.address.pid).toBe(launched().child.pid);

    const bridge = await connectPipeBridge(pipePath, null, access.address.token);
    try {
      const listed = await bridge.sendCommand(centerCommand('state', {}, 'r-自己拉起'));
      expect(Array.isArray(boardState(listed).center.tasks)).toBe(true);
    } finally {
      await bridge.close();
    }

    // 测完停掉：不留后台进程在临时数据文件夹上跑。
    expect(await stopBase(launched())).toBe(0);
  }, 120_000);

  it('正常关停后地址文件和锁文件都删掉、端口关闭', async () => {
    const pipePath = testPipePath();
    const tmp = makeTempDir();
    const dataDir = join(tmp, '数据');
    const base = startBase({ bootDir, tmp, dataDir, pipePath });
    const address = await waitForAddress(runtimeAddressPath(dataDir), base);

    const addressFile = runtimeAddressPath(dataDir);
    const lockFile = instanceLockPath(dataDir);
    expect(existsSync(addressFile)).toBe(true);
    expect(existsSync(lockFile)).toBe(true);
    expect(await portAccepts(address.port)).toBe(true);

    // SIGTERM 是基座唯一的外部软关停通路：走完关停流程以 0 退出。
    expect(await stopBase(base)).toBe(0);

    expect(existsSync(addressFile)).toBe(false);
    expect(existsSync(lockFile)).toBe(false);
    expect(await waitForPortClosed(address.port)).toBe(true);
  }, 120_000);

  it('同一数据文件夹同时起两个基座：只留一个，第二个以 0 退出', async () => {
    const pipePath = testPipePath();
    const tmp = makeTempDir();
    const dataDir = join(tmp, '数据');
    // 同时起：单实例锁只有一个能拿到，另一个不开库、直接以 0 退出。
    const first = startBase({ bootDir, tmp, dataDir, pipePath });
    const second = startBase({ bootDir, tmp, dataDir, pipePath });

    const outcome = await Promise.race([
      first.exited.then((code) => ({ loser: first, winner: second, code })),
      second.exited.then((code) => ({ loser: second, winner: first, code })),
    ]);
    expect(outcome.code).toBe(0);
    expect(outcome.loser.text()).toContain('已有基座在跑');

    const address = await waitForAddress(runtimeAddressPath(dataDir), outcome.winner);
    // 只留一个：留下的那个就是地址文件里的那个，退出的是另一个。
    expect(address.pid).toBe(outcome.winner.child.pid);
    expect(outcome.loser.child.exitCode).toBe(0);
    expect(outcome.winner.child.exitCode).toBeNull();

    const bridge = await connectPipeBridge(pipePath, null, address.token);
    try {
      const listed = await bridge.sendCommand(centerCommand('state', {}, 'r-单实例'));
      expect(Array.isArray(boardState(listed).center.tasks)).toBe(true);
    } finally {
      await bridge.close();
    }

    expect(await stopBase(outcome.winner)).toBe(0);
  }, 120_000);

  it('版本对不上时窗口判定为旧后台（matchRunningBase 返回 stale）', async () => {
    const pipePath = testPipePath();
    const tmp = makeTempDir();
    const dataDir = join(tmp, '数据');
    const base = startBase({ bootDir, tmp, dataDir, pipePath });
    const address = await waitForAddress(runtimeAddressPath(dataDir), base);
    expect(address.version).not.toBe('');

    // 版本一致、pid 活着：能直接连。
    expect(matchRunningBase(dataDir, { version: address.version }).kind).toBe('usable');

    // 窗口换了版本（和后台对不上）：判成旧后台，交给调用方请它退出。
    const stale = matchRunningBase(dataDir, { version: `${address.version}-窗口新版本` });
    expect(stale.kind).toBe('stale');
    if (stale.kind === 'stale') {
      expect(stale.address.pid).toBe(address.pid);
      expect(stale.address.port).toBe(address.port);
    }

    expect(await stopBase(base)).toBe(0);
  }, 120_000);

  it('窗口关着、只有后台时 Marvis 成员插件也装好、派活命令管道也认（不真连 Marvis）', async () => {
    const pipePath = testPipePath();
    const tmp = makeTempDir();
    const dataDir = join(tmp, '数据');
    const base = startBase({ bootDir, tmp, dataDir, pipePath });
    const address = await waitForAddress(runtimeAddressPath(dataDir), base);

    const bridge = await connectPipeBridge(pipePath, null, address.token);
    try {
      // 和派满风 marvisTick 开头那条一样：经管道发任务中心的只读快照命令，看回包里的插件清单。
      const probeCommand = {
        pluginId: 'task-board',
        event: 'task-board/command',
        payload: { op: 'state' },
      };
      interface ProbeReply {
        readonly plugins?: readonly { pluginId?: string }[];
        readonly states?: Record<string, { state?: unknown }>;
      }
      const probe = async (): Promise<ProbeReply> =>
        (await bridge.sendCommand(probeCommand)) as ProbeReply;
      const pluginIds = (reply: ProbeReply): string[] =>
        (reply.plugins ?? []).map((plugin) => plugin.pluginId ?? '');

      // member-marvis 是 deferred（基座握完手才装）：派满风照「每 3 秒重查、最多 60 秒」等它装好，
      // 这里最多等 20 秒；只看回包里的插件清单，不真连 Marvis、也不真派活。
      let reply = await probe();
      const deadline = Date.now() + 20_000;
      while (!pluginIds(reply).includes('member-marvis') && Date.now() < deadline) {
        await sleep(300);
        reply = await probe();
      }

      const ids = pluginIds(reply);
      // 成员里有 marvis：member-marvis 插件装好了（窗口关着、只有后台也装得上）。
      expect(ids).toContain('member-marvis');
      // 派活插件可用：派活后端在清单里，任务中心那条快照命令也答得上（管道通到插件）。
      expect(ids).toContain('dispatch');
      expect(reply.states?.['task-board/state']?.state).toBeDefined();
      // 管道认 Marvis 的派活命令（和 dispatch_task 转出来的那条同一个形状）：只判认不认，不真发。
      expect(
        isTaskMcpCommand({
          type: 'plugin:event',
          pluginId: 'dispatch',
          event: 'dispatch/command',
          payload: { op: 'dispatch', title: '只在测试里判命令形状', text: '', memberId: 'marvis' },
        }),
      ).toBe(true);
    } finally {
      await bridge.close();
    }

    expect(await stopBase(base)).toBe(0);
  }, 120_000);
});
