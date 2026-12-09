import { spawn } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { createAcpDriver } from '../../plugins/acp-driver/driver.mjs';
import type { AcpDriverJob } from '../../plugins/acp-driver/driver.mjs';

interface Emitted {
  readonly type: string;
  readonly payload: Record<string, unknown>;
}

/** 子进程的一根输出管道：驱动只用到这三个方法。 */
interface JobStream {
  setEncoding?(encoding: string): void;
  on?(event: string, listener: (chunk: unknown) => void): void;
  once?(event: string, listener: () => void): void;
}

/**
 * 宿主给驱动的 job 句柄：pid、三根管道、退出码，和真句柄同形。
 * 真句柄是子进程本身时才有 exitCode，这里就用真子进程的退出码，报错里的数字才是真的。
 */
interface JobHandle extends AcpDriverJob {
  readonly pid: number | null;
  readonly jobId: string;
  readonly stderr: JobStream | null;
  readonly exitCode: number | null;
  readonly isAlive: () => Promise<boolean>;
}

/**
 * 起一个真子进程：往 stderr 写一段话就按给定退出码退出，
 * 模拟成员起不来（比如 Cannot find module）。这样报错里该有的退出码和 stderr 都是真的。
 */
function spawnFailingMember(stderrText: string, exitCode: number): JobHandle {
  const script = `process.stderr.write(${JSON.stringify(stderrText)}); process.exit(${String(exitCode)});`;
  const child = spawn(process.execPath, ['-e', script], {
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  // 用例自己起的进程自己收，驱动失败时不会替我们 dispose。
  process.once('exit', () => child.kill());
  return {
    pid: child.pid ?? null,
    jobId: 'job-exit-reason',
    stdin: child.stdin,
    stdout: child.stdout,
    stderr: child.stderr,
    get exitCode() {
      return child.exitCode;
    },
    killParent: () => {
      child.kill();
    },
    isAlive: () => Promise.resolve(child.exitCode === null),
    dispose: () => {
      child.kill();
      return Promise.resolve();
    },
  };
}

/** 能正常握手的假成员：initialize、session/new 都成功，stdout 用 PassThrough 便于手动关，模拟空闲退出。 */
function handshakingHandle(): JobHandle {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  stdin.setEncoding('utf8');
  let buffer = '';
  stdin.on('data', (chunk: string) => {
    buffer += chunk;
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      if (line.trim() === '') continue;
      const message = JSON.parse(line) as { id?: number; method?: string };
      if (typeof message.id !== 'number' || typeof message.method !== 'string') continue;
      let result: Record<string, unknown> = {};
      if (message.method === 'initialize') {
        result = { protocolVersion: 2 };
      } else if (message.method === 'session/new') {
        result = { sessionId: 'acp-idle-session' };
      } else if (message.method === 'session/set_config_option') {
        result = { configOptions: [] };
      }
      stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }) + '\n');
    }
  });
  return {
    pid: 4242,
    jobId: 'job-idle',
    stdin,
    stdout,
    stderr: null,
    exitCode: null,
    isAlive: () => Promise.resolve(true),
    killParent: () => undefined,
    dispose: () => Promise.resolve(),
  };
}

