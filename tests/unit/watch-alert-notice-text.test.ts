import { describe, expect, it } from 'vitest';
import { createCenterService } from '../../plugins/task-board/center-service.mjs';
import {
  spanText,
  watchAlertNotice,
  watchAlertQuiet,
} from '../../plugins/dispatch/server/watch-alert-text.mjs';

const dispatchUrl = new URL('../../plugins/dispatch/server/index.mjs', import.meta.url).href;
const { default: applyDispatch } = (await import(dispatchUrl)) as {
  default: (ctx: unknown, resources: unknown) => Promise<unknown>;
};

const COMMAND_EVENT = 'dispatch/command';
const BOARD_STATE_EVENT = 'task-board/state';
const REQUESTER = 'conv-requester-1';
const MEMBER = 'member-a';
/** 成员流看门狗原样报上来的原文：带毫秒数和程序用语，只该留在后台字段里。 */
const RAW_RETRY =
  '流看门狗预警（只报警、不中止请求）：首个内容事件 900000 毫秒内未到（连接没建起来），中止本次请求并重发（第 1 次）';
const RAW_IDLE =
  '流看门狗预警（只报警、不中止请求）：首包后已有 300000 毫秒没有新的流事件，仅报警、不中止请求';

type Listener = (payload: Record<string, unknown>) => void | Promise<void>;
interface Emitted {
  event: string;
  payload: Record<string, unknown>;
}

/** 正文里不该出现的：毫秒数、内部事件名、成员内部编号、程序用语。 */
function expectPlain(text: string): void {
  expect(text).not.toMatch(/毫秒|\d{4,}/u);
  expect(text).not.toMatch(/watchdog|first_event|post_first|watch_alert|lease|hung/u);
  expect(text).not.toContain(MEMBER);
  expect(text).not.toContain('流看门狗');
  expect(text).not.toContain('租约');
}

describe('看门狗预警的两行人话', () => {
  it('第一行说发生了什么，第二行说怎么处理、要不要人管', () => {
    const notice = watchAlertNotice({
      title: '整理日志',
      alert: { kind: 'watchdog_post_first_event_idle', detail: RAW_IDLE, elapsedMs: 300_000 },
    });
    const lines = notice.text.split('\n');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe('「整理日志」模型回到一半停住了，已有 5 分钟没有新内容');
    expect(lines[1]).toContain('需要你决定');
    expect(notice.quiet).toBe(false);
    // 原文原样带回，供后台排查。
    expect(notice.raw).toBe(RAW_IDLE);
    expectPlain(notice.text);
  });

  it('每种要人管的预警都是两行、不带毫秒和内部编号', () => {
    const kinds = [
      'hung',
      'session_silent',
      'session_idle',
      'heartbeat_lost',
      'lease_expired',
      'no_real_activity',
      'max_claim',
      'doing_timeout',
      'paused_timeout',
      'waiting_timeout',
      'watchdog_post_first_event_idle',
      'watchdog_retries_exhausted',
      'something_new',
    ];
    for (const kind of kinds) {
      const notice = watchAlertNotice({
        title: '整理日志',
        kind,
        alert: { kind, since: 1_000, notifiedAt: 1_000 + 7 * 60_000, detail: `${MEMBER} 原文` },
      });
      expect(notice.text.split('\n')).toHaveLength(2);
      expect(notice.quiet).toBe(false);
      expectPlain(notice.text);
    }
  });

  it('还在自动重问次数内、连着等、按指示重发的算已处理好，不打扰人', () => {
    for (const kind of [
      'watchdog_first_event_retry',
      'watchdog_first_event_waiting',
      'watchdog_retry_now',
    ]) {
      expect(watchAlertQuiet(kind)).toBe(true);
      const notice = watchAlertNotice({ title: '整理日志', alert: { kind, detail: RAW_RETRY } });
      expect(notice.quiet).toBe(true);
      expectPlain(notice.text);
    }
    // 自动重问用完了就要人管。
    expect(watchAlertQuiet('watchdog_retries_exhausted')).toBe(false);
  });

  it('时长说成分钟和小时，没有时长就不说「0 分钟」', () => {
    expect(spanText(30_000)).toBe('1 分钟');
    expect(spanText(7 * 60_000)).toBe('7 分钟');
    expect(spanText(150 * 60_000)).toBe('2 小时 30 分钟');
    const notice = watchAlertNotice({ title: '整理日志', kind: 'lease_expired', alert: null });
    expect(notice.text).not.toContain('0 分钟');
    expect(notice.text.startsWith('「整理日志」成员好一阵没动静')).toBe(true);
  });
});

describe('任务中心看门狗的事件正文不露成员内部编号', () => {
  it('没续租到期报的预警，事件正文不带成员编号和「租约」', () => {
    let now = 1_000;
    const center = createCenterService({ now: () => now });
    center.publish(
      { role: 'scheduler' },
      {
        id: 'beat-task',
        title: '整理日志',
        goal: '整理',
        readOnly: true,
        writeScope: [],
        steps: ['看日志'],
        verify: '人工看',
      },
    );
    center.claim(
      { role: 'dispatcher' },
      { taskId: 'beat-task', memberId: MEMBER, sessionId: 's-1' },
    );
    now += 24 * 3_600_000;
    center.sweep();
    const alerts = (center.view().events as unknown as { kind: string; text: string }[]).filter(
      (item) => item.kind === 'watch_alert',
    );
    expect(alerts.length).toBeGreaterThan(0);
    for (const item of alerts) {
      expect(item.text).not.toContain(MEMBER);
      expect(item.text).not.toContain('租约');
    }
  });
});

