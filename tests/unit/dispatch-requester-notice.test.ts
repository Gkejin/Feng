import { describe, expect, it } from 'vitest';
import { createCenterService } from '../../plugins/task-board/center-service.mjs';

const dispatchUrl = new URL('../../plugins/dispatch/server/index.mjs', import.meta.url).href;
const { default: applyDispatch } = (await import(dispatchUrl)) as {
  default: (ctx: unknown, resources: unknown) => Promise<unknown>;
};

const COMMAND_EVENT = 'dispatch/command';
const ATTENTION_EVENT = 'member/attention';
const GROUPS_COMMAND_EVENT = 'groups/command';
type Listener = (payload: Record<string, unknown>) => void | Promise<void>;
type Rpc = Record<string, unknown>;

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
          arr.filter((i) => i !== handler),
        );
    },
    effect(run: () => (() => void) | void) {
      run();
      return () => undefined;
    },
    'settings:service': { all: () => ({ values: {} }) },
    'task-board:center': center,
  };
  const resources = {
    dataDir: '/data/dispatch',
    pluginDir: '/plugins/dispatch',
    timer: { setInterval: () => ({ dispose: () => undefined }) },
  };
  await applyDispatch(ctx, resources);
  return {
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
  };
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
