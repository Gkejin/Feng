import { describe, expect, it } from 'vitest';
import { createCenterService } from '../../plugins/task-board/center-service.mjs';

const dispatchUrl = new URL('../../plugins/dispatch/server/index.mjs', import.meta.url).href;
const { default: applyDispatch } = (await import(dispatchUrl)) as {
  default: (ctx: unknown, resources: unknown) => Promise<unknown>;
};

const COMMAND_EVENT = 'dispatch/command';
const ATTENTION_EVENT = 'member/attention';
const BOARD_STATE_EVENT = 'task-board/state';
const NOTICE_EVENT = 'dispatch/notice';
const GROUPS_COMMAND_EVENT = 'groups/command';
type Listener = (payload: Record<string, unknown>) => void | Promise<void>;
type Rpc = Record<string, unknown>;

async function makeHarness(options: { readonly syncCenterOnChange?: boolean } = {}) {
  const listeners = new Map<string, Listener[]>();
  const emitted: { event: string; payload: Rpc }[] = [];
  let ctxRef: Rpc | null = null;
  const center = createCenterService({
    now: () => 1_000,
    ...(options.syncCenterOnChange === true
      ? {
          onChange: (view: unknown) => {
            if (typeof ctxRef?.['emit'] === 'function') {
              (ctxRef['emit'] as (event: string, payload: Rpc) => void)(BOARD_STATE_EVENT, {
                pluginId: 'task-board',
                state: { center: view, tasks: [] },
              });
            }
          },
        }
      : {}),
  });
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
          arr.filter((i) => i !== handler),
        );
    },
    effect(run: () => (() => void) | void) {
      run();
      return () => undefined;
    },
    'settings:service': { all: () => ({ values: {} }) },
    // 挑人用：任务中心自己发的活也照这条规则派给 marvis。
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
  ctxRef = ctx;
  await applyDispatch(ctx, resources);
  return {
    center,
    emitted,
    messages() {
      return emitted.filter(
        (item) => item.event === GROUPS_COMMAND_EVENT && item.payload['op'] === 'message',
      );
    },
    async dispatch(payload: Rpc) {
      for (const handler of [...(listeners.get(COMMAND_EVENT) ?? [])]) {
        await handler({ op: 'dispatch', ...payload });
      }
      await new Promise((resolve) => setTimeout(resolve, 0));
    },
    async emit(event: string, payload: Rpc) {
      for (const handler of [...(listeners.get(event) ?? [])]) await handler(payload);
      await new Promise((resolve) => setTimeout(resolve, 0));
    },
    notices() {
      return emitted.filter((item) => item.event === NOTICE_EVENT);
    },
  };
}

/** 任务中心报一条事件：失联、卡住、没进展、卡死都走这条帧。 */
async function emitBoardEvent(
  h: { center: ReturnType<typeof createCenterService>; emit: (e: string, p: Rpc) => Promise<void> },
  kind: string,
  taskId: string,
  text: string,
): Promise<void> {
  const view = h.center.view();
  await h.emit(BOARD_STATE_EVENT, {
    pluginId: 'task-board',
    state: {
      center: {
        ...view,
        events: [...view.events, { taskId, actor: '系统', kind, text, at: 2_000 }],
      },
      tasks: [],
    },
  });
}

const task = {
  taskId: 't-requester-notice',
  sessionId: 'm-requester-notice',
  memberId: 'marvis',
  title: '把文件导出来',
  text: '把文件都导出来',
  requesterConversationId: 'conv-dispatcher-9',
};

function completed(sessionId: string) {
  return {
    type: ATTENTION_EVENT,
    pluginId: 'member-marvis',
    memberId: 'marvis',
    sessionId,
    round: 1,
    reason: 'completed',
    title: 'Marvis 已完成',
    body: '改好了，跑过单测',
    taskComplete: true,
  };
}

