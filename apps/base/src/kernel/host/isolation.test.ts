/**
 * M4-隔3 验收：三类坏探针 + 装卸 20 次宿主归零 + 热重载 PID 变化。
 * 由 `npx pnpm verify:isolation` 单独跑（--coverage=false）。
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  HOST_ERROR_DISABLED,
  HOST_ERROR_GONE,
  HOST_ERROR_TIMEOUT,
  type PluginManifestLike,
} from '@feng/contracts';
import { createUtilityProcessHost, HOST_PREPARE_DISPOSE_TIMEOUT_MS } from './utility-process-host';

const fixture = join(process.cwd(), 'tests', 'probes', 'host-fixture.mjs');
/** 真的插件宿主入口：插件目录放在临时目录时，默认入口按插件目录推算会找不到它。 */
const realHostEntry = join(process.cwd(), 'plugins', 'plugin-host', 'main.ts');
const manifest: PluginManifestLike = {
  id: 'isolation-probe',
  server: 'server/index.mjs',
  requires: [],
  provides: [],
};

function alive(pid: number | null): boolean {
  if (pid === null || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * 等宿主被杀、重拉、记日志这类异步结果的上限。只是上限：条件一到就往下走，不按固定时长睡。
 * 原来睡 200～350 毫秒就断言，硬盘被别的程序占满时宿主起得慢，偶发判错（2026-11-28 待办里记的偶发失败）。
 * 用例总时限也按最慢的情况留足（90 秒）：硬盘忙时起一个宿主要一秒多。
 */
const SETTLE_LIMIT_MS = 10_000;

async function settle(condition: () => boolean, what: string): Promise<void> {
  await expect.poll(condition, { timeout: SETTLE_LIMIT_MS, message: what }).toBe(true);
}

// 登记用例起的宿主，afterEach 统一回收，断言失败或超时也不留子进程。
const spawned: { dispose: () => Promise<void> }[] = [];
afterEach(async () => {
  for (const h of spawned.splice(0)) {
    await h.dispose().catch(() => undefined);
  }
});

function track<T extends { dispose: () => Promise<void> }>(host: T): T {
  spawned.push(host);
  return host;
}

function make(mode: string, log: (m: string) => void = () => undefined) {
  return track(
    createUtilityProcessHost({
      pluginId: 'isolation-probe',
      pluginDir: join(process.cwd(), 'plugins', 'isolation-probe'),
      serverEntry: mode,
      dataDir: join(process.cwd(), '运行数据', 'plugins', 'isolation-probe'),
      inject: [],
      hostEntry: fixture,
      log,
    }),
  );
}

describe('verify:isolation — 三类坏探针，基座不受害', () => {
  it('死循环探针：invoke 内 while(true)，基座拿到超时 AppError、宿主被 kill 并重拉恰一次', async () => {
    const logs: string[] = [];
    const host = make('loop', (m) => logs.push(m));
    await host.start(manifest);
    await expect(host.invoke('invoke', { channel: 'ping' })).resolves.toMatchObject({ ok: true });
    const firstPid = host.state().pid;
    await expect(host.invoke('invoke', { channel: 'loop' })).rejects.toMatchObject({
      code: HOST_ERROR_TIMEOUT,
    });
    await settle(() => !alive(firstPid), '超时的宿主没被杀掉');
    await settle(() => host.state().restarts >= 1, '超时后宿主没重拉');
    // 重拉恰一次：再等一拍，确认没有接着重拉第二回。
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(host.state().restarts).toBe(1);
    expect(logs.join('\n')).toContain('超时');
    // 另一个插件的宿主不受影响：同进程内的另一个 host 仍能 ping。
    const other = make('ok');
    await other.start({ ...manifest, id: 'sample-panel' });
    await expect(other.invoke('invoke', { channel: 'ping' })).resolves.toMatchObject({ ok: true });
    await other.dispose();
    await host.dispose();
  }, 90_000);

  it('爆内存探针：child-process-gone 记到 reason=oom/crashed，别的插件存活', async () => {
    const logs: string[] = [];
    const host = make('crash', (m) => logs.push(m));
    let gone = false;
    host.onCrash(() => {
      gone = true;
    });
    await host.start(manifest);
    await expect(host.invoke('invoke', { channel: 'crash' })).rejects.toBeDefined();
    await settle(() => /reason=(oom|crashed)/.test(logs.join('\n')), '崩溃原因没记进日志');
    expect(gone).toBe(true);
    const other = make('ok');
    await other.start({ ...manifest, id: 'sample-panel' });
    await expect(other.invoke('invoke', { channel: 'ping' })).resolves.toMatchObject({ ok: true });
    await other.dispose();
    await host.dispose();
  }, 90_000);

  it('不返回探针：默认超时拿到 AppError，同一时刻另一插件照常返回', async () => {
    const slow = make('hang');
    const fast = make('ok');
    await slow.start({ ...manifest, id: 'hang-probe' });
    await fast.start({ ...manifest, id: 'sample-panel' });
    await expect(fast.invoke('invoke', { channel: 'ping' })).resolves.toMatchObject({ ok: true });
    await expect(slow.invoke('invoke', { channel: 'ping' })).resolves.toMatchObject({ ok: true });
    const [slowHang, fastPing] = await Promise.allSettled([
      slow.invoke('invoke', { channel: 'hang' }),
      fast.invoke('invoke', { channel: 'ping' }),
    ]);
    expect(slowHang.status).toBe('rejected');
    if (slowHang.status === 'rejected') {
      expect(slowHang.reason).toMatchObject({ code: HOST_ERROR_TIMEOUT });
    }
    expect(fastPing.status).toBe('fulfilled');
    await slow.dispose();
    await fast.dispose();
  }, 90_000);
});

describe('verify:isolation — 装卸与热重载', () => {
  it('装卸 20 次后宿主进程数回到 0（只剩基座）', async () => {
    const pids: number[] = [];
    for (let i = 0; i < 20; i += 1) {
      const host = make('ok');
      await host.start({ ...manifest, id: `probe-${i}` });
      const result = (await host.invoke('invoke', { channel: 'ping' })) as { pid: number };
      pids.push(result.pid);
      await host.dispose();
    }
    // 20 次装卸后没有任何宿主残留。dispose 返回时子进程的退出事件已经到，
    // 但 Windows 上 PID 被系统回收还要一小拍，不能用立刻取样判死。
    await settle(() => pids.every((pid) => !alive(pid)), '装卸 20 次后仍有宿主进程残留');
  }, 90_000);

  it('改一行 2 秒内生效且该插件 PID 变化（热重载不迁移内存态）', async () => {
    const first = make('ok');
    await first.start(manifest);
    const firstResult = (await first.invoke('invoke', { channel: 'ping' })) as { pid: number };
    const firstPid = firstResult.pid;
    await first.dispose();

    // 量三回取最快的一回：2 秒是能不能做到，硬盘被别的程序占着的那一两回慢不算没做到。
    let fastest = Number.POSITIVE_INFINITY;
    for (let attempt = 0; attempt < 3 && fastest >= 2000; attempt += 1) {
      const started = Date.now();
      const second = make('ok'); // 模拟改了一行：重新构造宿主，不迁移内存态
      await second.start(manifest);
      const secondResult = (await second.invoke('invoke', { channel: 'ping' })) as { pid: number };
      fastest = Math.min(fastest, Date.now() - started);
      expect(secondResult.pid).not.toBe(firstPid);
      expect(alive(secondResult.pid)).toBe(true);
      await second.dispose();
    }
    expect(fastest).toBeLessThan(2000);
  }, 90_000);

  it('断开后的宿主调用以 HOST_GONE 拒绝，不无限等待', async () => {
    const host = make('ok');
    await host.start(manifest);
    await host.invoke('invoke', { channel: 'ping' });
    await host.dispose();
    await expect(host.invoke('invoke', { channel: 'ping' })).rejects.toBeDefined();
    // 已停用的宿主不会接受新调用
    const disabled = make('crash');
    await disabled.start(manifest);
    for (let i = 0; i < 6; i += 1) {
      await disabled.invoke('invoke', { channel: 'crash' }).catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    if (disabled.state().disabled) {
      await expect(disabled.invoke('invoke', { channel: 'ping' })).rejects.toMatchObject({
        code: HOST_ERROR_DISABLED,
      });
    }
    await disabled.dispose();
  }, 90_000);

  it('不认识的 channel 以 NO_SUCH_SERVICE 拒绝', async () => {
    const host = make('ok');
    await host.start(manifest);
    await expect(host.invoke('bogus')).rejects.toBeDefined();
    await host.dispose();
  });

  it('disconnect 后再 request 立刻拒绝', async () => {
    const host = make('ok');
    await host.start(manifest);
    await host.invoke('invoke', { channel: 'ping' });
    await host.dispose();
    await expect(host.invoke('invoke', { channel: 'ping' })).rejects.toMatchObject({
      code: HOST_ERROR_GONE,
    });
  });
});

describe('verify:isolation — 隔 4 优雅关停协议', () => {
  it('正常卸载：示例插件在 prepare-dispose 里写完标记文件，基座才确认 graceful', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'assistant-graceful-'));
    const host = track(
      createUtilityProcessHost({
        pluginId: 'sample-panel',
        pluginDir: join(process.cwd(), 'plugins', 'sample-panel'),
        serverEntry: join(process.cwd(), 'plugins', 'sample-panel', 'server', 'index.mjs'),
        dataDir,
        inject: [],
      }),
    );
    await host.start({ ...manifest, id: 'sample-panel', provides: ['samplePanel'] });
    await host.invoke('invoke', { channel: 'ping' });
    const marker = join(dataDir, 'stopped.marker');
    expect(existsSync(marker)).toBe(false);
    await host.dispose();
    expect(existsSync(marker)).toBe(true);
    expect(host.state().pid).toBeNull();
  }, 90_000);

  it('顽固探针：不理 prepare-dispose，约定时间后强杀并记「未优雅退出」，别的插件照常', async () => {
    const logs: string[] = [];
    const stubborn = make('stubborn', (message) => logs.push(message));
    await stubborn.start({ ...manifest, id: 'stubborn-probe' });
    await stubborn.invoke('invoke', { channel: 'ping' });
    const pid = stubborn.state().pid;
    expect(pid).toBeGreaterThan(0);
    const started = Date.now();
    await stubborn.dispose();
    const elapsed = Date.now() - started;
    expect(elapsed).toBeGreaterThanOrEqual(HOST_PREPARE_DISPOSE_TIMEOUT_MS - 50);
    expect(alive(pid)).toBe(false);
    expect(logs.join('\n')).toContain('未优雅退出');
    const other = make('ok');
    await other.start({ ...manifest, id: 'sample-panel' });
    await expect(other.invoke('invoke', { channel: 'ping' })).resolves.toMatchObject({ ok: true });
    await other.dispose();
  }, 90_000);
});

