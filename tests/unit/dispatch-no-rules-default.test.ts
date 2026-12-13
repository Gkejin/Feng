// 覆盖：plugins/dispatch 派活规则服务不可用又没点名时默认派给风并发提醒
import { describe, expect, it, vi } from 'vitest';
import { createCenterService } from '../../plugins/task-board/center-service.mjs';

const dispatchUrl = new URL('../../plugins/dispatch/server/index.mjs', import.meta.url).href;
const { default: applyDispatch } = (await import(dispatchUrl)) as {
  default: (ctx: unknown, resources: unknown) => Promise<unknown>;
};

const COMMAND_EVENT = 'dispatch/command';
const ACP_COMMAND_EVENT = 'acp/command';
const NOTICE_EVENT = 'dispatch/notice';

type Listener = (payload: Record<string, unknown>) => void | Promise<void>;

interface Harness {
  dispatch(payload: Record<string, unknown>): Promise<void>;
  waitCommand(op: string): Promise<void>;
  commands(): Record<string, unknown>[];
  notices(): Record<string, unknown>[];
}

/** 派活规则服务取不到：ctx 里没有 dispatch-rules:service，也没有 reflect。 */
async function makeHarness(): Promise<Harness> {
  const listeners = new Map<string, Listener[]>();
  const commands: Record<string, unknown>[] = [];
  const notices: Record<string, unknown>[] = [];
  const center = createCenterService({ now: () => 1_000 });
  const ctx: Record<string, unknown> = {
    emit(event: string, payload: Record<string, unknown>): void {
      if (event === ACP_COMMAND_EVENT) commands.push(payload);
      if (event === NOTICE_EVENT) notices.push(payload);
      for (const handler of [...(listeners.get(event) ?? [])]) {
        void handler(payload);
      }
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
    'member-registry:registry': {
      get: () => undefined,
      list: () => [],
      register: () => undefined,
    },
  };
  const resources = {
    dataDir: '/data/dispatch',
    pluginDir: '/plugins/dispatch',
    timer: {
      setInterval() {
        return { dispose: () => undefined };
      },
      setTimeout() {
        return { dispose: () => undefined };
      },
    },
  };
  await applyDispatch(ctx, resources);
  return {
    async dispatch(payload) {
      for (const handler of [...(listeners.get(COMMAND_EVENT) ?? [])]) {
        await handler({ op: 'dispatch', ...payload });
      }
    },
    async waitCommand(op) {
      await vi.waitFor(() => {
        expect(commands.some((item) => item['op'] === op)).toBe(true);
      });
    },
    commands() {
      return commands;
    },
    notices() {
      return notices;
    },
  };
}

describe('派活规则取不到又没点名：默认派给风', () => {
  it('起会话的成员是风，并提醒照默认派给风', async () => {
    const harness = await makeHarness();
    const pending = harness.dispatch({
      taskId: 'no-rules-feng',
      sessionId: 'no-rules-feng',
      title: '整理派活缺省',
      text: '把没点名时的缺省成员改一下',
    });
    await harness.waitCommand('start');
    await pending;

    const start = harness.commands().find((item) => item['op'] === 'start');
    expect(start?.['memberId']).toBe('feng');
    expect(
      harness
        .notices()
        .some((item) => item['message'] === '派活规则没开，这件没点名，照默认派给风'),
    ).toBe(true);
  });

  it('点名了照点名派，不落到缺省上', async () => {
    const harness = await makeHarness();
    const pending = harness.dispatch({
      taskId: 'no-rules-named',
      sessionId: 'no-rules-named',
      memberId: 'codex',
      title: '整理派活点名',
      text: '把这件派给点名的成员',
    });
    await harness.waitCommand('start');
    await pending;

    const start = harness.commands().find((item) => item['op'] === 'start');
    expect(start?.['memberId']).toBe('codex');
    expect(
      harness
        .notices()
        .some((item) => item['message'] === '派活规则没开，这件没点名，照默认派给风'),
    ).toBe(false);
  });
});
