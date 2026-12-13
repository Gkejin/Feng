// 覆盖：风成员会话心跳的在飞跳过、连续失败退避与预警只补发一次。
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createAssistantMessageEventStream, type AssistantMessage } from '@earendil-works/pi-ai';
import type { StreamFn } from '@feng/agent-core';
import { runCli, type Settings } from '../../apps/风/src/cli.ts';

interface TaskCommand {
  payload: {
    op?: string;
    action?: string;
    requestId?: string;
    input?: Record<string, unknown>;
    [key: string]: unknown;
  };
}

const settings: Settings = {
  模型: {
    服务: 'magpie',
    接口: 'anthropic-messages',
    地址: 'http://127.0.0.1:3425',
    模型名: 'group/group',
    密钥: 'test-key-not-real',
    上下文窗口: 200000,
    单次最多输出: 32000,
  },
  工具: {},
};

function message(text: string): AssistantMessage {
  return {
    role: 'assistant',
    content: [{ type: 'text', text }],
    api: 'anthropic-messages',
    provider: 'magpie',
    model: 'group/group',
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: 'stop',
    timestamp: Date.now(),
  };
}

function replyOf(text: string): AssistantMessage {
  return message(text);
}

/** 一直挂着的流：发信号时这一轮还没结束，测试自己决定什么时候放它走。 */
function gatedStream(): {
  streamFn: StreamFn;
  next: () => ReturnType<StreamFn>;
  release: (final: AssistantMessage) => void;
} {
  let release: (final: AssistantMessage) => void = () => undefined;
  const gate = new Promise<AssistantMessage>((resolve) => {
    release = resolve;
  });
  const next = () => {
    const stream = createAssistantMessageEventStream();
    void gate.then((final) => {
      stream.push({ type: 'start', partial: message('') });
      stream.push({ type: 'done', reason: 'stop', message: final });
    });
    return stream;
  };
  const streamFn: StreamFn = () => next();
  return { streamFn, next, release };
}

/** 和直写桥同形状的回执。 */
function taskReply(
  sent: TaskCommand,
  reply: { ok: boolean; error: string } = { ok: true, error: '' },
  extra: Record<string, unknown> = {},
): unknown {
  return {
    states: {
      'task-board/state': {
        state: {
          center: {
            lastResult: {
              requestId: sent.payload.requestId,
              action: sent.payload.action,
              ok: reply.ok,
              error: reply.error,
              ...extra,
            },
          },
        },
      },
    },
  };
}

/** 假的 git：交回就按没改动交，别去读真仓库。 */
function fakeGit(): (args: string[]) => Promise<string | undefined> {
  return () => Promise.resolve(undefined);
}

/** 手动心跳计时器：tick 一下就是过了 intervalMs；clear 只标记不清回调，好让在飞跳过能再触发。 */
function manualTicker() {
  let tick: () => void = () => undefined;
  let intervalMs = 0;
  let arms = 0;
  const setIntervalFn = ((fn: () => void, ms: number) => {
    arms += 1;
    tick = fn;
    intervalMs = ms;
    return { unref: () => undefined } as unknown as ReturnType<typeof setInterval>;
  }) as typeof globalThis.setInterval;
  const clearIntervalFn = (() => {
    // 只标记，不清 tick：在飞时再 tick 还要能触发回调，验证跳过逻辑。
  }) as typeof globalThis.clearInterval;
  return {
    setIntervalFn,
    clearIntervalFn,
    tick: () => tick(),
    intervalMs: () => intervalMs,
    arms: () => arms,
  };
}

async function waitFor(check: () => boolean, ms = 2_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('等太久了');
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
}

/** 定时心跳：去掉每次模型请求开始那条带 activity 的动静。 */
function scheduledBeats(calls: readonly TaskCommand[]): TaskCommand[] {
  return calls.filter(
    (call) => call.payload.action === 'heartbeat' && call.payload.input?.['activity'] !== true,
  );
}

