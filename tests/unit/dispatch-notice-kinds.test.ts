import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DISPATCH_NOTICE_KINDS,
  TASK_MCP_PUSH_DISPATCH_NOTICE,
  parseDispatchEvent,
  parseTaskMcpDispatchNoticePayload,
  sharedTaskMcpPushHub,
  taskMcpPipeName,
} from '../../packages/contracts/src/index';
import { startTaskMcpPipe } from '../../apps/base/src/task-mcp-pipe';
import { createCenterService } from '../../plugins/task-board/center-service.mjs';

const DISPATCH_DIR = join(__dirname, '..', '..', 'plugins', 'dispatch');

/** 派活插件源码里所有 emitNotice('种类', …) 的种类。 */
function emittedKinds(): string[] {
  const kinds = new Set<string>();
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (/\.m?js$/u.test(entry.name)) {
        const text = readFileSync(path, 'utf8');
        for (const match of text.matchAll(/emitNotice\(\s*'([a-z_]+)'/gu)) kinds.add(match[1]!);
      }
    }
  };
  walk(DISPATCH_DIR);
  return [...kinds].sort();
}

/**
 * 插件已经在用、契约那张表还没登记的种类：登记在这，写明该加在哪一行。
 * 界面上的提示要等契约加上才收得到（表外的种类在壳里被丢掉），所以这份名单只留空着等补的。
 */
const PENDING_KINDS: Record<string, string> = {};

describe('派活通知种类对账', () => {
  it('插件发出的每一种通知，契约都认，不会在壳里被丢掉', () => {
    const known = new Set<string>(DISPATCH_NOTICE_KINDS);
    const kinds = emittedKinds();
    expect(kinds.length).toBeGreaterThan(10);
    expect(kinds.filter((kind) => !known.has(kind) && PENDING_KINDS[kind] === undefined)).toEqual(
      [],
    );
  });

  it('待登记的种类只在等契约加一行，加完就该从这份名单里删掉', () => {
    for (const [kind, where] of Object.entries(PENDING_KINDS)) {
      expect(where).toContain('packages/contracts/src/m9.ts');
      expect(DISPATCH_NOTICE_KINDS).not.toContain(kind);
    }
  });

  it('表里的种类都能过解析，表外的种类解析成 null', () => {
    for (const kind of DISPATCH_NOTICE_KINDS) {
      expect(
        parseDispatchEvent({
          type: 'dispatch/notice',
          pluginId: 'dispatch',
          kind,
          message: '一句话',
          at: 1,
        }),
      ).not.toBeNull();
    }
    expect(
      parseDispatchEvent({
        type: 'dispatch/notice',
        pluginId: 'dispatch',
        kind: 'made_up',
        message: '一句话',
        at: 1,
      }),
    ).toBeNull();
  });

  it('队列见底（queue_low）不带 taskId 也能过解析，不会被当表外种类丢掉', () => {
    expect(DISPATCH_NOTICE_KINDS).toContain('queue_low');
    const parsed = parseDispatchEvent({
      type: 'dispatch/notice',
      pluginId: 'dispatch',
      kind: 'queue_low',
      message: '队列见底，暂时没有可派的活',
      at: 1,
    });
    expect(parsed).not.toBeNull();
    expect(parsed).toMatchObject({ type: 'dispatch/notice', kind: 'queue_low' });
  });

  it('center_renew_skipped 的提示对用户说大白话，不带内部词', () => {
    // 续租这块已拆进 server/mirror.mjs：两处一起读，提示搬去哪都查得到。
    const server = ['index.mjs', 'mirror.mjs']
      .map((name) => readFileSync(join(DISPATCH_DIR, 'server', name), 'utf8'))
      .join('\n');
    const at = server.indexOf("'center_renew_skipped'");
    expect(at).toBeGreaterThan(-1);
    const tail = server.slice(at, at + 300);
    expect(tail).not.toContain('回帧');
    expect(tail).not.toContain('续租');
    expect(tail).toContain('失联');
    expect(tail).toContain('派出去');
    expect(tail).toContain('按失联收回重排');
  });
});

type Rpc = Record<string, unknown>;
type Listener = (payload: Rpc) => void | Promise<void>;

const COMMAND_EVENT = 'dispatch/command';
const BOARD_STATE_EVENT = 'task-board/state';
const NOTICE_EVENT = 'dispatch/notice';
const GROUPS_COMMAND_EVENT = 'groups/command';

