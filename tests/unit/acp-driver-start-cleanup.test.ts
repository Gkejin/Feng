import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { createAcpDriver } from '../../plugins/acp-driver/driver.mjs';
import { createTrafficRecorder } from '../../plugins/acp-driver/traffic.mjs';

interface Emitted {
  readonly type: string;
  readonly payload: Record<string, unknown>;
}

interface JobProbe {
  readonly stdin: PassThrough;
  readonly stdout: PassThrough;
  readonly stderr: PassThrough;
  readonly killParent: ReturnType<typeof vi.fn>;
  readonly dispose: ReturnType<typeof vi.fn>;
  readonly wasKilled: () => boolean;
}

interface HarnessOptions {
  /** 让 initialize 回错误，模拟握手失败。 */
  readonly failInitialize?: boolean;
  /** 让 session/new 回错误，模拟建会话失败。 */
  readonly failSessionNew?: boolean;
  /** 让成员报 v1 协议：启动时先调 session/load，再调 session/resume。 */
  readonly protocolV1?: boolean;
  /** 让 session/load 回错误，模拟旧会话续不上。 */
  readonly failSessionLoad?: boolean;
  /** initialize 一直不回：进程已经起来，但 start 还停在 starting 里。 */
  readonly hangInitialize?: boolean;
}

function harness(options: HarnessOptions = {}) {
  const listeners = new Map<string, Set<(payload: Record<string, unknown>) => void>>();
  const emitted: Emitted[] = [];
  const jobs: JobProbe[] = [];
  const traffic = createTrafficRecorder();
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
      spawn(): Promise<{
        pid: number;
        jobId: string;
        stdin: PassThrough;
        stdout: PassThrough;
        stderr: PassThrough;
        killParent: ReturnType<typeof vi.fn>;
        dispose: ReturnType<typeof vi.fn>;
        wasKilled: () => boolean;
      }> {
        const stdin = new PassThrough();
        const stdout = new PassThrough();
        const stderr = new PassThrough();
        let killed = false;
        const wasKilled = () => killed;
        const killParent = vi.fn(() => {
          killed = true;
        });
        const dispose = vi.fn(() => Promise.resolve());
        stdin.setEncoding('utf8');
        let buffer = '';
        stdin.on('data', (chunk: string) => {
          buffer += chunk;
          const lines = buffer.split('\n');
          buffer = lines.pop() ?? '';
          for (const line of lines) {
            if (line.trim() === '') continue;
            const message = JSON.parse(line) as {
              id?: number;
              method?: string;
            };
            if (typeof message.id !== 'number' || typeof message.method !== 'string') continue;
            let result: Record<string, unknown> = {};
            let error: { code: number; message: string } | undefined;
            if (message.method === 'initialize') {
              if (options.hangInitialize === true) return;
              if (options.failInitialize === true) {
                error = { code: -32603, message: '初始化失败' };
              } else {
                result = { protocolVersion: options.protocolV1 === true ? 1 : 2 };
              }
            } else if (message.method === 'session/load') {
              if (options.failSessionLoad === true) {
                error = { code: -32602, message: '没有旧会话' };
              } else {
                result = { sessionId: `acp-${jobs.length + 1}`, configOptions: [] };
              }
            } else if (message.method === 'session/resume') {
              error = { code: -32602, message: '没有旧会话' };
            } else if (message.method === 'session/new') {
              if (options.failSessionNew === true) {
                error = { code: -32603, message: '新建会话失败' };
              } else {
                result = {
                  sessionId: `acp-${jobs.length + 1}`,
                  configOptions: [
                    {
                      id: 'mode',
                      type: 'select',
                      value: 'auto',
                      options: [{ id: 'auto', value: 'auto', name: '不问就动手' }],
                    },
                  ],
                };
              }
            } else if (message.method === 'session/set_config_option') {
              result = { configOptions: [] };
            } else if (message.method === 'session/prompt') {
              result = { stopReason: 'end_turn' };
            }
            stdout.write(
              JSON.stringify({
                jsonrpc: '2.0',
                id: message.id,
                ...(error === undefined ? { result } : { error }),
              }) + '\n',
            );
          }
        });
        jobs.push({ stdin, stdout, stderr, killParent, dispose, wasKilled });
        return Promise.resolve({
          pid: jobs.length,
          jobId: `job-${jobs.length}`,
          stdin,
          stdout,
          stderr,
          killParent,
          dispose,
          wasKilled,
        });
      },
    },
  };
  const driver = createAcpDriver(
    ctx,
    resources as unknown as Parameters<typeof createAcpDriver>[1],
    { cwd: process.cwd(), traffic },
  );
  driver.apply();
  return {
    driver,
    emitted,
    jobs,
    traffic,
    of: (type: string) => emitted.filter((event) => event.type === type),
    emit: (event: string, payload: Record<string, unknown>) => ctx.emit(event, payload),
  };
}

