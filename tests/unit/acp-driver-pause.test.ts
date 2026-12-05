import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { createAcpDriver } from '../../plugins/acp-driver/driver.mjs';

interface AgentResponse {
  readonly result?: Record<string, unknown>;
  readonly error?: { readonly message?: string };
}

interface RecordedRequest {
  method: string;
  params?: Record<string, unknown>;
}

interface JobProbe {
  killParent: ReturnType<typeof vi.fn>;
  dispose: ReturnType<typeof vi.fn>;
  stdout: PassThrough;
  exit: () => void;
  modeChanges: string[];
  autoWrites: string[];
  request: (method: string, params?: Record<string, unknown>) => Promise<AgentResponse>;
}

function harness(
  options: {
    readonly holdInitialize?: boolean;
    readonly noMode?: boolean;
    readonly setModeError?: boolean;
    readonly autoWrite?: boolean;
    readonly holdSessionNew?: boolean;
    readonly holdFirstPrompt?: boolean;
    readonly onKillParent?: () => void;
    readonly modeChoices?: readonly {
      readonly id?: string;
      readonly value: string;
      readonly name?: string;
    }[];
  } = {},
) {
  const listeners = new Map<string, Set<(payload: Record<string, unknown>) => void>>();
  const emitted: { type: string; payload: Record<string, unknown> }[] = [];
  const prompts: string[] = [];
  const jobs: JobProbe[] = [];
  const requests: RecordedRequest[] = [];
  let releaseInitialize: (() => void) | undefined;
  let markInitializeSeen: (() => void) | undefined;
  const initializeSeen = new Promise<void>((resolve) => {
    markInitializeSeen = resolve;
  });
  const initializeGate = new Promise<void>((resolve) => {
    releaseInitialize = resolve;
  });
  let releaseSessionNew: (() => void) | undefined;
  let markSessionNewSeen: (() => void) | undefined;
  const sessionNewSeen = new Promise<void>((resolve) => {
    markSessionNewSeen = resolve;
  });
  const sessionNewGate = new Promise<void>((resolve) => {
    releaseSessionNew = resolve;
  });
  let releaseFirstPrompt: (() => void) | undefined;
  let markFirstPromptSeen: (() => void) | undefined;
  const firstPromptSeen = new Promise<void>((resolve) => {
    markFirstPromptSeen = resolve;
  });
  const firstPromptGate = new Promise<void>((resolve) => {
    releaseFirstPrompt = resolve;
  });
  let firstPromptHeld = false;
  const ctx = {
    on(event: string, listener: (payload: unknown) => void) {
      const set = listeners.get(event) ?? new Set();
      const wrapped = (payload: unknown) => listener(payload);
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
      }> {
        const stdin = new PassThrough();
        const stdout = new PassThrough();
        const killParent = vi.fn(() => {
          options.onKillParent?.();
        });
        const dispose = vi.fn(() => Promise.resolve());
        const modeChanges: string[] = [];
        const autoWrites: string[] = [];
        const pending = new Map<number, (response: AgentResponse) => void>();
        let requestSeq = 0;
        const request = (method: string, params: Record<string, unknown> = {}) => {
          const id = ++requestSeq;
          return new Promise<AgentResponse>((resolve) => {
            pending.set(id, resolve);
            stdout.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
          });
        };
        jobs.push({
          killParent,
          dispose,
          stdout,
          exit: () => stdout.emit('close'),
          modeChanges,
          autoWrites,
          request,
        });
        const modeOptions = () => ({
          id: 'mode',
          type: 'select',
          value: modeChanges.at(-1) ?? 'auto',
          options: options.modeChoices ?? [
            { id: 'auto', value: 'auto', name: '不问就动手' },
            { id: 'ask', value: 'ask', name: '每次都问' },
          ],
        });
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
              params?: {
                prompt?: { type: string; text: string }[];
                configId?: string;
                value?: string;
              };
              result?: Record<string, unknown>;
              error?: { message?: string };
            };
            if (typeof message.method === 'string') {
              requests.push({
                method: message.method,
                ...(message.params === undefined ? {} : { params: message.params }),
              });
            }
            if (typeof message.id !== 'number') continue;
            if (typeof message.method !== 'string') {
              pending.get(message.id)?.({
                ...(message.result === undefined ? {} : { result: message.result }),
                ...(message.error === undefined ? {} : { error: message.error }),
              });
              pending.delete(message.id);
              continue;
            }
            let result: Record<string, unknown> = {};
            if (message.method === 'initialize') {
              result = { protocolVersion: 2 };
              markInitializeSeen?.();
              if (options.holdInitialize === true) {
                void initializeGate.then(() => {
                  stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }) + '\n');
                });
                continue;
              }
            }
            if (message.method === 'session/resume') {
              result = {
                sessionId: (message.params as { sessionId?: string })?.sessionId,
                ...(options.noMode === true ? {} : { configOptions: [modeOptions()] }),
              };
              if (options.holdSessionNew === true) {
                markSessionNewSeen?.();
                void sessionNewGate.then(() => {
                  stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }) + '\n');
                });
                continue;
              }
            }
            if (message.method === 'session/new') {
              result = {
                sessionId: 'acp-' + jobs.length,
                ...(options.noMode === true ? {} : { configOptions: [modeOptions()] }),
              };
              if (options.holdSessionNew === true) {
                markSessionNewSeen?.();
                void sessionNewGate.then(() => {
                  stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }) + '\n');
                });
                continue;
              }
            }
            if (message.method === 'session/set_config_option') {
              if (options.setModeError === true) {
                stdout.write(
                  JSON.stringify({
                    jsonrpc: '2.0',
                    id: message.id,
                    error: { code: -32603, message: '成员拒绝切换模式' },
                  }) + '\n',
                );
                continue;
              }
              const value = String(message.params?.value ?? '');
              modeChanges.push(value);
              result = { configOptions: [{ ...modeOptions(), value }] };
            }
            if (message.method === 'session/prompt') {
              const text = message.params?.prompt?.[0]?.text ?? '';
              prompts.push(text);
              if (options.autoWrite === true && text.includes('auto-write')) {
                autoWrites.push(text);
              }
              result = { stopReason: 'end_turn' };
              if (options.holdFirstPrompt === true && !firstPromptHeld) {
                firstPromptHeld = true;
                markFirstPromptSeen?.();
                void firstPromptGate.then(() => {
                  stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }) + '\n');
                });
                continue;
              }
            }
            stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }) + '\n');
          }
        });
        return Promise.resolve({
          pid: jobs.length,
          jobId: 'job-' + jobs.length,
          stdin,
          stdout,
          stderr: new PassThrough(),
          killParent,
          dispose,
        });
      },
    },
  };
  const driver = createAcpDriver(
    ctx,
    resources as unknown as Parameters<typeof createAcpDriver>[1],
    { cwd: process.cwd() },
  );
  driver.apply();
  return {
    driver,
    emitted,
    prompts,
    jobs,
    requests,
    initializeSeen,
    releaseInitialize: () => releaseInitialize?.(),
    sessionNewSeen,
    releaseSessionNew: () => releaseSessionNew?.(),
    firstPromptSeen,
    releaseFirstPrompt: () => releaseFirstPrompt?.(),
    emit: (event: string, payload: Record<string, unknown>) => ctx.emit(event, payload),
    of: (type: string) => emitted.filter((event) => event.type === type),
  };
}

