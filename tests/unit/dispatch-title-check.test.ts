import { describe, expect, it } from 'vitest';
import { createCenterService } from '../../plugins/task-board/center-service.mjs';

const dispatchUrl = new URL('../../plugins/dispatch/server/index.mjs', import.meta.url).href;
const { default: applyDispatch } = (await import(dispatchUrl)) as {
  default: (ctx: unknown, resources: unknown) => Promise<unknown>;
};

const COMMAND_EVENT = 'dispatch/command';
const NOTICE_EVENT = 'dispatch/notice';
const BOARD_COMMAND_EVENT = 'task-board/command';
const ACP_COMMAND_EVENT = 'acp/command';
/** 退回标题时必带的那句话（plugins/dispatch/server/index.mjs 的 TITLE_HINT）。 */
const HINT = '标题写清要做什么';

type Listener = (payload: Record<string, unknown>) => void | Promise<void>;
type Rpc = Record<string, unknown>;

interface HarnessEvent {
  readonly event: string;
  readonly payload: Rpc;
}

interface Harness {
  readonly events: HarnessEvent[];
  readonly center: { view: () => { tasks?: unknown[] } };
  dispatch: (payload: Rpc) => Promise<void>;
}

async function makeHarness(): Promise<Harness> {
  const listeners = new Map<string, Listener[]>();
  const events: HarnessEvent[] = [];
  const center = createCenterService({ now: () => 1_000 });
  const ctx: Rpc = {
    emit(event: string, payload: Rpc): void {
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
    'task-board:center': center,
  };
  const resources = {
    dataDir: '/data/dispatch',
    pluginDir: '/plugins/dispatch',
    timer: { setInterval: () => ({ dispose: () => undefined }) },
  };
  await applyDispatch(ctx, resources);
  return {
    events,
    center,
    async dispatch(payload: Rpc): Promise<void> {
      for (const handler of [...(listeners.get(COMMAND_EVENT) ?? [])]) {
        await handler({
          op: 'dispatch',
          sessionId: 'session-1',
          memberId: 'fake-member',
          ...payload,
        });
      }
      // 派活里还有 await 的检查（口吻卡），等一轮宏任务再断言。
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    },
  };
}

function notices(harness: Harness): Rpc[] {
  return harness.events.filter((item) => item.event === NOTICE_EVENT).map((item) => item.payload);
}

function noticeMessages(harness: Harness): string[] {
  return notices(harness)
    .map((payload) => payload['message'])
    .filter((message): message is string => typeof message === 'string');
}

function boardOps(harness: Harness, op: string): Rpc[] {
  return harness.events
    .filter((item) => item.event === BOARD_COMMAND_EVENT && item.payload['op'] === op)
    .map((item) => item.payload);
}

function acpStarts(harness: Harness): Rpc[] {
  return harness.events
    .filter((item) => item.event === ACP_COMMAND_EVENT && item.payload['op'] === 'start')
    .map((item) => item.payload);
}

/** 退回标题的提示条（只认带「标题写清要做什么」的那几条）。 */
function titleRejects(harness: Harness): string[] {
  return noticeMessages(harness).filter((message) => message.includes(HINT));
}

describe('派活标题校验：占位词和空白标题退回不入队', () => {
  const placeholders = [
    '',
    '   ',
    'x',
    'X',
    'test',
    'Test 1',
    '  test  ',
    '未命名',
    '未命名任务',
    '???',
  ];

  it('标题是占位词或空白时退回：不入队、不记任务中心、不起会话', async () => {
    for (const title of placeholders) {
      const harness = await makeHarness();

      await harness.dispatch({ taskId: 'task-bad', title, text: '正文写得很细，标题也不能糊弄' });

      expect(boardOps(harness, 'queue')).toEqual([]);
      expect(acpStarts(harness)).toEqual([]);
      expect(harness.center.view().tasks ?? []).toEqual([]);
      // 标题先于派活规则判：这条路上只该有一条通知，就是退回标题那句。
      expect(notices(harness).length).toBe(1);
      const rejects = titleRejects(harness);
      expect(rejects.length).toBe(1);
      expect(rejects[0]).toContain(HINT);
    }
  });

  it('正常标题照旧派活：入队一件、记任务中心、起一次会话，没有退回提示', async () => {
    const harness = await makeHarness();

    await harness.dispatch({
      taskId: 'task-ok',
      title: '补单测',
      text: '给派活入口补标题校验的单测',
    });

    const queued = boardOps(harness, 'queue');
    expect(queued.length).toBe(1);
    expect(queued[0]!['title']).toBe('补单测');
    expect(titleRejects(harness)).toEqual([]);
    expect(acpStarts(harness).length).toBe(1);
    expect((harness.center.view().tasks ?? []).length).toBe(1);
  });

  it('短但说清事的标题不误伤（含字母的、带编号的、只有两个字的中文）', async () => {
    for (const title of ['修 X 轴抖动', '选改法', '写报告']) {
      const harness = await makeHarness();

      await harness.dispatch({ taskId: 'task-short', title, text: '正文' });

      expect(titleRejects(harness)).toEqual([]);
      expect(boardOps(harness, 'queue').length).toBe(1);
    }
  });
});
