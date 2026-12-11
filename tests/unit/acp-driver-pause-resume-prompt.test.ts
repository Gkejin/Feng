import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AcpDriverContext, AcpDriverResources } from '../../plugins/acp-driver/driver.mjs';
import applyAcp from '../../plugins/acp-driver/server/index.mjs';
import { createCenterService } from '../../plugins/task-board/center-service.mjs';

const dispatchUrl = new URL('../../plugins/dispatch/server/index.mjs', import.meta.url).href;
const { default: applyDispatch } = (await import(dispatchUrl)) as {
  default: (ctx: unknown, resources: unknown) => Promise<unknown>;
};

const ACP_COMMAND_EVENT = 'acp/command';
const ATTENTION_EVENT = 'member/attention';

type Listener = (payload: Record<string, unknown>) => void | Promise<void>;

interface AcpHarness {
  emitCommand(op: string, payload?: Record<string, unknown>): Promise<void>;
  emit(event: string, payload: Record<string, unknown>): void;
  attention(): Record<string, unknown>[];
  prompts(): string[];
  spawnCount(): number;
  close(): Promise<void>;
}

interface AcpHarnessOptions {
  /** 起进程就失败：模拟成员起不来。 */
  spawnFails?: boolean;
  /** 这条 ACP 方法写不进成员进程：模拟中途某条命令报错。 */
  throwOnMethod?: string;
}