const dispatchUrl = new URL('../../plugins/dispatch/server/index.mjs', import.meta.url).href;
const { default: applyDispatch } = (await import(dispatchUrl)) as {
  default: (ctx: unknown, resources: unknown) => Promise<unknown>;
};

/** 派活插件装在一套假基座上：记下发出去的事件、能把事件回给插件，任务中心用真的服务。 */
async function makeHarness() {
  const listeners = new Map<string, Listener[]>();
  const emitted: { event: string; payload: Rpc }[] = [];
  const center = createCenterService({ now: () => 1_000 });
  const ctx: Rpc = {
    emit(event: string, payload: Rpc): void {
      emitted.push({ event, payload });
      for (const handler of [...(listeners.get(event) ?? [])]) void handler(payload);
    },
    on(event: string, handler: Listener) {
      const arr = [...(listeners.get(event) ?? []), handler];
      listeners.set(event, arr);
      return () =>
        listeners.set(
          event,
          arr.filter((item) => item !== handler),
        );
    },
    effect(run: () => (() => void) | void) {
      run();
      return () => undefined;
    },
    'settings:service': { all: () => ({ values: {} }) },
    'dispatch-rules:service': {
      get: () => ({ members: [] }),
      plan: () => ({
        memberId: 'marvis',
        model: '',
        effort: '',
        allowSameVendorSubSessions: false,
        queued: false,
        ruleId: 'test-rule',
        reasons: [],
      }),
    },
    'task-board:center': center,
  };
  const resources = {
    dataDir: '/data/dispatch',
    pluginDir: '/plugins/dispatch',
    timer: { setInterval: () => ({ dispose: () => undefined }) },
  };
  await applyDispatch(ctx, resources);
  return {
    ctx,
    emitted,
    /** 往派活方对话发出去的消息。 */
    messages() {
      return emitted.filter(
        (item) => item.event === GROUPS_COMMAND_EVENT && item.payload['op'] === 'message',
      );
    },
    notices() {
      return emitted.filter((item) => item.event === NOTICE_EVENT);
    },
    async dispatch(payload: Rpc) {
      for (const handler of [...(listeners.get(COMMAND_EVENT) ?? [])]) {
        await handler({ op: 'dispatch', ...payload });
      }
      await new Promise((resolve) => setTimeout(resolve, 0));
    },
    /** 任务中心的一帧：只有这一件，失败记录照真帧那样整份带来。 */
    async board(task: Rpc) {
      for (const handler of [...(listeners.get(BOARD_STATE_EVENT) ?? [])]) {
        await handler({
          pluginId: 'task-board',
          state: { center: { tasks: [task], events: [] }, tasks: [] },
        });
      }
      await new Promise((resolve) => setTimeout(resolve, 0));
    },
  };
}

const failTask = {
  taskId: 't-fail',
  sessionId: 'm-fail',
  memberId: 'marvis',
  title: '把文件导出来',
  text: '把文件都导出来',
  requesterConversationId: 'conv-dispatcher-fail',
};

function failureOf(message: string, final = false, memberId = 'marvis') {
  return { at: 2_000, memberId, model: '', kind: 'cannot_start', message, final };
}