describe('U14c ACP 暂停状态模型', () => {
  it('只收目标是自己且来源在白名单里的命令，别的来源发来照旧丢', async () => {
    const { driver, jobs, emit } = harness();
    const command = (pluginId: string, targetPluginId: string) => ({
      type: 'acp/command',
      pluginId,
      targetPluginId,
      op: 'start',
      memberId: 'a',
      sessionId: 's-a',
    });
    emit('acp/command', command('sample-panel', 'acp-driver'));
    emit('acp/command', command('dispatch', 'task-board'));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(jobs).toHaveLength(0);

    emit('acp/command', command('dispatch', 'acp-driver'));
    await expect.poll(() => jobs.length).toBe(1);
    emit('acp/command', { ...command('groups', 'acp-driver'), memberId: 'b', sessionId: 's-b' });
    await expect.poll(() => jobs.length).toBe(2);
    await driver.dispose();
  });

  it('暂停时入队会写一行基座日志，带成员和会话号', async () => {
    const { driver, of } = harness();
    await driver.handle({ op: 'pause-all' });
    await driver.handle({ op: 'start', memberId: 'a', sessionId: 's-a' });

    const messageOf = (event: { readonly payload: Record<string, unknown> }) => {
      const message = event.payload['message'];
      return typeof message === 'string' ? message : '';
    };
    const logs = of('plugin/log').filter((event) => messageOf(event).includes('暂停先排队'));
    expect(logs).toHaveLength(1);
    expect(logs[0]?.payload['level']).toBe('info');
    expect(messageOf(logs[0]!)).toContain('a');
    expect(messageOf(logs[0]!)).toContain('s-a');
    await driver.dispose();
  });

  it('空 kill-parent 不回落 active，也不杀任何进程', async () => {
    const { driver, jobs } = harness();
    await driver.handle({ op: 'start', memberId: 'a', sessionId: 's-a' });
    expect(jobs).toHaveLength(1);
    await driver.handle({ op: 'kill-parent', memberId: 'a' });
    expect(jobs[0]?.killParent).not.toHaveBeenCalled();
    expect(jobs[0]?.dispose).not.toHaveBeenCalled();
  });

  it('单成员暂停只杀目标，待发消息恢复后按序重放', async () => {
    const { driver, jobs, prompts, of } = harness();
    await driver.handle({ op: 'start', memberId: 'a', sessionId: 's-a' });
    await driver.handle({ op: 'start', memberId: 'b', sessionId: 's-b' });
    expect(jobs).toHaveLength(2);

    await driver.handle({ op: 'pause-member', memberId: 'a' });
    expect(jobs[0]?.killParent).toHaveBeenCalledTimes(1);
    expect(jobs[1]?.killParent).not.toHaveBeenCalled();
    expect(of('acp/pause').at(-1)?.payload['members']).toMatchObject([
      { memberId: 'a', stoppedRounds: 1 },
    ]);

    await driver.handle({ op: 'prompt', memberId: 'a', sessionId: 's-a', text: '甲第一句' });
    await driver.handle({ op: 'prompt', memberId: 'a', sessionId: 's-a', text: '甲第二句' });
    await driver.handle({ op: 'prompt', memberId: 'b', sessionId: 's-b', text: '乙照常' });
    expect(jobs).toHaveLength(2);
    expect(prompts).toContain('乙照常');
    expect(prompts).not.toContain('甲第一句');
    expect(of('acp/pause').at(-1)?.payload['pendingCount']).toBe(2);

    await driver.handle({ op: 'resume-member', memberId: 'a' });
    expect(jobs).toHaveLength(3);
    expect(prompts.slice(-2)).toEqual(['甲第一句', '甲第二句']);
    expect(jobs[1]?.killParent).not.toHaveBeenCalled();
  });

  it('全部暂停不 spawn，恢复后 start/prompt 成对重放且计数来自真杀', async () => {
    const { driver, jobs, prompts, of } = harness();
    await driver.handle({ op: 'start', memberId: 'a', sessionId: 's-a' });
    await driver.handle({ op: 'pause-all' });
    expect(jobs[0]?.killParent).toHaveBeenCalledTimes(1);
    expect(of('acp/pause').at(-1)?.payload['stoppedRounds']).toBe(1);

    await driver.handle({ op: 'start', memberId: 'b', sessionId: 's-b' });
    await driver.handle({ op: 'prompt', memberId: 'b', sessionId: 's-b', text: '恢复后派活' });
    expect(jobs).toHaveLength(1);
    expect(prompts).toEqual([]);

    await driver.handle({ op: 'resume-all' });
    expect(jobs).toHaveLength(2);
    expect(prompts).toEqual(['恢复后派活']);
    expect(of('acp/pause').at(-1)?.payload['paused']).toBe(false);
  });

  it('必测 1：只带会话号的 prompt/restore 在单停时入队，恢复后照发', async () => {
    const { driver, emitted, prompts, of } = harness();
    await driver.handle({ op: 'start', memberId: 'a', sessionId: 's-a' });
    await driver.handle({ op: 'prompt', memberId: 'a', sessionId: 's-a', text: '先建检查点' });
    await expect.poll(() => prompts.length).toBe(1);
    const checkpointValue = of('checkpoint/created').find(
      (event) => event.payload['sessionId'] === 's-a',
    )?.payload['id'];
    const checkpointId = typeof checkpointValue === 'string' ? checkpointValue : '';
    expect(checkpointId).not.toBe('');

    await driver.handle({ op: 'pause-member', memberId: 'a' });
    await driver.handle({ op: 'prompt', sessionId: 's-a', text: '只带会话号的插话' });
    await driver.handle({ op: 'restore', sessionId: 's-a', id: checkpointId, mode: 'both' });
    expect(prompts).toHaveLength(1);
    expect(of('checkpoint/restored')).toHaveLength(0);

    await driver.handle({ op: 'resume-member', memberId: 'a' });
    await expect.poll(() => prompts.length).toBe(2);
    // restore 已重放：新会话没有旧 checkpoint，驱动明确报“找不到检查点”，而不是静默丢掉。
    await expect
      .poll(() =>
        of('member/attention').some((event) =>
          String(event.payload['body']).includes('找不到恢复点'),
        ),
      )
      .toBe(true);
    const promptIndex = emitted.findIndex((event) =>
      JSON.stringify(event.payload).includes('只带会话号的插话'),
    );
    const restoreIndex = emitted.findIndex(
      (event) =>
        event.type === 'member/attention' &&
        (typeof event.payload['body'] === 'string' ? event.payload['body'] : '').includes(
          '找不到恢复点',
        ),
    );
    expect(promptIndex).toBeGreaterThan(-1);
    expect(restoreIndex).toBeGreaterThan(promptIndex);
  });

  it('必测 2：全停恢复不清单停，乙丙照发，甲再单独恢复后按序发', async () => {
    const { driver, prompts, of } = harness();
    await driver.handle({ op: 'start', memberId: 'a', sessionId: 's-a' });
    await driver.handle({ op: 'start', memberId: 'b', sessionId: 's-b' });
    await driver.handle({ op: 'start', memberId: 'c', sessionId: 's-c' });
    await driver.handle({ op: 'pause-member', memberId: 'a' });
    await driver.handle({ op: 'pause-all' });

    await driver.handle({ op: 'prompt', memberId: 'a', sessionId: 's-a', text: '甲第一句' });
    await driver.handle({ op: 'prompt', memberId: 'b', sessionId: 's-b', text: '乙的话' });
    await driver.handle({ op: 'prompt', memberId: 'a', sessionId: 's-a', text: '甲第二句' });
    await driver.handle({ op: 'prompt', memberId: 'c', sessionId: 's-c', text: '丙的话' });
    expect(prompts).toEqual([]);

    await driver.handle({ op: 'resume-all' });
    expect(prompts).toEqual(['乙的话', '丙的话']);
    expect(of('acp/pause').at(-1)?.payload['members']).toMatchObject([
      { memberId: 'a', blockedPrompts: 2 },
    ]);

    await driver.handle({ op: 'resume-member', memberId: 'a' });
    expect(prompts.slice(-2)).toEqual(['甲第一句', '甲第二句']);
  });

  it('必测 3：start 起到一半被暂停时杀进程、不登记，恢复后重放原命令', async () => {
    const { driver, jobs, requests, of, initializeSeen, releaseInitialize } = harness({
      holdInitialize: true,
    });
    const starting = driver.handle({ op: 'start', memberId: 'a', sessionId: 's-a' });
    await initializeSeen;
    await driver.handle({ op: 'pause-member', memberId: 'a' });
    releaseInitialize();
    await starting;

    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.killParent).toHaveBeenCalledTimes(1);
    expect(jobs[0]?.dispose).toHaveBeenCalledTimes(1);
    expect(of('acp/state').some((event) => event.payload['status'] === 'running')).toBe(false);
    expect(of('acp/pause').at(-1)?.payload['members']).toMatchObject([
      { memberId: 'a', stoppedRounds: 1 },
    ]);

    expect(
      requests.filter(
        (request) => request.method === 'session/resume' && request.params?.['sessionId'] === 's-a',
      ),
    ).toHaveLength(0);
    await driver.handle({ op: 'resume-member', memberId: 'a' });
    expect(jobs).toHaveLength(2);
    expect(of('acp/state').some((event) => event.payload['sessionId'] === 's-a')).toBe(true);
    expect(
      requests.filter(
        (request) => request.method === 'session/resume' && request.params?.['sessionId'] === 's-a',
      ),
    ).toHaveLength(1);
  });

  it('必测 4：暂停杀的会话恢复后重开；自己退出的会话仍报失效', async () => {
    const { driver, jobs, prompts, of } = harness();
    await driver.handle({ op: 'start', memberId: 'a', sessionId: 's-a' });
    await driver.handle({ op: 'pause-member', memberId: 'a' });
    await driver.handle({ op: 'resume-member', memberId: 'a' });
    await driver.handle({ op: 'prompt', sessionId: 's-a', text: '恢复后重开' });
    await expect.poll(() => prompts).toEqual(['恢复后重开']);
    expect(jobs).toHaveLength(2);
    expect(
      of('member/attention').some((event) => String(event.payload['body']).includes('已失效')),
    ).toBe(false);

    await driver.handle({ op: 'start', memberId: 'b', sessionId: 's-b' });
    jobs[2]?.exit();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await expect(
      driver.handle({ op: 'prompt', sessionId: 's-b', text: '自然退出后不能重开' }),
    ).rejects.toThrow('已失效');
  });

  it('必测 5：停下轮数在真杀进程之后才记', async () => {
    let roundsAtKill = -1;
    const { driver, of } = harness({
      onKillParent: () => {
        roundsAtKill = Number(of('acp/pause').at(-1)?.payload['stoppedRounds'] ?? 0);
      },
    });
    await driver.handle({ op: 'start', memberId: 'a', sessionId: 's-a' });
    await driver.handle({ op: 'pause-member', memberId: 'a' });
    expect(roundsAtKill).toBe(0);
    expect(of('acp/pause').at(-1)?.payload['members']).toMatchObject([
      { memberId: 'a', stoppedRounds: 1 },
    ]);
  });

  it('必测 5：恢复事件里的停下几轮、拦下几句来自真实计数', async () => {
    const { driver, of } = harness();
    await driver.handle({ op: 'start', memberId: 'a', sessionId: 's-a' });
    await driver.handle({ op: 'pause-member', memberId: 'a' });
    await driver.handle({ op: 'prompt', memberId: 'a', sessionId: 's-a', text: '第一句' });
    await driver.handle({ op: 'prompt', memberId: 'a', sessionId: 's-a', text: '第二句' });
    expect(of('acp/pause').at(-1)?.payload['members']).toMatchObject([
      { memberId: 'a', stoppedRounds: 1, blockedPrompts: 2 },
    ]);

    await driver.handle({ op: 'resume-member', memberId: 'a' });
    expect(of('acp/pause').at(-1)?.payload['paused']).toBe(false);
    expect(of('acp/pause').at(-1)?.payload['pendingCount']).toBe(0);
    expect(of('acp/pause').at(-1)?.payload['stoppedRounds']).toBe(1);
    expect(of('acp/pause').at(-1)?.payload['blockedPrompts']).toBe(2);
  });
});