/** 最小 ctx/resources：和派活其他单测同一套接法，把 emit 全记下来。 */
async function makeHarness(center: ReturnType<typeof createCenterService>) {
  const listeners = new Map<string, Listener[]>();
  const cleanups: (() => void)[] = [];
  const emitted: Emitted[] = [];
  const store = new Map<string, string>();
  const ctx: Record<string, unknown> = {
    emit(event: string, payload: Record<string, unknown>): void {
      emitted.push({ event, payload });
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
      const stop = run();
      if (typeof stop === 'function') cleanups.push(stop);
      return () => undefined;
    },
    fs() {
      return {
        readText: (path: string) => Promise.resolve(store.get(path) ?? ''),
        writeTextAtomic(path: string, text: string): Promise<void> {
          store.set(path, text);
          return Promise.resolve();
        },
      };
    },
    'settings:service': { all: () => ({ values: {} as Record<string, unknown> }) },
    'task-board:center': center,
    'member-registry:registry': { get: () => undefined, list: () => [], register: () => undefined },
  };
  const resources = {
    dataDir: '/data/dispatch',
    pluginDir: '/plugins/dispatch',
    timer: {
      setInterval: () => ({ dispose: () => undefined }),
      setTimeout: (run: () => void, ms: number) => {
        const handle = globalThis.setTimeout(run, ms);
        return { dispose: () => globalThis.clearTimeout(handle) };
      },
    },
    pidIsAlive: () => true,
  };
  await applyDispatch(ctx, resources);
  const fire = async (event: string, payload: Record<string, unknown>) => {
    for (const handler of [...(listeners.get(event) ?? [])]) await handler(payload);
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  };
  return {
    emitted,
    fire,
    notices: () =>
      emitted
        .filter(
          (item) => item.event === 'dispatch/notice' && item.payload['kind'] === 'watch_alert',
        )
        .map((item) => String(item.payload['message'])),
    groupMessages: () =>
      emitted
        .filter((item) => item.event === 'groups/command' && item.payload['op'] === 'message')
        .map((item) => String(item.payload['text'])),
    close() {
      for (const stop of cleanups.splice(0)) stop();
    },
  };
}

function seed(center: ReturnType<typeof createCenterService>): void {
  center.publish(
    { role: 'scheduler' },
    {
      id: 'alert-task',
      title: '整理日志',
      goal: '把日志整理好',
      readOnly: false,
      writeScope: ['*'],
      steps: ['按任务卡做'],
      verify: '跑单测',
    },
  );
  center.claim(
    { role: 'dispatcher' },
    { taskId: 'alert-task', memberId: MEMBER, sessionId: 'alert-session' },
  );
}

async function run(kind: string, detail: string, elapsedMs: number) {
  let now = 1_000;
  const center = createCenterService({ now: () => now });
  seed(center);
  const harness = await makeHarness(center);
  await harness.fire(COMMAND_EVENT, {
    op: 'dispatch',
    taskId: 'alert-task',
    sessionId: 'alert-session',
    memberId: MEMBER,
    title: '整理日志',
    text: '把日志整理好',
    requesterConversationId: REQUESTER,
  });
  now = 2_000;
  center.watchAlert(
    { role: 'executor' },
    { taskId: 'alert-task', kind, reason: detail, detail, elapsedMs },
  );
  await harness.fire(BOARD_STATE_EVENT, {
    pluginId: 'task-board',
    state: { center: center.view(), tasks: [] },
  });
  return { center, harness };
}

describe('派活把看门狗预警推给人', () => {
  it('自动重问次数内的预警只记任务事件，不弹提示条、不推群聊，原文留在结构化字段', async () => {
    const { center, harness } = await run('watchdog_first_event_retry', RAW_RETRY, 900_000);
    expect(harness.notices()).toEqual([]);
    expect(harness.groupMessages()).toEqual([]);
    const task = (
      center.view().tasks as unknown as {
        id: string;
        claim?: { watchAlert?: { kind: string; detail: string } };
      }[]
    ).find((item) => item.id === 'alert-task');
    expect(task?.claim?.watchAlert?.kind).toBe('watchdog_first_event_retry');
    expect(task?.claim?.watchAlert?.detail).toBe(RAW_RETRY);
    const events = center.view().events as unknown as { taskId: string; kind: string }[];
    expect(events.some((item) => item.taskId === 'alert-task' && item.kind === 'watch_alert')).toBe(
      true,
    );
    harness.close();
  });

  it('要人管的预警：提示条和群聊都是同一段两行人话', async () => {
    const { harness } = await run('watchdog_post_first_event_idle', RAW_IDLE, 300_000);
    const notices = harness.notices();
    expect(notices).toHaveLength(1);
    const text = notices[0]!;
    expect(text.split('\n')).toEqual([
      '「整理日志」模型回到一半停住了，已有 5 分钟没有新内容',
      '请求没有中止，还在等；一直没动静的话需要你决定是否停掉重派',
    ]);
    expectPlain(text);
    expect(harness.groupMessages()).toEqual([text]);
    harness.close();
  });
});