describe('任务中心报失联、卡住、没进展、卡死时往派活方对话发通知', () => {
  it('任务中心报失联：往派活方那个对话推一条', async () => {
    const h = await makeHarness();
    await h.dispatch(task);
    h.emitted.length = 0;

    await emitBoardEvent(h, 'lost', task.taskId, 'Marvis 5 分钟没动静，标失联、放开文件');

    const messages = h.messages();
    expect(messages).toHaveLength(1);
    expect(messages[0]!.payload).toMatchObject({
      op: 'message',
      sessionId: 'conv-dispatcher-9',
      memberId: 'app',
      text: '「把文件导出来」失联了：Marvis 5 分钟没动静，标失联、放开文件',
    });
  });

  it('镜像已经收了：照派活记录里的 requesterConversationId 推', async () => {
    const h = await makeHarness();
    await h.dispatch(task);
    await h.emit(ATTENTION_EVENT, {
      ...completed(task.sessionId),
      reason: 'aborted',
      title: '会话断了',
      body: '进程没了',
    });
    h.emitted.length = 0;

    await emitBoardEvent(h, 'no_progress', task.taskId, '20 分钟没有进展：正在跑单测');

    const messages = h.messages();
    expect(messages).toHaveLength(1);
    expect(messages[0]!.payload).toMatchObject({
      sessionId: 'conv-dispatcher-9',
      text: '「把文件导出来」没进展：20 分钟没有进展：正在跑单测',
    });
  });

  it('派活方两处都查不到：发一条通知，不静默', async () => {
    const h = await makeHarness();
    // 主脑派活时没带派活方会话：两处都查不到。
    const noRequester: Rpc = {
      taskId: 't-no-requester',
      sessionId: 'm-no-requester',
      memberId: task.memberId,
      title: task.title,
      text: task.text,
    };
    await h.dispatch(noRequester);
    await h.emit(ATTENTION_EVENT, {
      ...completed('m-no-requester'),
      reason: 'aborted',
      title: '会话断了',
      body: '进程没了',
    });
    h.emitted.length = 0;

    await emitBoardEvent(h, 'lost', 't-no-requester', '5 分钟没动静，标失联');

    const notice = h.notices().find((item) => item.payload['kind'] === 'center_lost');
    expect(notice?.payload['message']).toBe('「把文件导出来」失联了：5 分钟没动静，标失联');
  });

  it('同一条事件反复回帧只推一次', async () => {
    const h = await makeHarness();
    await h.dispatch({ ...task, taskId: 't-hung-once', sessionId: 'm-hung-once' });
    h.emitted.length = 0;
    await emitBoardEvent(h, 'hung', 't-hung-once', '90 秒没报平安，疑似卡死');
    await emitBoardEvent(h, 'hung', 't-hung-once', '90 秒没报平安，疑似卡死');

    expect(h.messages()).toHaveLength(1);
    expect(h.notices().filter((item) => item.payload['kind'] === 'watch_alert')).toHaveLength(1);
  });

  it('同一条 watch_alert 反复回帧只推一次，不发重复群消息也不发表外通知', async () => {
    const h = await makeHarness();
    await h.dispatch({ ...task, taskId: 't-alert-once', sessionId: 'm-alert-once' });
    h.emitted.length = 0;
    await emitBoardEvent(h, 'watch_alert', 't-alert-once', '10 分钟没有进展，请上级定夺');
    await emitBoardEvent(h, 'watch_alert', 't-alert-once', '10 分钟没有进展，请上级定夺');

    expect(h.messages()).toHaveLength(1);
    expect(h.notices().filter((item) => item.payload['kind'] === 'watch_alert')).toHaveLength(1);
    expect(h.notices().some((item) => item.payload['kind'] === 'center_watch_alert')).toBe(false);
  });

  it('hung 补写 watchAlert 触发任务中心同步广播重入时也只推一次', async () => {
    const h = await makeHarness({ syncCenterOnChange: true });
    await h.dispatch({ ...task, taskId: 't-hung-reenter', sessionId: 'm-hung-reenter' });
    h.emitted.length = 0;
    await emitBoardEvent(h, 'hung', 't-hung-reenter', '90 秒没报平安，疑似卡死');
    await emitBoardEvent(h, 'hung', 't-hung-reenter', '90 秒没报平安，疑似卡死');

    expect(h.messages()).toHaveLength(1);
    expect(h.notices().filter((item) => item.payload['kind'] === 'watch_alert')).toHaveLength(1);
  });
});