describe('U18b 禁止改文件边界', () => {
  it('只放行 read/search/fetch/think，且只选 allow_once', async () => {
    const { driver, jobs, of } = harness();
    await driver.handle({ op: 'start', memberId: 'a', sessionId: 's-a' });
    await driver.handle({ op: 'set-read-only', value: true });
    const job = jobs[0]!;
    for (const kind of ['read', 'search', 'fetch', 'think']) {
      const response = await job.request('session/request_permission', {
        sessionId: 's-a',
        toolCall: { toolCallId: 'read-' + kind, title: kind, kind },
        options: [{ optionId: 'always', kind: 'allow_always' }],
      });
      expect(response.result).toEqual({ outcome: { outcome: 'cancelled' } });
    }
    const allowed = await job.request('session/request_permission', {
      sessionId: 's-a',
      toolCall: { toolCallId: 'read-once', title: '读文件', kind: 'read' },
      options: [
        { optionId: 'always', kind: 'allow_always' },
        { optionId: 'once', kind: 'allow_once' },
      ],
    });
    expect(allowed.result).toEqual({ outcome: { outcome: 'selected', optionId: 'once' } });
    expect(of('approvals/command')).toHaveLength(0);
  });

  it('switch_mode 与未知 kind 都出签条', async () => {
    const { driver, jobs, of } = harness();
    await driver.handle({ op: 'start', memberId: 'a', sessionId: 's-a' });
    await driver.handle({ op: 'set-read-only', value: true });
    const job = jobs[0]!;
    void job.request('session/request_permission', {
      sessionId: 's-a',
      toolCall: { toolCallId: 'mode', title: '切模式', kind: 'switch_mode' },
      options: [{ optionId: 'once', kind: 'allow_once' }],
    });
    void job.request('session/request_permission', {
      sessionId: 's-a',
      toolCall: { toolCallId: 'unknown', title: '未知工具', kind: 'mystery' },
      options: [{ optionId: 'once', kind: 'allow_once' }],
    });
    await expect.poll(() => of('approvals/command').length).toBe(2);
  });

  it('模式选择只精确认 ask，不把 always 当成每次都问', async () => {
    const { driver, jobs } = harness({
      modeChoices: [
        { id: 'always', value: 'always', name: '每次都问' },
        { id: 'ask', value: 'ask', name: '每次都问' },
      ],
    });
    await driver.handle({ op: 'start', memberId: 'a', sessionId: 's-a' });
    await driver.handle({ op: 'set-read-only', value: true });
    expect(jobs[0]?.modeChanges).toEqual(['ask']);
    await driver.handle({ op: 'set-read-only', value: false });
    expect(jobs[0]?.modeChanges).toEqual(['ask', 'auto']);
  });

  it('没有 mode 或切换抛错时成员按下没法只读，退出只放开这些成员', async () => {
    for (const options of [{ noMode: true }, { setModeError: true }]) {
      const { driver, jobs, of } = harness(options);
      await driver.handle({ op: 'start', memberId: 'a', sessionId: 's-a' });
      await driver.handle({ op: 'set-read-only', value: true });
      expect(jobs[0]?.killParent).toHaveBeenCalledTimes(1);
      expect(of('acp/pause').at(-1)?.payload['members']).toMatchObject([
        { memberId: 'a', reason: 'readonly', stoppedRounds: 1 },
      ]);
      expect(of('acp/read-only').at(-1)?.payload['stoppedMembers']).toEqual(['a']);

      await driver.handle({ op: 'set-read-only', value: false });
      expect(of('acp/pause').at(-1)?.payload['members']).toEqual([]);
      expect(of('acp/read-only').at(-1)?.payload['stoppedMembers']).toEqual([]);
    }
  });

  it('允许改文件不放开人自己停下的成员', async () => {
    const { driver, of } = harness({ noMode: true });
    await driver.handle({ op: 'start', memberId: 'a', sessionId: 's-a' });
    await driver.handle({ op: 'pause-member', memberId: 'a' });
    await driver.handle({ op: 'set-read-only', value: true });
    await driver.handle({ op: 'set-read-only', value: false });
    expect(of('acp/pause').at(-1)?.payload['members']).toMatchObject([
      { memberId: 'a', reason: 'manual' },
    ]);
  });

  it('只读期间新建会话切模式抛错：杀进程、不登记、原命令回队，退出后重放', async () => {
    const { driver, jobs, prompts, of } = harness({ setModeError: true });
    await driver.handle({ op: 'set-read-only', value: true });
    await driver.handle({ op: 'start', memberId: 'a', sessionId: 's-a' });
    await driver.handle({ op: 'prompt', memberId: 'a', sessionId: 's-a', text: '恢复后派活' });
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.killParent).toHaveBeenCalledTimes(1);
    expect(of('acp/state').some((event) => event.payload['status'] === 'running')).toBe(false);
    expect(of('acp/pause').at(-1)?.payload['members']).toMatchObject([
      { memberId: 'a', reason: 'readonly', stoppedRounds: 1 },
    ]);

    await driver.handle({ op: 'set-read-only', value: false });
    expect(jobs).toHaveLength(2);
    await expect.poll(() => prompts).toEqual(['恢复后派活']);
  });

  it('auto 模式不问就写：只读切换失败会先停成员，文件不会写', async () => {
    const { driver, jobs, prompts } = harness({ noMode: true, autoWrite: true });
    await driver.handle({ op: 'start', memberId: 'a', sessionId: 's-a' });
    await driver.handle({ op: 'set-read-only', value: true });
    await driver.handle({ op: 'prompt', memberId: 'a', sessionId: 's-a', text: 'auto-write' });
    expect(jobs[0]?.autoWrites).toEqual([]);
    expect(prompts).toEqual([]);
    expect(jobs[0]?.killParent).toHaveBeenCalledTimes(1);
  });
});

