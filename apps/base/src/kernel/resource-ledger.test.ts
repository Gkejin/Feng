import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { Context } from '@deepseek-ai/cordis';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppError } from '@feng/contracts';
import { createPluginResources, createResourceLedger } from './resource-ledger';
import { createSlotService } from './services';

const fakeCtx = { provide: () => () => undefined } as unknown as Context;

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe('createResourceLedger', () => {
  it('按登记顺序逆序释放，单个失败不中断其余，最后汇总抛出', async () => {
    const logs: string[] = [];
    const released: string[] = [];
    const ledger = createResourceLedger('p', (message) => logs.push(message));
    ledger.add('timer', () => {
      released.push('a');
    });
    ledger.add('listener', () => {
      throw new Error('释放失败');
    });
    ledger.add('file', () => {
      released.push('b');
    });

    await expect(ledger.releaseAll()).rejects.toBeInstanceOf(AggregateError);
    expect(released).toEqual(['b', 'a']);
    expect(logs.join('\n')).toContain('listener');
    expect(ledger.counts()).toMatchObject({ listener: 1, total: 1 });
  });

  it('释放抛错的那项留在账上，失败原因写清没释放', async () => {
    const ledger = createResourceLedger('p', () => undefined);
    ledger.add('file', () => {
      throw new Error('释放失败');
    });

    const error = await ledger.releaseAll().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AggregateError);
    expect((error as AggregateError).errors[0]).toMatchObject({
      message: '释放失败；仍记在账上，没释放',
    });
    expect(ledger.counts()).toMatchObject({ file: 1, total: 1 });
  });

  it('单项释放超时后仍记在账上，下一轮照实计数', async () => {
    const ledger = createResourceLedger('p', () => undefined);
    ledger.add('timer', () => new Promise<void>(() => undefined));

    const error = await ledger
      .releaseAll({ perItemMs: 100, deadlineAt: Date.now() + 1000 })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AggregateError);
    expect((error as AggregateError).errors[0]).toMatchObject({
      message: '插件 p 的 timer 资源回收超时（100ms 内没返回）；仍记在账上，没释放',
    });
    expect(ledger.counts()).toMatchObject({ timer: 1, total: 1 });
  });

  it('计数按种类统计，释放后归零', () => {
    const ledger = createResourceLedger('p', () => undefined);
    const first = ledger.add('timer', () => undefined);
    ledger.add('timer', () => undefined);
    ledger.add('slot', () => undefined);
    expect(ledger.counts()).toMatchObject({ timer: 2, slot: 1, total: 3 });

    void first.dispose();
    expect(ledger.counts()).toMatchObject({ timer: 1, total: 2 });
  });

  it('卡住的单项在单项预算内被放弃，后面的项照样释放', async () => {
    const logs: string[] = [];
    const released: string[] = [];
    const ledger = createResourceLedger('p', (message) => logs.push(message));
    ledger.add('timer', () => {
      released.push('a');
    });
    ledger.add('port', () => new Promise<void>(() => undefined));
    ledger.add('file', () => {
      released.push('b');
    });

    const started = Date.now();
    await expect(ledger.releaseAll({ perItemMs: 100 })).rejects.toBeInstanceOf(AggregateError);
    expect(Date.now() - started).toBeLessThan(1000);
    // 卡住的那项不能把后面的释放带走
    expect(released).toEqual(['b', 'a']);
    expect(logs.join('\n')).toContain('port 资源没释放干净');
  });

  it('预算用完时没轮到的项留在账上，不算回收干净', async () => {
    const logs: string[] = [];
    const released: string[] = [];
    const ledger = createResourceLedger('p', (message) => logs.push(message));
    ledger.add('timer', () => {
      released.push('a');
    });
    ledger.add('port', () => {
      released.push('b');
    });

    // 预算已经花光：两项都不该被记成已释放
    await expect(ledger.releaseAll({ deadlineAt: Date.now() })).rejects.toBeInstanceOf(
      AggregateError,
    );
    expect(released).toEqual([]);
    expect(ledger.counts().total).toBe(2);
    expect(logs.join('\n')).toContain('还有 2 项资源没轮到释放');
  });
});