describe('ACP 起会话失败与并发启动的清理', () => {
  it('initialize 失败时杀掉刚起的进程并 dispose，会话不入账', async () => {
    const { driver, jobs, traffic, of } = harness({ failInitialize: true });
    await expect(
      driver.handle({ op: 'start', memberId: 'a', sessionId: 's-init-fail' }),
    ).rejects.toThrow('初始化失败');

    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.killParent).toHaveBeenCalledTimes(1);
    expect(jobs[0]?.dispose).toHaveBeenCalledTimes(1);
    expect(traffic.listTraffic('s-init-fail')).toHaveLength(0);
    expect(of('acp/state').some((event) => event.payload['status'] === 'running')).toBe(false);
    await driver.dispose();
  });

  it('session/new 失败时杀掉刚起的进程并 dispose，会话不入账', async () => {
    const { driver, jobs, traffic, of } = harness({ failSessionNew: true });
    await expect(
      driver.handle({ op: 'start', memberId: 'b', sessionId: 's-new-fail' }),
    ).rejects.toThrow('新建会话失败');

    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.killParent).toHaveBeenCalledTimes(1);
    expect(jobs[0]?.dispose).toHaveBeenCalledTimes(1);
    expect(traffic.listTraffic('s-new-fail')).toHaveLength(0);
    expect(of('acp/state').some((event) => event.payload['status'] === 'running')).toBe(false);
    await driver.dispose();
  });

  it('同一 sessionId 快速连发两次 acp/start 只起一个进程', async () => {
    const { driver, jobs, emit } = harness();
    emit('acp/command', {
      type: 'acp/command',
      pluginId: 'dispatch',
      targetPluginId: 'acp-driver',
      op: 'start',
      memberId: 'a',
      sessionId: 's-dup',
    });
    emit('acp/command', {
      type: 'acp/command',
      pluginId: 'dispatch',
      targetPluginId: 'acp-driver',
      op: 'start',
      memberId: 'a',
      sessionId: 's-dup',
    });

    await expect.poll(() => jobs.length).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(jobs).toHaveLength(1);
    await driver.dispose();
  });

  it('成员自己退出时回收句柄、清流量，并撤回它的待批卡', async () => {
    const { driver, jobs, traffic, of } = harness();
    await driver.handle({ op: 'start', memberId: 'a', sessionId: 's-exit' });
    const job = jobs[0];
    expect(job).toBeDefined();

    // 成员发来一条需要批准的工具调用，驱动把它变成审批队列里的待批卡。
    job!.stdout.write(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 900,
        method: 'session/request_permission',
        params: {
          toolCall: { toolCallId: 'tc-1', kind: 'edit', title: '改一个文件' },
          options: [{ kind: 'allow_once', optionId: 'ok' }],
        },
      }) + '\n',
    );
    await expect
      .poll(
        () => of('approvals/command').filter((event) => event.payload['op'] === 'enqueue').length,
      )
      .toBe(1);
    expect(traffic.listTraffic('s-exit').length).toBeGreaterThan(0);

    // 成员进程自己退出（stdout 关闭）。
    job!.stdout.emit('close');
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(job!.dispose).toHaveBeenCalled();
    expect(traffic.listTraffic('s-exit')).toHaveLength(0);
    const expired = of('approvals/command').filter((event) => event.payload['op'] === 'expire');
    expect(expired).toHaveLength(1);
    expect(expired[0]?.payload['sessionId']).toBe('s-exit');
    await driver.dispose();
  });

  it('带会话号续接时 session/load、session/resume 都失败，转 session/new 前发出提醒', async () => {
    const { driver, jobs, of } = harness({ protocolV1: true, failSessionLoad: true });
    await expect(
      driver.handle({ op: 'start', memberId: 'a', sessionId: 's-resume-fail' }),
    ).resolves.toBeUndefined();

    const notes = of('member/attention').filter(
      (event) => event.payload['title'] === '成员会话续不上，已新建会话',
    );
    expect(notes).toHaveLength(1);
    const body = String(notes[0]?.payload['body']);
    expect(body).toContain('session/load：没有旧会话');
    expect(body).toContain('session/resume：没有旧会话');
    // 确实转去 session/new 并建起了会话：发出 running 的 acp/state，且只起了一个进程。
    expect(of('acp/state').some((event) => event.payload['status'] === 'running')).toBe(true);
    expect(jobs).toHaveLength(1);
    await driver.dispose();
  });

  it('启动进行中就卸载，正在起的子进程被结束', async () => {
    // initialize 一直不回：进程已经起来，start 还停在 starting 里，会话没入账。
    const { driver, jobs, emit } = harness({ hangInitialize: true });
    emit('acp/command', {
      type: 'acp/command',
      pluginId: 'dispatch',
      targetPluginId: 'acp-driver',
      op: 'start',
      memberId: 'a',
      sessionId: 's-dispose-start',
    });
    await expect.poll(() => jobs.length).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 0));

    await driver.dispose();

    // 子进程真的被收掉、句柄也释放，不是等启动自己超时。
    expect(jobs[0]?.wasKilled()).toBe(true);
    expect(jobs[0]?.dispose).toHaveBeenCalledTimes(1);
    // 让挂着的 initialize 请求收口，不留 10 秒定时器。
    jobs[0]?.stdout.emit('close');
  });
});