describe('U14d 暂停收尾回归', () => {
  it('P1 无号启动按成员登记真实会话号，只带会话号的命令也受单停约束', async () => {
    const { driver, prompts, of } = harness();
    await driver.handle({ op: 'start', memberId: '甲' });
    const rawSessionId = of('acp/state').at(-1)?.payload['sessionId'];
    const sessionId = typeof rawSessionId === 'string' ? rawSessionId : '';
    expect(sessionId).not.toBe('');

    await driver.handle({ op: 'pause-member', memberId: '甲' });
    await driver.handle({ op: 'prompt', sessionId, text: '等恢复再说' });
    expect(prompts).toEqual([]);
    await driver.handle({ op: 'resume-member', memberId: '甲' });
    await expect.poll(() => prompts).toEqual(['等恢复再说']);
  });

  it('P2 没带会话号的命令只复用本成员 active，不串到别人会话', async () => {
    const { driver, jobs, of } = harness();
    await driver.handle({ op: 'start', memberId: '乙', sessionId: 's-乙' });
    await driver.handle({ op: 'prompt', memberId: '甲', text: '甲自己的话' });
    expect(jobs).toHaveLength(2);
    expect(
      of('acp/state').some(
        (event) => event.payload['memberId'] === '甲' && event.payload['sessionId'] !== 's-乙',
      ),
    ).toBe(true);
  });

  it('P3 全部恢复重放期间新命令排在两条原命令之后', async () => {
    const { driver, prompts, firstPromptSeen, releaseFirstPrompt } = harness({
      holdFirstPrompt: true,
    });
    await driver.handle({ op: 'start', memberId: '甲', sessionId: 's-甲' });
    await driver.handle({ op: 'pause-all' });
    await driver.handle({ op: 'prompt', memberId: '甲', sessionId: 's-甲', text: '原句一' });
    await driver.handle({ op: 'prompt', memberId: '甲', sessionId: 's-甲', text: '原句二' });

    const resuming = driver.handle({ op: 'resume-all' });
    await firstPromptSeen;
    await driver.handle({ op: 'prompt', memberId: '甲', sessionId: 's-甲', text: '插队句' });
    releaseFirstPrompt();
    await resuming;
    expect(prompts).toEqual(['原句一', '原句二', '插队句']);
  });

  it('P5 启动中叫停会撤回还没答复的签条', async () => {
    const { driver, jobs, of, sessionNewSeen, releaseSessionNew } = harness({
      holdSessionNew: true,
    });
    const starting = driver.handle({ op: 'start', memberId: '甲', sessionId: 's-甲' });
    await sessionNewSeen;
    const permission = jobs[0]!.request('session/request_permission', {
      sessionId: 's-甲',
      toolCall: { toolCallId: 't-1', title: '写文件', kind: 'edit' },
      options: [{ optionId: 'allow', kind: 'allow_once' }],
    });
    await expect
      .poll(() => of('approvals/command').some((event) => event.payload['op'] === 'enqueue'))
      .toBe(true);
    await driver.handle({ op: 'pause-member', memberId: '甲' });
    releaseSessionNew();
    await starting;
    await expect
      .poll(() =>
        of('approvals/command').some(
          (event) =>
            event.payload['op'] === 'withdraw' && event.payload['reason'] === '成员进程已暂停',
        ),
      )
      .toBe(true);
    void permission.catch(() => undefined);
  });

  it('P6 启动中被叫停也发 attention，群聊执行中能掉下来', async () => {
    const { driver, of, initializeSeen, releaseInitialize } = harness({ holdInitialize: true });
    const starting = driver.handle({ op: 'start', memberId: '甲', sessionId: 's-甲' });
    await initializeSeen;
    await driver.handle({ op: 'pause-member', memberId: '甲' });
    releaseInitialize();
    await starting;
    expect(
      of('member/attention').some(
        (event) =>
          event.payload['memberId'] === '甲' &&
          String(event.payload['title']).includes('成员已暂停'),
      ),
    ).toBe(true);
  });

  it('P7 set-read-only 也过 canMove，暂停时的模式切换留到恢复后', async () => {
    const { driver, of } = harness();
    await driver.handle({ op: 'start', memberId: '甲', sessionId: 's-甲' });
    await driver.handle({ op: 'pause-all' });
    const before = of('acp/read-only').filter((event) => event.payload['enabled'] === true).length;
    await driver.handle({ op: 'set-read-only', value: true });
    expect(of('acp/read-only').filter((event) => event.payload['enabled'] === true)).toHaveLength(
      before,
    );
    await driver.handle({ op: 'resume-all' });
    expect(
      of('acp/read-only').filter(
        (event) =>
          event.payload['enabled'] === true &&
          event.payload['pending'] !== true &&
          event.payload['announce'] !== false,
      ),
    ).toHaveLength(before + 1);
  });

  it('P8 重开失败也清旧会话并报出来', async () => {
    const { driver, jobs, of } = harness();
    await driver.handle({ op: 'start', memberId: '甲', sessionId: 's-甲' });
    await driver.handle({ op: 'pause-member', memberId: '甲' });
    await driver.handle({ op: 'start', memberId: '乙', sessionId: 's-乙' });
    jobs[1]?.exit();
    await new Promise((resolve) => setImmediate(resolve));
    await driver.handle({
      op: 'prompt',
      memberId: '甲',
      sessionId: 's-乙',
      text: '这句会重开失败',
    });

    await expect(driver.handle({ op: 'resume-member', memberId: '甲' })).resolves.toBeUndefined();
    expect(
      of('member/attention').some(
        (event) =>
          typeof event.payload['body'] === 'string' && event.payload['body'].includes('已失效'),
      ),
    ).toBe(true);
  });

  it('P9 无号启动的会话号互相独立，不落内部占位号', async () => {
    const { driver, of } = harness();
    await driver.handle({ op: 'start', memberId: '甲' });
    await driver.handle({ op: 'start', memberId: '乙' });
    const ids = of('acp/state').map((event) =>
      typeof event.payload['sessionId'] === 'string' ? event.payload['sessionId'] : '',
    );
    expect(new Set(ids).size).toBe(2);
    expect(ids).not.toContain('fake-session');
  });

  it('审批决定核成员：别的成员的签条不许代批', async () => {
    const { driver, emit, jobs, of } = harness();
    await driver.handle({ op: 'start', memberId: '甲', sessionId: 's-甲' });
    const permission = jobs[0]!.request('session/request_permission', {
      sessionId: 's-甲',
      toolCall: { toolCallId: 't-2', title: '改文件', kind: 'edit' },
      options: [{ optionId: 'allow', kind: 'allow_once' }],
    });
    await expect
      .poll(() => of('approvals/command').some((event) => event.payload['op'] === 'enqueue'))
      .toBe(true);
    const card = of('approvals/command').find((event) => event.payload['op'] === 'enqueue')
      ?.payload['card'] as Record<string, unknown> | undefined;
    const rawApprovalId = card?.['approvalId'];
    const approvalId = typeof rawApprovalId === 'string' ? rawApprovalId : '';
    expect(approvalId).not.toBe('');
    emit('approvals/decision', { approvalId, memberId: '乙', allowed: true });
    await new Promise((resolve) => setImmediate(resolve));
    expect(of('approvals/command').some((event) => event.payload['op'] === 'withdraw')).toBe(false);
    emit('approvals/decision', { approvalId, memberId: '甲', allowed: true });
    await expect(permission).resolves.toEqual({
      result: { outcome: { outcome: 'selected', optionId: 'allow' } },
    });
  });
});
it('允许改文件仍放回只因只读停下的成员，人工暂停不放', async () => {
  const { driver, of } = harness({ noMode: true });
  await driver.handle({ op: 'start', memberId: 'fake-member', sessionId: 's-默认' });
  await driver.handle({ op: 'set-read-only', value: true });
  expect(of('acp/pause').at(-1)?.payload['members']).toMatchObject([
    { memberId: 'fake-member', reason: 'readonly' },
  ]);
  await driver.handle({ op: 'set-read-only', value: false });
  expect(of('acp/pause').at(-1)?.payload['members']).toEqual([]);
});