describe('createPluginResources', () => {
  let tempDir: string | undefined;
  const ledgers: ReturnType<typeof createResourceLedger>[] = [];

  afterEach(async () => {
    for (const l of ledgers.splice(0)) {
      await l.releaseAll().catch(() => undefined);
    }
    if (tempDir !== undefined) {
      await rm(tempDir, { recursive: true, force: true });
      tempDir = undefined;
    }
  });

  function makeResources(): {
    ledger: ReturnType<typeof createResourceLedger>;
    resources: ReturnType<typeof createPluginResources>;
  } {
    const ledger = createResourceLedger('p', () => undefined);
    ledgers.push(ledger);
    const resources = createPluginResources(ledger, {
      slots: createSlotService(),
      ctx: fakeCtx,
      pluginDir: '/tmp/plugin',
      dataDir: '/tmp/plugin-data',
    });
    return { ledger, resources };
  }

  it('exec.run 拿到 stdout、stderr、退出码与 stdin 输入', async () => {
    const { ledger, resources } = makeResources();
    const result = await resources.exec.run(
      process.execPath,
      [
        '--eval',
        "process.stdin.setEncoding('utf8');process.stdin.on('data',c=>process.stdout.write(c));process.stdin.on('end',()=>{process.stderr.write('err');process.exitCode=3})",
      ],
      { input: 'hello' },
    );
    expect(result).toEqual({ code: 3, stdout: 'hello', stderr: 'err', timedOut: false });
    expect(ledger.counts().child).toBe(0);
  });

  it('exec.run 输出超上限截断并标明', async () => {
    const { resources } = makeResources();
    const result = await resources.exec.run(process.execPath, [
      '--eval',
      "process.stdout.write('x'.repeat(1024*1024+100))",
    ]);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('输出已截断');
    expect(result.stdout.length).toBeLessThan(1024 * 1024 + 100);
  });

  it('exec.run 子进程不读输入就退出时照常返回，不因 EPIPE 崩掉', async () => {
    const { resources } = makeResources();
    // 输入远大于管道缓冲，子进程一行都不读就退出：往 stdin 写一定撞上 EPIPE。
    const result = await resources.exec.run(process.execPath, ['--eval', 'process.exit(0)'], {
      input: 'x'.repeat(8 * 1024 * 1024),
    });
    expect(result.code).toBe(0);
    expect(result.timedOut).toBe(false);
  });

  it('exec.run 非 0 退出码照常返回，不抛异常', async () => {
    const { resources } = makeResources();
    const result = await resources.exec.run(process.execPath, [
      '--eval',
      "process.stderr.write('boom');process.exit(7)",
    ]);
    expect(result.code).toBe(7);
    expect(result.stderr).toContain('boom');
    expect(result.timedOut).toBe(false);
  });

  it('exec.run 超时结束进程并标 timedOut', async () => {
    const { resources } = makeResources();
    const started = Date.now();
    const result = await resources.exec.run(
      process.execPath,
      ['--eval', 'setTimeout(()=>{},30000)'],
      { timeoutMs: 100 },
    );
    expect(Date.now() - started).toBeLessThan(2000);
    expect(result.timedOut).toBe(true);
    expect(result.code).toBeNull();
  });

  it('exec.run 登记进台账，卸载时结束还没跑完的进程', async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'assistant-exec-'));
    const pidFile = join(tempDir, 'pid.txt');
    const { ledger, resources } = makeResources();
    const script = `require('node:fs').writeFileSync(${JSON.stringify(pidFile)},String(process.pid));setTimeout(()=>{},30000)`;
    const running = resources.exec.run(process.execPath, ['--eval', script]);
    let pid = 0;
    for (let i = 0; i < 60 && pid === 0; i += 1) {
      try {
        pid = Number(await readFile(pidFile, 'utf8'));
      } catch {
        await new Promise<void>((resolve) => setTimeout(resolve, 25));
      }
    }
    expect(pid).toBeGreaterThan(0);
    expect(ledger.counts().child).toBe(1);

    await ledger.releaseAll();
    const result = await running;
    expect(result.timedOut).toBe(false);
    expect(ledger.counts().child).toBe(0);
    const deadline = Date.now() + 3000;
    while (isAlive(pid) && Date.now() < deadline) {
      await new Promise<void>((resolve) => setTimeout(resolve, 50));
    }
    expect(isAlive(pid)).toBe(false);
  });

  it('exec.run 的 cwd 生效', async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'assistant-exec-cwd-'));
    const { resources } = makeResources();
    const result = await resources.exec.run(
      process.execPath,
      ['--eval', 'process.stdout.write(process.cwd())'],
      { cwd: tempDir },
    );
    expect(result.code).toBe(0);
    expect(result.stdout.trim().replace(/\\/g, '/')).toContain('assistant-exec-cwd-');
    expect(result.stdout.trim().endsWith(tempDir.slice(tempDir.lastIndexOf('\\') + 1))).toBe(true);
  });

  it('定时器卸载后不再触发', async () => {
    vi.useFakeTimers();
    const ledger = createResourceLedger('p', () => undefined);
    const resources = createPluginResources(ledger, {
      slots: createSlotService(),
      ctx: fakeCtx,
      pluginDir: '/tmp/plugin',
      dataDir: '/tmp/plugin-data',
    });
    const tick = vi.fn();
    resources.timer.setInterval(tick, 1000);
    expect(ledger.counts().timer).toBe(1);

    vi.advanceTimersByTime(1000);
    expect(tick).toHaveBeenCalledTimes(1);

    await ledger.releaseAll();
    vi.advanceTimersByTime(3000);
    expect(tick).toHaveBeenCalledTimes(1);
    expect(ledger.counts().total).toBe(0);
    vi.useRealTimers();
  });

  it('原生监听卸载后自动解绑，重复 dispose 只生效一次', async () => {
    const emitter = new EventEmitter();
    const ledger = createResourceLedger('p', () => undefined);
    const resources = createPluginResources(ledger, {
      slots: createSlotService(),
      ctx: fakeCtx,
      pluginDir: '/tmp/plugin',
      dataDir: '/tmp/plugin-data',
    });
    const handler = vi.fn();
    const handle = resources.listener.on(emitter, 'tick', handler);

    emitter.emit('tick', 1);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(ledger.counts().listener).toBe(1);

    await handle.dispose();
    await handle.dispose();
    emitter.emit('tick', 2);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(ledger.counts().total).toBe(0);
  });

  it('界面元素由内核收回', async () => {
    const slots = createSlotService();
    const ledger = createResourceLedger('p', () => undefined);
    const resources = createPluginResources(ledger, {
      slots,
      ctx: fakeCtx,
      pluginDir: '/tmp/plugin',
      dataDir: '/tmp/plugin-data',
    });
    resources.slot.inject('sidebar', () => undefined);
    expect(slots.count()).toBe(1);

    await ledger.releaseAll();
    expect(slots.count()).toBe(0);
    expect(ledger.counts().slot).toBe(0);
  });

  it('子进程由内核结束', async () => {
    const ledger = createResourceLedger('p', () => undefined);
    ledgers.push(ledger);
    const resources = createPluginResources(ledger, {
      slots: createSlotService(),
      ctx: fakeCtx,
      pluginDir: '/tmp/plugin',
      dataDir: '/tmp/plugin-data',
    });
    const child = resources.child.spawn(process.execPath, ['--eval', 'setTimeout(()=>{},30000)']);
    const pid = child.pid;
    expect(pid).not.toBeNull();
    expect(ledger.counts().child).toBe(1);

    await ledger.releaseAll();
    expect(ledger.counts().child).toBe(0);
    if (pid !== null) {
      const deadline = Date.now() + 3000;
      while (isAlive(pid) && Date.now() < deadline) {
        await new Promise<void>((resolve) => setTimeout(resolve, 50));
      }
      expect(isAlive(pid)).toBe(false);
    }
  });

  it('端口由内核申请并释放', async () => {
    const ledger = createResourceLedger('p', () => undefined);
    const resources = createPluginResources(ledger, {
      slots: createSlotService(),
      ctx: fakeCtx,
      pluginDir: '/tmp/plugin',
      dataDir: '/tmp/plugin-data',
    });
    const listener = await resources.net.listen('127.0.0.1', 0);
    expect(listener.port).toBeGreaterThan(0);
    expect(ledger.counts().port).toBe(1);

    await ledger.releaseAll();
    expect(ledger.counts().port).toBe(0);
  });

  it('插件申请非回环地址直接抛 AppError，不占端口', async () => {
    const ledger = createResourceLedger('p', () => undefined);
    const resources = createPluginResources(ledger, {
      slots: createSlotService(),
      ctx: fakeCtx,
      pluginDir: '/tmp/plugin',
      dataDir: '/tmp/plugin-data',
    });
    for (const host of ['0.0.0.0', '::', '192.168.1.10']) {
      await expect(resources.net.listen(host, 0)).rejects.toThrow(AppError);
      await expect(resources.net.listen(host, 0)).rejects.toMatchObject({
        code: 'plugin-listen-not-loopback',
      });
    }
    expect(ledger.counts().port).toBe(0);
  });

  it('文件句柄由内核关闭', async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'assistant-ledger-'));
    await writeFile(join(tempDir, 'seed.txt'), 'seed');
    const target = join(tempDir, 'note.txt');
    const ledger = createResourceLedger('p', () => undefined);
    const resources = createPluginResources(ledger, {
      slots: createSlotService(),
      ctx: fakeCtx,
      pluginDir: '/tmp/plugin',
      dataDir: '/tmp/plugin-data',
    });
    const handle = await resources.file.open(target);
    await handle.write('第一行');
    expect(ledger.counts().file).toBe(1);

    await ledger.releaseAll();
    expect(ledger.counts().file).toBe(0);
    await expect(handle.write('第二行')).rejects.toBeTruthy();
    expect(await readFile(target, 'utf8')).toBe('第一行');
  });
});
