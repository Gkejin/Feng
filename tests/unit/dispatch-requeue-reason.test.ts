import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createCenterService } from '../../plugins/task-board/center-service.mjs';

const dispatchUrl = new URL('../../plugins/dispatch/server/index.mjs', import.meta.url).href;
const { default: applyDispatch } = (await import(dispatchUrl)) as {
  default: (ctx: unknown, resources: unknown) => Promise<unknown>;
};

const COMMAND_EVENT = 'dispatch/command';
const ATTENTION_EVENT = 'member/attention';
const ACP_COMMAND_EVENT = 'acp/command';
const STATE_EVENT = 'dispatch/state';

type Listener = (payload: Record<string, unknown>) => void | Promise<void>;
interface CenterTask {
  readonly id: string;
  readonly status: string;
  readonly claim: Record<string, unknown> | null;
  readonly failures: readonly { readonly kind: string; readonly message: string }[];
}
interface Harness {
  dispatch(payload: Record<string, unknown>): Promise<void>;
  emit(event: string, payload: Record<string, unknown>): Promise<void>;
  task(id: string): CenterTask | undefined;
  failure(): Record<string, unknown> | undefined;
  logs(): string[];
  acpCommands(): Record<string, unknown>[];
  close(): Promise<void>;
}

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function makeHarness(): Promise<Harness> {
  const dir = mkdtempSync(join(tmpdir(), 'feng-requeue-reason-'));
  made.push(dir);
  const listeners = new Map<string, Listener[]>();
  const states: Record<string, unknown>[] = [];
  const logs: string[] = [];
  const acpCommands: Record<string, unknown>[] = [];
  const center = createCenterService({ now: () => 1_000 });
  const ctx: Record<string, unknown> = {
    emit(event: string, payload: Record<string, unknown>): void {
      if (event === STATE_EVENT) states.push(payload['state'] as Record<string, unknown>);
      if (event === 'plugin/log') {
        const message = payload['message'];
        logs.push(typeof message === 'string' ? message : '');
      }
      if (event === ACP_COMMAND_EVENT) acpCommands.push(payload);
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
    async dispatch(payload) {
      for (const handler of [...(listeners.get(COMMAND_EVENT) ?? [])]) {
        await handler({ op: 'dispatch', ...payload });
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    },
    async emit(event, payload) {
      for (const handler of [...(listeners.get(event) ?? [])]) await handler(payload);
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    },
    task(id) {
      return (center.view().tasks as unknown as CenterTask[]).find((item) => item.id === id);
    },
    failure() {
      const latest = states[states.length - 1];
      const rows = Array.isArray(latest?.['dispatchFailures'])
        ? (latest['dispatchFailures'] as Record<string, unknown>[])
        : [];
      return rows[0];
    },
    logs: () => logs,
    acpCommands: () => acpCommands,
    close: async () => {
      if (typeof dispose === 'function') await (dispose as () => Promise<void>)();
    },
  };
}

describe('派给 Antigravity 起不来：放回队里要写原因、记日志、杀掉起来的进程', () => {
  it('ACP 会话建不起来：派活失败带原因，中心记 cannot_start，日志留痕，并发出 kill-parent', async () => {
    const harness = await makeHarness();
    const taskId = 'mcp-26548-1796882496364';
    const sessionId = 'm9-' + taskId;
    // 临时数据目录 + 假 ACP 关注事件：不真起 Antigravity、不花额度。
    await harness.dispatch({
      taskId,
      sessionId,
      memberId: 'antigravity',
      title: '只读挑刺',
      text: '只读挑刺，不改文件',
      readOnly: true,
      verify: '看回复',
    });
    expect(harness.task(taskId)?.status).toBe('claimed');

    const body = 'ACP 会话建不起来：agi acp 握手没有回 initialize';
    await harness.emit(ATTENTION_EVENT, {
      type: ATTENTION_EVENT,
      pluginId: 'acp-driver',
      memberId: 'antigravity',
      sessionId,
      round: 0,
      reason: 'aborted',
      title: 'ACP 命令失败',
      body,
      taskComplete: false,
    });

    expect(harness.task(taskId)?.status).toBe('open');
    expect(harness.task(taskId)?.claim).toBeNull();
    expect(String(harness.failure()?.['reason'])).toContain(body);
    const centerFailures = harness.task(taskId)?.failures ?? [];
    expect(centerFailures.length).toBe(1);
    expect(centerFailures[0]?.kind).toBe('cannot_start');
    expect(centerFailures[0]?.message).toContain(body);
    expect(harness.logs().some((line) => line.includes(sessionId) && line.includes(body))).toBe(
      true,
    );
    expect(
      harness
        .acpCommands()
        .some((command) => command['op'] === 'kill-parent' && command['sessionId'] === sessionId),
    ).toBe(true);
    await harness.close();
  });
});