describe('U14e 暂停恢复闸门回归', () => {
  it('N1 单个恢复甲时，乙丙的新命令照常发', async () => {
    const { driver, prompts, firstPromptSeen, releaseFirstPrompt } = harness({
      holdFirstPrompt: true,
    });
    await driver.handle({ op: 'start', memberId: '甲', sessionId: 's-甲' });
    await driver.handle({ op: 'start', memberId: '乙', sessionId: 's-乙' });
    await driver.handle({ op: 'start', memberId: '丙', sessionId: 's-丙' });
    await driver.handle({ op: 'pause-member', memberId: '甲' });
    await driver.handle({ op: 'prompt', memberId: '甲', sessionId: 's-甲', text: '甲原句' });

    const resuming = driver.handle({ op: 'resume-member', memberId: '甲' });
    await firstPromptSeen;
    await driver.handle({ op: 'prompt', memberId: '乙', sessionId: 's-乙', text: '乙新句' });
    await driver.handle({ op: 'prompt', memberId: '丙', sessionId: 's-丙', text: '丙新句' });
    releaseFirstPrompt();
    await resuming;
    expect(prompts).toEqual(['甲原句', '乙新句', '丙新句']);
  });

  it('N2 外部载荷 replay:true 绕不过暂停', async () => {
    const { driver, prompts, of } = harness();
    await driver.handle({ op: 'start', memberId: '甲', sessionId: 's-甲' });
    await driver.handle({ op: 'pause-member', memberId: '甲' });
    await driver.handle({
      op: 'prompt',
      memberId: '甲',
      sessionId: 's-甲',
      text: '伪造重放',
      replay: true,
    });
    expect(prompts).toEqual([]);
    expect(of('acp/pause').at(-1)?.payload['pendingCount']).toBe(1);
  });

  it('N2 重放中途再暂停，当前条和剩余条原序留队', async () => {
    const { driver, prompts, of, firstPromptSeen, releaseFirstPrompt } = harness({
      holdFirstPrompt: true,
    });
    await driver.handle({ op: 'start', memberId: '甲', sessionId: 's-甲' });
    await driver.handle({ op: 'pause-member', memberId: '甲' });
    await driver.handle({ op: 'prompt', memberId: '甲', sessionId: 's-甲', text: '重放一' });
    await driver.handle({ op: 'prompt', memberId: '甲', sessionId: 's-甲', text: '重放二' });

    const resuming = driver.handle({ op: 'resume-member', memberId: '甲' });
    await firstPromptSeen;
    await driver.handle({ op: 'pause-member', memberId: '甲' });
    releaseFirstPrompt();
    await resuming;
    expect(prompts).toEqual(['重放一']);
    expect(of('acp/pause').at(-1)?.payload['pendingCount']).toBe(1);

    await driver.handle({ op: 'resume-member', memberId: '甲' });
    await expect.poll(() => prompts).toEqual(['重放一', '重放二']);
  });

  it('N3 全局允许改文件不落进默认成员队，恢复别的成员时也会补做', async () => {
    const { driver, of } = harness();
    await driver.handle({ op: 'start', memberId: 'fake-member', sessionId: 's-默认' });
    await driver.handle({ op: 'start', memberId: '甲', sessionId: 's-甲' });
    await driver.handle({ op: 'pause-member', memberId: 'fake-member' });
    await driver.handle({ op: 'pause-member', memberId: '甲' });
    await driver.handle({ op: 'set-read-only', value: true });
    expect(of('acp/read-only').at(-1)?.payload['pending']).toBe(true);
    await driver.handle({ op: 'set-read-only', value: false });
    expect(of('acp/pause').at(-1)?.payload['pendingCount']).toBe(0);
    expect(of('acp/read-only').at(-1)?.payload['enabled']).toBe(false);

    await driver.handle({ op: 'resume-member', memberId: '甲' });
    await driver.handle({ op: 'resume-member', memberId: 'fake-member' });
    expect(
      of('acp/read-only').some(
        (event) => event.payload['enabled'] === false && event.payload['announce'] !== false,
      ),
    ).toBe(true);
    expect(of('acp/pause').at(-1)?.payload['members']).toEqual([]);
  });
});