describe('风成员会话心跳：在飞跳过、失败退避、预警只补发一次', () => {
  const made: string[] = [];
  afterEach(() => {
    for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
  const sessionsDir = (): string => {
    const dir = mkdtempSync(join(tmpdir(), 'feng-heartbeat-sessions-'));
    made.push(dir);
    return dir;
  };

  it('上一条心跳还没回就不发下一条：在飞时再 tick 不叠发', async () => {
    const calls: TaskCommand[] = [];
    let heartbeatResolve: ((value: unknown) => void) | undefined;
    const bridge = {
      sendCommand(command: unknown): Promise<unknown> {
        const sent = command as TaskCommand;
        calls.push(sent);
        // 定时心跳回执挂起，模拟任务中心变慢、这条心跳迟迟没回；activity 心跳照常立即回。
        if (sent.payload.action === 'heartbeat' && sent.payload.input?.['activity'] !== true) {
          return new Promise((resolve) => {
            heartbeatResolve = resolve;
          });
        }
        return Promise.resolve(taskReply(sent));
      },
    };
    const ticker = manualTicker();
    const gated = gatedStream();
    const running = runCli(
      { task: '改一行', taskId: 't-hb', who: '风' },
      {
        settings,
        streamFn: gated.streamFn,
        sessionsDir: sessionsDir(),
        log: () => undefined,
        taskBridge: bridge,
        gitRun: fakeGit(),
        setIntervalFn: ticker.setIntervalFn,
        clearIntervalFn: ticker.clearIntervalFn,
      },
    );

    // 等开工、心跳排上。
    await waitFor(() => calls.some((call) => call.payload.action === 'startBySelf'));
    await waitFor(() => ticker.intervalMs() === 30_000);

    // 第一拍：发出一条心跳，回执挂起（在飞）。
    ticker.tick();
    await waitFor(() => scheduledBeats(calls).length === 1);

    // 在飞时再 tick：上一条没回，不该叠发。
    ticker.tick();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(scheduledBeats(calls)).toHaveLength(1);

    // 放行回执：等自调度重排（第二次 setInterval），下一拍照常再发一条。
    const beat = scheduledBeats(calls)[0]!;
    heartbeatResolve?.(taskReply(beat));
    await waitFor(() => ticker.arms() >= 2);
    ticker.tick();
    await waitFor(() => scheduledBeats(calls).length === 2);

    gated.release(replyOf('状态：做完'));
    expect(await running).toBe(0);
  });

  it('连续发不出去按 30/60/120 秒退避，成功一次就恢复 30 秒', async () => {
    const calls: TaskCommand[] = [];
    const lines: string[] = [];
    let heartbeatFails = true;
    const bridge = {
      sendCommand(command: unknown): Promise<unknown> {
        const sent = command as TaskCommand;
        calls.push(sent);
        // 定时心跳发不出去（桥抛错）；activity 心跳照常成功。
        if (
          sent.payload.action === 'heartbeat' &&
          sent.payload.input?.['activity'] !== true &&
          heartbeatFails
        ) {
          return Promise.reject(new Error('管道断了'));
        }
        return Promise.resolve(taskReply(sent));
      },
    };
    const ticker = manualTicker();
    const gated = gatedStream();
    const running = runCli(
      { task: '改一行', taskId: 't-hb', who: '风' },
      {
        settings,
        streamFn: gated.streamFn,
        sessionsDir: sessionsDir(),
        log: (line) => lines.push(line),
        taskBridge: bridge,
        gitRun: fakeGit(),
        setIntervalFn: ticker.setIntervalFn,
        clearIntervalFn: ticker.clearIntervalFn,
      },
    );

    const failedBeats = (): number =>
      lines.filter((line) => line.includes('"action":"heartbeat"') && line.includes('"ok":false'))
        .length;

    await waitFor(() => calls.some((call) => call.payload.action === 'startBySelf'));
    await waitFor(() => ticker.intervalMs() === 30_000);

    // 第 1 次失败：退避 30 秒。
    ticker.tick();
    await waitFor(() => failedBeats() === 1);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(ticker.intervalMs()).toBe(30_000);
    // 第 2 次失败：退避 60 秒。
    ticker.tick();
    await waitFor(() => failedBeats() === 2);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(ticker.intervalMs()).toBe(60_000);
    // 第 3 次失败：退避 120 秒。
    ticker.tick();
    await waitFor(() => failedBeats() === 3);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(ticker.intervalMs()).toBe(120_000);
    // 第 4 次失败：仍封顶 120 秒。
    ticker.tick();
    await waitFor(() => failedBeats() === 4);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(ticker.intervalMs()).toBe(120_000);

    // 恢复成功：清零退避，回到 30 秒。
    heartbeatFails = false;
    ticker.tick();
    await waitFor(() => ticker.intervalMs() === 30_000);

    gated.release(replyOf('状态：做完'));
    expect(await running).toBe(0);
  });

  it('有预警时只立刻补发一条，不改成 5 秒一跳', async () => {
    const calls: TaskCommand[] = [];
    const bridge = {
      sendCommand(command: unknown): Promise<unknown> {
        const sent = command as TaskCommand;
        calls.push(sent);
        return Promise.resolve(taskReply(sent));
      },
    };
    const ticker = manualTicker();
    // 第一炮一个事件都不给：触发看门狗首包重试预警；之后挂起，好观察预警后的心跳节奏。
    let turns = 0;
    const gated = gatedStream();
    const streamFn: StreamFn = () => {
      turns += 1;
      if (turns === 1) return createAssistantMessageEventStream();
      return gated.next();
    };
    const running = runCli(
      { task: '改一行', taskId: 't-hb', who: '风' },
      {
        settings,
        streamFn,
        sessionsDir: sessionsDir(),
        log: () => undefined,
        taskBridge: bridge,
        gitRun: fakeGit(),
        setIntervalFn: ticker.setIntervalFn,
        clearIntervalFn: ticker.clearIntervalFn,
        timeoutMs: 10,
      },
    );

    // 等预警上报任务中心。
    await waitFor(() => calls.some((call) => call.payload.action === 'watchAlert'));
    // 预警开始：立刻补发一条心跳。
    await waitFor(() => scheduledBeats(calls).length === 1);
    // 不改成 5 秒一跳：节奏仍是 30 秒。
    expect(ticker.intervalMs()).toBe(30_000);

    // 补发之后照 30 秒：再过一拍只多发一条，不是 5 秒一跳的一串。
    const before = scheduledBeats(calls).length;
    ticker.tick();
    await waitFor(() => scheduledBeats(calls).length === before + 1);
    expect(ticker.intervalMs()).toBe(30_000);

    gated.release(replyOf('状态：做完'));
    expect(await running).toBe(0);
  });
});