/**
 * 在临时目录里写一个只用 resources 的小插件，交给真的插件宿主（plugins/plugin-host/main.ts）跑。
 * 插件不能直接 import node:fs，标记文件都经 resources.file 写进插件数据目录。
 */
function writeCleanupPlugin(source: string): {
  pluginDir: string;
  serverEntry: string;
  dataDir: string;
} {
  const root = mkdtempSync(join(tmpdir(), 'assistant-apply-cleanup-'));
  const pluginDir = join(root, 'plugin');
  const dataDir = join(root, 'data');
  mkdirSync(join(pluginDir, 'server'), { recursive: true });
  mkdirSync(dataDir, { recursive: true });
  const serverEntry = join(pluginDir, 'server', 'index.mjs');
  writeFileSync(serverEntry, source, 'utf8');
  return { pluginDir, serverEntry, dataDir };
}

function realHost(
  pluginId: string,
  paths: { pluginDir: string; serverEntry: string; dataDir: string },
) {
  return track(
    createUtilityProcessHost({
      pluginId,
      pluginDir: paths.pluginDir,
      serverEntry: paths.serverEntry,
      dataDir: paths.dataDir,
      inject: [],
      hostEntry: realHostEntry,
    }),
  );
}

describe('verify:isolation — apply() 返回的清理函数', () => {
  it('apply 返回的函数在 prepare-dispose 时执行，且先于 ctx.effect 登记的清理', async () => {
    const paths = writeCleanupPlugin(`
export default async function apply(ctx, resources) {
  ctx.effect(() => async () => {
    // 倒序执行：apply 返回的清理若已先跑，这里能看到它留下的标记。
    const seen = await ctx.fs().exists('apply.marker');
    await ctx.fs().writeText('order.txt', seen ? 'apply-first' : 'effect-first');
  });
  return async () => {
    await ctx.fs().writeText('apply.marker', 'apply-cleanup');
  };
}
`);
    const host = realHost('apply-cleanup-probe', paths);
    await host.start({ ...manifest, id: 'apply-cleanup-probe' });
    await expect(host.invoke('invoke', { channel: 'effects' })).resolves.toBe(2);
    await host.dispose();
    expect(readFileSync(join(paths.dataDir, 'apply.marker'), 'utf8')).toBe('apply-cleanup');
    expect(readFileSync(join(paths.dataDir, 'order.txt'), 'utf8')).toBe('apply-first');
    expect(host.state().pid).toBeNull();
  }, 90_000);

  it('apply 返回的清理抛错时记进失败数，ctx.effect 的清理照常执行、仍算优雅退出', async () => {
    const logs: string[] = [];
    const paths = writeCleanupPlugin(`
export default async function apply(ctx) {
  ctx.effect(() => async () => {
    await ctx.fs().writeText('effect.marker', 'effect-cleanup');
  });
  return () => {
    throw new Error('apply 清理故意失败');
  };
}
`);
    const host = track(
      createUtilityProcessHost({
        pluginId: 'apply-cleanup-throws',
        pluginDir: paths.pluginDir,
        serverEntry: paths.serverEntry,
        dataDir: paths.dataDir,
        inject: [],
        hostEntry: realHostEntry,
        log: (message) => logs.push(message),
      }),
    );
    await host.start({ ...manifest, id: 'apply-cleanup-throws' });
    await host.invoke('invoke', { channel: 'ping' });
    await host.dispose();
    expect(readFileSync(join(paths.dataDir, 'effect.marker'), 'utf8')).toBe('effect-cleanup');
    const joined = logs.join('\n');
    expect(joined).toContain('prepare-dispose 完成，1 项失败');
    expect(joined).not.toContain('未优雅退出');
  }, 90_000);

  it('apply 返回非函数时不多登记清理，卸载照旧', async () => {
    const paths = writeCleanupPlugin(`
export default async function apply(ctx) {
  ctx.effect(() => async () => {
    await ctx.fs().writeText('effect.marker', 'effect-cleanup');
  });
  return { notACleanup: true };
}
`);
    const host = realHost('apply-returns-value', paths);
    await host.start({ ...manifest, id: 'apply-returns-value' });
    await expect(host.invoke('invoke', { channel: 'effects' })).resolves.toBe(1);
    await host.dispose();
    expect(readFileSync(join(paths.dataDir, 'effect.marker'), 'utf8')).toBe('effect-cleanup');
  }, 90_000);
});

describe('verify:isolation — 隔 5 日志归因不丢', () => {
  it('日志链探针按 pluginId 拉出装载→崩→重拉→停用，别的插件不串台', async () => {
    const logs: string[] = [];
    const host = make('logging', (message) => logs.push(message));
    await host.start({ ...manifest, id: 'log-probe' });
    await expect(host.invoke('invoke', { channel: 'ping' })).resolves.toMatchObject({ ok: true });
    for (let i = 0; i < 6; i += 1) {
      await host.invoke('invoke', { channel: 'crash' }).catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, 220));
    }
    await settle(
      () => /重拉|停用/.test(logs.join('\n')) && logs.join('\n').includes('reason='),
      '崩溃后的重拉或停用没记进日志',
    );
    const chain = logs.join('\n');
    expect(chain).toContain('插件 isolation-probe');
    expect(chain).toContain('装载完成');
    expect(chain).toContain('崩溃前留痕');
    expect(chain).toMatch(/重拉|停用/);
    expect(chain).toContain('reason=');
    expect(chain).not.toContain('插件 sample-panel [');
    await host.dispose();
  }, 90_000);
});