describe('U18c 只读恢复与开关', () => {
  it('R5 已登记会话切只读后立即推新模式状态', async () => {
    const { driver, of } = harness();
    await driver.handle({ op: 'start', memberId: '甲', sessionId: 's-甲' });
    await driver.handle({ op: 'set-read-only', value: true });
    const state = of('acp/state').at(-1)?.payload['state'] as
      { configOptions?: { id?: string; value?: string }[] } | undefined;
    expect(state?.configOptions?.find((option) => option.id === 'mode')?.value).toBe('ask');
  });

  it('R6 默认成员人工暂停时允许改文件仍直接执行', async () => {
    const { driver, of } = harness();
    await driver.handle({ op: 'start', memberId: 'fake-member', sessionId: 's-默认' });
    await driver.handle({ op: 'set-read-only', value: true });
    await driver.handle({ op: 'pause-member', memberId: 'fake-member' });
    await driver.handle({ op: 'set-read-only', value: false });
    expect(of('acp/read-only').at(-1)?.payload).toMatchObject({
      enabled: false,
      pending: false,
    });
    expect(of('acp/pause').at(-1)?.payload['members']).toMatchObject([
      { memberId: 'fake-member', reason: 'manual' },
    ]);
  });

  it('R6 恢复重放期间允许改文件仍排队，重放完才生效', async () => {
    const { driver, of, firstPromptSeen, releaseFirstPrompt } = harness({
      holdFirstPrompt: true,
    });
    await driver.handle({ op: 'start', memberId: '甲', sessionId: 's-甲' });
    await driver.handle({ op: 'set-read-only', value: true });
    await driver.handle({ op: 'pause-member', memberId: '甲' });
    await driver.handle({ op: 'prompt', memberId: '甲', sessionId: 's-甲', text: '恢复后派活' });

    const resuming = driver.handle({ op: 'resume-member', memberId: '甲' });
    await firstPromptSeen;
    await driver.handle({ op: 'set-read-only', value: false });
    expect(
      of('acp/read-only')
        .filter((event) => event.payload['pending'] === true)
        .at(-1)?.payload,
    ).toMatchObject({
      enabled: true,
      pending: true,
    });
    releaseFirstPrompt();
    await resuming;
    expect(of('acp/read-only').at(-1)?.payload).toMatchObject({
      enabled: false,
      pending: false,
    });
  });

  it('R10 只读前模式按成员记，暂停重开后退出仍恢复原模式', async () => {
    const { driver, jobs } = harness();
    await driver.handle({ op: 'start', memberId: '甲', sessionId: 's-甲' });
    await driver.handle({ op: 'set-read-only', value: true });
    await driver.handle({ op: 'pause-member', memberId: '甲' });
    await driver.handle({ op: 'resume-member', memberId: '甲' });
    await driver.handle({ op: 'prompt', memberId: '甲', sessionId: 's-甲', text: '重开后说话' });
    await expect.poll(() => jobs.length).toBe(2);
    expect(jobs[1]?.modeChanges).toEqual(['ask']);
    await driver.handle({ op: 'set-read-only', value: false });
    expect(jobs[1]?.modeChanges).toEqual(['ask', 'auto']);
  });
});