/** 假成员作业：起会话只回 initialize / session/new，发话只记正文，不真起进程、不花额度。 */
async function makeAcpHarness(options: AcpHarnessOptions = {}): Promise<AcpHarness> {
  const listeners = new Map<string, Listener[]>();
  const prompts: string[] = [];
  const attentionEvents: Record<string, unknown>[] = [];
  let spawned = 0;
  const ctx = {
    emit(event: string, payload: Record<string, unknown>): void {
      if (event === ATTENTION_EVENT) attentionEvents.push(payload);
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
  };
  function makeJob() {
    const stdoutListeners = new Set<(chunk: unknown) => void>();
    const stdout = {
      setEncoding(): void {
        // 测试里的 data 已经是字符串，不需要转码。
      },
      on(event: string, listener: (chunk: unknown) => void): void {
        if (event === 'data') stdoutListeners.add(listener);
      },
    };
    const stdin = {
      write(text: string): boolean {
        const message = JSON.parse(text) as {
          id?: number;
          method?: string;
          params?: { prompt?: { text?: string }[] };
        };
        if (options.throwOnMethod !== undefined && message.method === options.throwOnMethod) {
          throw new Error(`写不进成员进程：${message.method}`);
        }
        queueMicrotask(() => {
          if (typeof message.id !== 'number' || typeof message.method !== 'string') return;
          let result: Record<string, unknown> = {};
          if (message.method === 'initialize') {
            result = { protocolVersion: 2 };
          } else if (
            message.method === 'session/new' ||
            message.method === 'session/resume' ||
            message.method === 'session/load'
          ) {
            result = { sessionId: 'acp-1', configOptions: [] };
          } else if (message.method === 'session/prompt') {
            prompts.push(String(message.params?.prompt?.[0]?.text ?? ''));
            result = { stopReason: 'end_turn' };
          }
          const line = `${JSON.stringify({ jsonrpc: '2.0', id: message.id, result })}\n`;
          for (const listener of stdoutListeners) listener(line);
        });
        return true;
      },
    };
    return { stdin, stdout, dispose: () => Promise.resolve(), killParent: () => undefined };
  }
  const resources = {
    dataDir: tmpdir(),
    job: {
      spawn: () => {
        spawned += 1;
        if (options.spawnFails === true) {
          return Promise.reject(new Error('spawn agy ENOENT'));
        }
        return Promise.resolve(makeJob());
      },
    },
  } as unknown as AcpDriverResources;
  const dispose = await applyAcp(ctx as unknown as AcpDriverContext, resources);
  return {
    emit(event: string, payload: Record<string, unknown>): void {
      if (event === ATTENTION_EVENT) attentionEvents.push(payload);
      for (const handler of [...(listeners.get(event) ?? [])]) void handler(payload);
    },
    attention: () => attentionEvents,
    async emitCommand(op, payload = {}) {
      for (const handler of [...(listeners.get(ACP_COMMAND_EVENT) ?? [])]) {
        await handler({
          type: ACP_COMMAND_EVENT,
          pluginId: 'dispatch',
          targetPluginId: 'acp-driver',
          ...payload,
          op,
        });
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    },
    prompts: () => prompts,
    spawnCount: () => spawned,
    close: async () => {
      if (typeof dispose === 'function') await dispose();
    },
  };
}

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** 派活这一侧：只收 ACP 命令，验它在放回队里时发出带专门原因的 mark-failed-start。 */
async function makeDispatchHarness() {
  const dir = mkdtempSync(join(tmpdir(), 'feng-pause-dispatch-'));
  made.push(dir);
  const listeners = new Map<string, Listener[]>();
  const acpCommands: Record<string, unknown>[] = [];
  const attentionEvents: Record<string, unknown>[] = [];
  const center = createCenterService({ now: () => 1_000 });
  const ctx: Record<string, unknown> = {
    emit(event: string, payload: Record<string, unknown>): void {
      if (event === ACP_COMMAND_EVENT) acpCommands.push(payload);
      if (event === ATTENTION_EVENT) attentionEvents.push(payload);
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
    'settings:service': { all: () => ({ values: {} as Record<string, unknown> }) },
    'task-board:center': center,
  };
  const resources = {
    dataDir: dir,
    pluginDir: join(dir, 'plugins'),
    sessionProbeTimeoutMs: 60 * 60_000,
    timer: {
      setInterval: () => ({ dispose: () => undefined }),
      setTimeout: () => ({ dispose: () => undefined }),
    },
  };
  const dispose = await applyDispatch(ctx, resources);
  return {
    acpCommands: () => acpCommands,
    attention: () => attentionEvents,
    async dispatch(payload: Record<string, unknown>) {
      for (const handler of [...(listeners.get('dispatch/command') ?? [])]) {
        await handler({ op: 'dispatch', ...payload });
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    },
    async emit(event: string, payload: Record<string, unknown>) {
      for (const handler of [...(listeners.get(event) ?? [])]) await handler(payload);
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    },
    close: async () => {
      if (typeof dispose === 'function') await (dispose as () => Promise<void>)();
    },
  };
}

describe('暂停打断后恢复发话不被吞，起会话失败照旧挡空转', () => {
  it('单成员暂停打断的一轮，恢复后再发一句能送到', async () => {
    const h = await makeAcpHarness();
    await h.emitCommand('start', { memberId: 'a', sessionId: 's-pause' });
    expect(h.spawnCount()).toBe(1);

    // 暂停打断会发 reason=aborted 的「成员已暂停」，这条绝不能被当成起会话失败记下。
    await h.emitCommand('pause-member', { memberId: 'a' });
    expect(
      h
        .attention()
        .some((item) => item['reason'] === 'aborted' && String(item['title']).includes('暂停')),
    ).toBe(true);

    await h.emitCommand('resume-member', { memberId: 'a' });
    await h.emitCommand('prompt', { memberId: 'a', sessionId: 's-pause', text: '恢复后这句' });
    expect(h.prompts()).toContain('恢复后这句');
    await h.close();
  });

  it('派活确认起会话失败后，后续 prompt 被挡住、不拉起空转进程', async () => {
    const h = await makeAcpHarness();
    // 派活放回队里时发来的专门信号：不是 aborted，也不是暂停那条 attention。
    await h.emitCommand('mark-failed-start', {
      sessionId: 's-fail',
      memberId: 'a',
      reason: 'cannot_start',
    });
    await h.emitCommand('prompt', { memberId: 'a', sessionId: 's-fail', text: '排队这句' });
    expect(h.spawnCount()).toBe(0);
    expect(h.prompts()).toEqual([]);
    await h.close();
  });

  it('驱动自己播报的 ACP 命令失败也挡住后续 prompt，暂停那条 aborted 不挡', async () => {
    const h = await makeAcpHarness();
    h.emit(ATTENTION_EVENT, {
      type: ATTENTION_EVENT,
      pluginId: 'acp-driver',
      memberId: 'a',
      sessionId: 's-driver-fail',
      round: 0,
      // 驱动播报时写明是 start 那一步失败：只有这种才挡住后面排队的 prompt。
      op: 'start',
      startFailed: true,
      reason: 'aborted',
      title: 'ACP 命令失败',
      body: 'spawn agy ENOENT',
      taskComplete: false,
    });
    await h.emitCommand('prompt', {
      memberId: 'a',
      sessionId: 's-driver-fail',
      text: '起不来别空转',
    });
    expect(h.spawnCount()).toBe(0);
    expect(h.prompts()).toEqual([]);

    // 另一条会话只是被用户叫停：恢复后仍能把排队的话送出去。
    await h.emitCommand('start', { memberId: 'a', sessionId: 's-cancel' });
    h.emit(ATTENTION_EVENT, {
      type: ATTENTION_EVENT,
      pluginId: 'acp-driver',
      memberId: 'a',
      sessionId: 's-cancel',
      round: 1,
      reason: 'aborted',
      title: '成员已停下',
      body: '这一轮已请求停止。',
      taskComplete: false,
    });
    await h.emitCommand('prompt', { memberId: 'a', sessionId: 's-cancel', text: '继续这句' });
    expect(h.prompts()).toContain('继续这句');
    await h.close();
  });

  it('中途一条非 start 命令（取消）报错后，这条会话后面的话照样送到', async () => {
    const h = await makeAcpHarness({ throwOnMethod: 'session/cancel' });
    await h.emitCommand('start', { memberId: 'a', sessionId: 's-mid' });
    expect(h.spawnCount()).toBe(1);

    // 取消时写不进成员进程：驱动兜底播报「ACP 命令失败」，但这不是起会话失败。
    await h.emitCommand('cancel', { memberId: 'a', sessionId: 's-mid' });
    const failure = h
      .attention()
      .find((item) => item['sessionId'] === 's-mid' && item['title'] === 'ACP 命令失败');
    expect(failure?.['op']).toBe('cancel');
    expect(failure?.['startFailed']).toBe(false);

    await h.emitCommand('prompt', { memberId: 'a', sessionId: 's-mid', text: '取消失败后这句' });
    expect(h.prompts()).toContain('取消失败后这句');
    // 会话还在，不该为这条话另起进程。
    expect(h.spawnCount()).toBe(1);
    await h.close();
  });

  it('start 失败后排队的 prompt 照旧不拉起空转进程', async () => {
    const h = await makeAcpHarness({ spawnFails: true });
    await h.emitCommand('start', { memberId: 'a', sessionId: 's-start-fail' });
    expect(h.spawnCount()).toBe(1);
    const failure = h
      .attention()
      .find((item) => item['sessionId'] === 's-start-fail' && item['title'] === 'ACP 命令失败');
    expect(failure?.['op']).toBe('start');
    expect(failure?.['startFailed']).toBe(true);

    await h.emitCommand('prompt', { memberId: 'a', sessionId: 's-start-fail', text: '排队这句' });
    expect(h.prompts()).toEqual([]);
    // 没起来就不再为排队的话重起一条空转进程。
    expect(h.spawnCount()).toBe(1);
    await h.close();
  });

  it('关掉没起来的会话后，再带同一编号发话照常送到', async () => {
    const h = await makeAcpHarness();
    await h.emitCommand('mark-failed-start', {
      sessionId: 's-closed',
      memberId: 'a',
      reason: 'cannot_start',
    });
    await h.emitCommand('prompt', { memberId: 'a', sessionId: 's-closed', text: '被挡住这句' });
    expect(h.prompts()).toEqual([]);

    await h.emitCommand('close', { memberId: 'a', sessionId: 's-closed' });
    await h.emitCommand('prompt', { memberId: 'a', sessionId: 's-closed', text: '关掉后重来这句' });
    expect(h.prompts()).toContain('关掉后重来这句');
    await h.close();
  });

  it('派活只在起会话失败（放回队里）时发 mark-failed-start，叫停不发', async () => {
    const h = await makeDispatchHarness();
    const sessionId = 's-dispatch-fail';
    await h.dispatch({
      taskId: 't-fail',
      sessionId,
      memberId: 'antigravity',
      title: '只读挑刺',
      text: '只读挑刺',
    });
    const startFailed = (target: string) => ({
      type: ATTENTION_EVENT,
      pluginId: 'acp-driver',
      memberId: 'antigravity',
      sessionId: target,
      round: 0,
      reason: 'aborted',
      title: 'ACP 命令失败',
      body: 'spawn agy ENOENT',
      taskComplete: false,
    });
    await h.emit(ATTENTION_EVENT, startFailed(sessionId));
    expect(
      h
        .acpCommands()
        .some(
          (cmd) =>
            cmd['op'] === 'mark-failed-start' &&
            cmd['sessionId'] === sessionId &&
            cmd['reason'] === 'cannot_start',
        ),
    ).toBe(true);

    // 叫停一条真跑起来的会话也发 aborted，但不能被当成起会话失败报信号。
    await h.emit(ATTENTION_EVENT, {
      type: ATTENTION_EVENT,
      pluginId: 'acp-driver',
      memberId: 'antigravity',
      sessionId: 's-running',
      round: 1,
      reason: 'aborted',
      title: '成员已停下',
      body: '这一轮已请求停止。',
      taskComplete: false,
    });
    expect(
      h
        .acpCommands()
        .some((cmd) => cmd['op'] === 'mark-failed-start' && cmd['sessionId'] === 's-running'),
    ).toBe(false);
    // 派活只认自己的在跑表：别人的 ACP 命令失败不替它收口，也不报 mark-failed-start。
    await h.emit(ATTENTION_EVENT, startFailed('s-stopped'));
    expect(h.attention().find((item) => item['sessionId'] === 's-stopped')).toBeUndefined();
    expect(
      h
        .acpCommands()
        .some((cmd) => cmd['op'] === 'mark-failed-start' && cmd['sessionId'] === 's-other'),
    ).toBe(false);
    await h.close();
  });
});
