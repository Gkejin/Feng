import { describe, expect, it } from 'vitest';

const dispatchUrl = new URL('../../plugins/dispatch/server/index.mjs', import.meta.url).href;
const { default: applyDispatch } = (await import(dispatchUrl)) as {
  default: (ctx: unknown, resources: unknown) => Promise<unknown>;
};

const COMMAND_EVENT = 'dispatch/command';
const STATE_EVENT = 'dispatch/state';
const NOTICE_EVENT = 'dispatch/notice';
const APPROVAL_EVENT = 'approvals/command';
const READ_ONLY_EVENT = 'acp/read-only';

type Listener = (payload: Record<string, unknown>) => void | Promise<void>;

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

async function harness() {
  const listeners = new Map<string, Listener[]>();
  const events: { event: string; payload: Record<string, unknown> }[] = [];
  const ctx: Record<string, unknown> = {
    emit(event: string, payload: Record<string, unknown>) {
      events.push({ event, payload });
      for (const handler of [...(listeners.get(event) ?? [])]) void handler(payload);
    },
    on(event: string, handler: Listener) {
      const current = [...(listeners.get(event) ?? []), handler];
      listeners.set(event, current);
      return () =>
        listeners.set(
          event,
          current.filter((item) => item !== handler),
        );
    },
    effect(run: () => (() => void) | void) {
      run();
      return () => undefined;
    },
    'settings:service': { all: () => ({ values: {} }) },
  };
  await applyDispatch(ctx, {
    dataDir: '/data/dispatch',
    pluginDir: '/plugins/dispatch',
    timer: { setInterval: () => ({ dispose: () => undefined }) },
  });
  return {
    events,
    async command(op: string, payload: Record<string, unknown> = {}) {
      for (const handler of [...(listeners.get(COMMAND_EVENT) ?? [])]) {
        await handler({ op, ...payload });
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    },
    async readOnly(payload: Record<string, unknown>) {
      for (const handler of [...(listeners.get(READ_ONLY_EVENT) ?? [])]) {
        await handler(payload);
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    },
    async emit(event: string, payload: Record<string, unknown>) {
      for (const handler of [...(listeners.get(event) ?? [])]) await handler(payload);
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    },
    state() {
      const states = events.filter((item) => item.event === STATE_EVENT);
      const state = states[states.length - 1]?.payload['state'];
      return record(state);
    },
    operations() {
      return events
        .filter((event) => event.event === STATE_EVENT)
        .map((event) => record(event.payload['state'])['operations'])
        .filter(Array.isArray)
        .flat() as Record<string, unknown>[];
    },
    approvals() {
      return events.filter(
        (event) => event.event === APPROVAL_EVENT && event.payload['op'] === 'enqueue',
      );
    },
    notices() {
      return events
        .filter((event) => event.event === NOTICE_EVENT)
        .map((event) => {
          const message = event.payload['message'];
          return typeof message === 'string' ? message : '';
        });
    },
  };
}

describe('U18c 派活命令只读判读', () => {
  it('R1/R2 白名单内的写参数一律判写并出签条', async () => {
    const h = await harness();
    await h.command('setReadOnly', { value: true });
    await h.readOnly({
      type: READ_ONLY_EVENT,
      pluginId: 'acp-driver',
      enabled: true,
      pending: false,
      announce: false,
      stoppedMembers: [],
      modeFailures: [],
    });
    const commands = [
      'find . -delete',
      'find . -exec rm {} +',
      'git diff --output=f.txt --stat',
      'git log -o out.txt',
      'sed -n 1w out.txt',
    ];
    for (const command of commands) {
      await h.command('operation', {
        kind: 'read',
        command,
        sessionId: 's-readonly',
        taskId: 'r1-r2',
      });
    }
    expect(h.approvals()).toHaveLength(commands.length);
    expect(
      h
        .operations()
        .slice(-commands.length)
        .map((item) => item['kind']),
    ).toEqual(commands.map(() => 'write'));
  });

  it('R3 PowerShell 只读命令与纯只读管道按段放行', async () => {
    const h = await harness();
    await h.command('setReadOnly', { value: true });
    await h.readOnly({
      type: READ_ONLY_EVENT,
      pluginId: 'acp-driver',
      enabled: true,
      pending: false,
      announce: false,
      stoppedMembers: [],
      modeFailures: [],
    });
    const commands = [
      'Get-Content note.txt',
      'Get-ChildItem -Recurse',
      'Select-String needle note.txt',
      'Test-Path note.txt',
      'git log | head',
      'git log | tail -5',
      'git log | wc -l',
      'git log | sort',
      'Get-Content note.txt | Select-String needle',
      'find . -name *.ts -maxdepth 2',
    ];
    for (const command of commands) {
      await h.command('operation', {
        kind: 'read',
        command,
        sessionId: 's-readonly',
        taskId: 'r3',
      });
    }
    expect(h.approvals()).toHaveLength(0);
    expect(
      h
        .operations()
        .slice(-commands.length)
        .map((item) => item['kind']),
    ).toEqual(commands.map(() => 'read'));
  });

  it('允许改文件提示时长、期间件数和明细', async () => {
    const h = await harness();
    await h.readOnly({ enabled: true, announce: false });
    await h.emit('approvals/state', {
      state: {
        queue: [
          {
            approvalId: 'ap-1',
            taskId: 't-1',
            command: 'u18-write:报告',
            status: 'pending',
            readOnly: true,
          },
        ],
      },
    });
    await h.emit('approvals/read-only-exited', { remaining: 1 });
    const notice = h.events.filter((event) => event.event === NOTICE_EVENT).at(-1);
    expect(notice?.payload['message']).toContain('已允许改文件，之前禁止了不到 1 分钟');
    expect(notice?.payload['message']).toContain('期间来了 1 件事');
    expect(notice?.payload['message']).toContain('还有 1 条在等你批');
    expect(notice?.payload['details']).toEqual(['u18-write:报告']);
  });

  it('只读恢复消息里期间件数为 0 时不写那半句', async () => {
    const h = await harness();
    await h.readOnly({ enabled: true, announce: false });
    await h.emit('approvals/read-only-exited', { remaining: 0 });
    const notice = h.events.filter((event) => event.event === NOTICE_EVENT).at(-1);
    expect(notice?.payload['message']).toBe('已允许改文件，之前禁止了不到 1 分钟。');
    expect(notice?.payload['details']).toBeUndefined();
  });

  it('R4 相同只读状态重复到达只提示一次', async () => {
    const h = await harness();
    const event = {
      type: READ_ONLY_EVENT,
      pluginId: 'acp-driver',
      enabled: true,
      pending: false,
      announce: true,
      stoppedMembers: ['假成员（M5）'],
      modeFailures: [],
    };
    await h.readOnly(event);
    await h.readOnly(event);
    expect(h.notices().filter((message) => message.includes('已禁止改文件；'))).toEqual([
      '已禁止改文件；这几个成员没法禁止，已停：假成员（M5）',
    ]);
  });

  it('R6 真排队才发已排队提示并置位状态', async () => {
    const h = await harness();
    await h.readOnly({
      type: READ_ONLY_EVENT,
      pluginId: 'acp-driver',
      enabled: false,
      pending: true,
      announce: true,
      stoppedMembers: [],
      modeFailures: [],
    });
    expect(h.notices()).toContain('已排队，恢复后生效');
    expect(h.state()['readOnlyPending']).toBe(true);
  });
});