describe('成员交回后往派活方对话发通知', () => {
  it('带 requesterConversationId 派活，收到完成事件后往那个对话发一条消息，文字对', async () => {
    const h = await makeHarness();
    await h.dispatch(task);
    await h.emit(ATTENTION_EVENT, completed(task.sessionId));

    const messages = h.messages();
    expect(messages).toHaveLength(1);
    expect(messages[0]!.payload).toMatchObject({
      op: 'message',
      sessionId: 'conv-dispatcher-9',
      memberId: 'app',
      text: 'Marvis做完了「把文件导出来」：改好了，跑过单测',
    });
  });

  it('「做完了」通知去掉状态行、说法提醒和思考段，只留正文头一句', async () => {
    const h = await makeHarness();
    await h.dispatch({ ...task, taskId: 't-clean', sessionId: 'm-clean' });
    await h.emit(ATTENTION_EVENT, {
      ...completed('m-clean'),
      body: '',
      lastReply: [
        '<think>先想想怎么回</think>',
        '说法提醒：这张卡里没写用哪个时区，',
        '按本机时间回。',
        '',
        '**状态：做完**（没改文件）',
        '',
        '到点触发了',
      ].join('\n'),
    });

    const messages = h.messages();
    expect(messages).toHaveLength(1);
    expect(messages[0]!.payload['text']).toBe('Marvis做完了「把文件导出来」：到点触发了');
  });

  it('交回去完格式什么都不剩：通知只说做完了，不挂空冒号', async () => {
    const h = await makeHarness();
    await h.dispatch({ ...task, taskId: 't-empty', sessionId: 'm-empty' });
    await h.emit(ATTENTION_EVENT, { ...completed('m-empty'), body: '', lastReply: '状态：做完' });

    expect(h.messages()[0]!.payload['text']).toBe('Marvis做完了「把文件导出来」');
  });

  it('没带 requesterConversationId 的不发', async () => {
    const h = await makeHarness();
    const withoutRequester: Rpc = {
      taskId: task.taskId,
      sessionId: task.sessionId,
      memberId: task.memberId,
      title: task.title,
      text: task.text,
    };
    await h.dispatch({
      ...withoutRequester,
      taskId: 't-no-requester',
      sessionId: 'm-no-requester',
    });
    await h.emit(ATTENTION_EVENT, completed('m-no-requester'));

    expect(h.messages()).toHaveLength(0);
  });

  it('重复完成事件只发一次', async () => {
    const h = await makeHarness();
    await h.dispatch({ ...task, taskId: 't-dup-notice', sessionId: 'm-dup-notice' });
    await h.emit(ATTENTION_EVENT, completed('m-dup-notice'));
    await h.emit(ATTENTION_EVENT, completed('m-dup-notice'));

    expect(h.messages()).toHaveLength(1);
  });

  it('取消时也往派活方对话发一条，带上失败原因', async () => {
    const h = await makeHarness();
    await h.dispatch({ ...task, taskId: 't-cancel-notice', sessionId: 'm-cancel-notice' });
    await h.emit(ATTENTION_EVENT, {
      ...completed('m-cancel-notice'),
      reason: 'aborted',
      title: '会话出错',
      body: '额度用完了',
      taskComplete: false,
    });

    const messages = h.messages();
    expect(messages).toHaveLength(1);
    expect(messages[0]!.payload).toMatchObject({
      op: 'message',
      sessionId: 'conv-dispatcher-9',
      memberId: 'app',
      text: 'Marvis没做完「把文件导出来」：会话出错：额度用完了',
    });
  });
});