function harness(handle: () => JobHandle) {
  const listeners = new Map<string, Set<(payload: Record<string, unknown>) => void>>();
  const emitted: Emitted[] = [];
  let spawned: JobHandle | null = null;
  const ctx = {
    on(event: string, listener: (payload: unknown) => void) {
      const set = listeners.get(event) ?? new Set<(payload: Record<string, unknown>) => void>();
      const wrapped = (payload: Record<string, unknown>) => listener(payload);
      set.add(wrapped);
      listeners.set(event, set);
      return { dispose: () => set.delete(wrapped) };
    },
    emit(event: string, payload: Record<string, unknown>) {
      emitted.push({ type: event, payload });
      for (const listener of [...(listeners.get(event) ?? [])]) listener(payload);
    },
  };
  const resources = {
    job: {
      // 用例给什么进程就起什么进程：成员的真实退出码和 stderr 是这条用例要验的东西。
      spawn: (): Promise<JobHandle> => {
        spawned = handle();
        return Promise.resolve(spawned);
      },
    },
  };
  const driver = createAcpDriver(ctx, resources, { cwd: process.cwd() });
  driver.apply();
  return {
    driver,
    attention: () => emitted.filter((event) => event.type === 'member/attention'),
    logs: () => emitted.filter((event) => event.type === 'plugin/log'),
    states: () => emitted.filter((event) => event.type === 'acp/state'),
    spawned: () => spawned,
    emit: (event: string, payload: Record<string, unknown>) => ctx.emit(event, payload),
  };
}

/** 一条让驱动真去起成员进程的启动命令。 */
function startCommand(memberId: string): Record<string, unknown> {
  return {
    type: 'acp/command',
    pluginId: 'dispatch',
    targetPluginId: 'acp-driver',
    op: 'start',
    memberId,
    sessionId: 'sess-exit',
    cwd: process.cwd(),
  };
}

describe('成员进程起不来时，报错说清真实原因', () => {
  it('报错带成员号、退出码和 stderr 原文，不带「假成员」', async () => {
    const { driver, attention, logs, emit } = harness(() =>
      spawnFailingMember('Cannot find module @feng/acp-driver\n', 3),
    );

    emit('acp/command', startCommand('member-exit'));

    await expect.poll(() => attention().length, { timeout: 20000, interval: 50 }).toBe(1);

    const body = String(attention()[0]?.payload['body']);
    expect(body).toContain('成员 member-exit');
    expect(body).toContain('退出码 3');
    expect(body).toContain('Cannot find module @feng/acp-driver');
    expect(body).not.toContain('假成员');

    const messageValue = logs()[0]?.payload['message'];
    const message = typeof messageValue === 'string' ? messageValue : '';
    expect(message).toContain('成员 member-exit');
    expect(message).toContain('退出码 3');
    expect(message).toContain('Cannot find module @feng/acp-driver');

    await driver.dispose();
  });

  it('stderr 只留末尾 400 字，前面那一大段不塞进报错', async () => {
    const noisy = `${'A'.repeat(600)}TAIL-MARK\n`;
    const { driver, attention, emit } = harness(() => spawnFailingMember(noisy, 1));

    emit('acp/command', startCommand('member-noisy'));

    await expect.poll(() => attention().length, { timeout: 20000, interval: 50 }).toBe(1);

    const body = String(attention()[0]?.payload['body']);
    expect(body).toContain('成员 member-noisy');
    expect(body).toContain('退出码 1');
    expect(body).toContain('TAIL-MARK');
    expect(body.includes('A'.repeat(401))).toBe(false);

    await driver.dispose();
  });

  it('没发 prompt、空闲时 stdout 关闭，发出 closed 的 acp/state 和「成员已退出」提醒', async () => {
    const { driver, attention, states, emit, spawned } = harness(() => handshakingHandle());

    emit('acp/command', startCommand('member-idle'));
    await expect
      .poll(() => states().some((event) => event.payload['status'] === 'running'))
      .toBe(true);

    // 没有发 prompt，会话一直在空闲：直接关 stdout 模拟成员进程退出。
    const handle = spawned();
    expect(handle).not.toBeNull();
    (handle!.stdout as PassThrough).emit('close');

    await expect
      .poll(() => states().some((event) => event.payload['status'] === 'closed'))
      .toBe(true);

    const closed = states().filter((event) => event.payload['status'] === 'closed');
    expect(closed[0]?.payload['sessionId']).toBe('sess-exit');

    const exited = attention().filter((event) => event.payload['title'] === '成员已退出');
    expect(exited).toHaveLength(1);

    await driver.dispose();
  });
});