describe('成员失败每多一条就推给派活方', () => {
  it('还没到最终态的失败（final:false）也当场推，带成员、原因和换没换人', async () => {
    const h = await makeHarness();
    await h.dispatch(failTask);
    h.emitted.length = 0;
    // 先看到这件还没有失败，之后那帧才记上一条。
    await h.board({
      id: failTask.taskId,
      title: failTask.title,
      status: 'claimed',
      failures: [],
    });

    await h.board({
      id: failTask.taskId,
      title: failTask.title,
      status: 'claimed',
      failures: [failureOf('Marvis 已拉起，但调试端口 9222 一直没有通')],
    });

    const messages = h.messages();
    expect(messages).toHaveLength(1);
    expect(messages[0]!.payload).toMatchObject({
      op: 'message',
      sessionId: 'conv-dispatcher-fail',
      memberId: 'app',
      text: '「把文件导出来」Marvis这边出了错：Marvis 已拉起，但调试端口 9222 一直没有通（已放回队里换人重派）',
    });
  });

  it('头一帧带着的旧失败不补推，条数涨了只推新多的那条', async () => {
    const h = await makeHarness();
    await h.dispatch(failTask);
    h.emitted.length = 0;
    const first = failureOf('Marvis 已拉起，但调试端口 9222 一直没有通');

    await h.board({
      id: failTask.taskId,
      title: failTask.title,
      status: 'claimed',
      failures: [first],
    });
    expect(h.messages()).toHaveLength(0);

    await h.board({
      id: failTask.taskId,
      title: failTask.title,
      status: 'claimed',
      failures: [first, failureOf('ACP 命令失败', false, 'feng')],
    });
    const messages = h.messages();
    expect(messages).toHaveLength(1);
    expect(messages[0]!.payload['text']).toBe(
      '「把文件导出来」风这边出了错：ACP 命令失败（已放回队里换人重派）',
    );
  });

  it('最终态失败（额度用完）说清不再派给他', async () => {
    const h = await makeHarness();
    await h.dispatch(failTask);
    h.emitted.length = 0;
    await h.board({
      id: failTask.taskId,
      title: failTask.title,
      status: 'claimed',
      failures: [],
    });

    await h.board({
      id: failTask.taskId,
      title: failTask.title,
      status: 'open',
      failures: [failureOf('额度用完了', true)],
    });

    expect(h.messages()[0]?.payload['text']).toBe(
      '「把文件导出来」Marvis这边出了错：额度用完了（不再派给他）',
    );
  });

  it('查不到派活方：发一条 member_failed 通知，不静默', async () => {
    const h = await makeHarness();
    await h.dispatch({
      taskId: 't-fail-no-requester',
      sessionId: 'm-fail-no-requester',
      memberId: 'marvis',
      title: failTask.title,
      text: failTask.text,
    });
    h.emitted.length = 0;
    await h.board({
      id: 't-fail-no-requester',
      title: failTask.title,
      status: 'claimed',
      failures: [],
    });

    await h.board({
      id: 't-fail-no-requester',
      title: failTask.title,
      status: 'claimed',
      failures: [failureOf('起不来：找不到命令')],
    });

    const notice = h.notices().find((item) => item.payload['kind'] === 'member_failed');
    expect(notice?.payload['message']).toBe(
      '「把文件导出来」Marvis这边出了错：起不来：找不到命令（已放回队里换人重派）',
    );
  });
});

describe('派活通知同时进任务中心管道', () => {
  it('发通知时管道推送也发了：member_failed 经基座转成 dispatch_notice 帧', async () => {
    const h = await makeHarness();
    const frames: { push: string; payload?: unknown }[] = [];
    const off = sharedTaskMcpPushHub().subscribe((frame) => {
      frames.push({ push: frame.push, payload: frame.payload });
    });
    const pipe = await startTaskMcpPipe({
      path: taskMcpPipeName(`notice-kinds-${Date.now()}-${Math.random()}`),
      platform: 'win32',
      token: 'test-token',
      manifests: () => [],
      emit: () => undefined,
      events: h.ctx as never,
    });
    expect(pipe.kind).toBe('started');
    if (pipe.kind !== 'started') {
      off();
      return;
    }
    try {
      // 没有派活方会话：这条失败走 emitNotice 的 member_failed，不进派活方对话。
      await h.dispatch({
        taskId: 't-pipe-notice',
        sessionId: 'm-pipe-notice',
        memberId: 'marvis',
        title: failTask.title,
        text: failTask.text,
      });
      h.emitted.length = 0;
      await h.board({
        id: 't-pipe-notice',
        title: failTask.title,
        status: 'claimed',
        failures: [],
      });
      await h.board({
        id: 't-pipe-notice',
        title: failTask.title,
        status: 'claimed',
        failures: [failureOf('起不来：找不到命令')],
      });

      const notice = h.notices().find((item) => item.payload['kind'] === 'member_failed');
      expect(notice?.payload['taskId']).toBe('t-pipe-notice');
      const pushed = frames.find((frame) => frame.push === TASK_MCP_PUSH_DISPATCH_NOTICE);
      expect(pushed).toBeDefined();
      expect(parseTaskMcpDispatchNoticePayload(pushed!.payload)).toMatchObject({
        kind: 'member_failed',
        taskId: 't-pipe-notice',
      });
    } finally {
      off();
      await pipe.pipe.close();
    }
  });
});
