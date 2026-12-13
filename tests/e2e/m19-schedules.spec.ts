// 覆盖：plugins/dispatch plugins/dispatch-rules plugins/task-board plugins/schedule/client/ui
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { launchApp } from './helpers/appWindow';

/**
 * M19 定时任务的端到端验收：
 * 1. 建一个每分钟任务，派出一次后暂停，再等过一个该派活的整分钟，确认没有再派；
 * 2. catchUp=latest 的任务，关掉应用、过两个整分钟再起，确认只补跑一次。
 *
 * 派活插件的定时器间隔固定 30 秒、没有可注入的时钟或检查间隔（见
 * plugins/dispatch/server/index.mjs 的 setInterval(..., 30_000)），所以这里按
 * 「上一个整分钟刚过就暂停，等到下一个整分钟之后的那次轮询过完」的办法观察，
 * 单次等待最长约 60 秒，不干等满 75 秒。
 */

const MEMBER_ID = 'fake-member';
/** 插件每 30 秒查一次到点的条目去派活。 */
const POLL_INTERVAL_MS = 30_000;
const MINUTE_MS = 60_000;
/** 该派活的轮询过完后再多看 4 秒，覆盖派活与状态回传的延迟。 */
const WATCH_MARGIN_MS = 4_000;

type TestWindow = Window & {
  fengApp: Window['fengApp'] & {
    dispatchCommand(payload: Record<string, unknown>): Promise<unknown>;
    dispatchRulesCommand(payload: Record<string, unknown>): Promise<unknown>;
  };
};

interface ScheduleProbe {
  readonly id: string;
  readonly cron: string;
  readonly timezone: string;
  readonly text: string;
  readonly memberId: string;
  readonly sessionMode: string;
  readonly catchUp: string;
  readonly paused: boolean;
  readonly lastRun: string | null;
  readonly nextRun: string | null;
  readonly createdAt: string;
}

interface TaskProbe {
  readonly id: string;
  readonly title: string;
}

interface DispatchStateProbe {
  readonly schedules?: readonly ScheduleProbe[];
}

interface DebugState {
  readonly dispatchStates: readonly DispatchStateProbe[];
  readonly taskBoardStates: readonly { readonly tasks: readonly TaskProbe[] }[];
  readonly dispatchNotices: readonly { readonly kind: string; readonly message: string }[];
}

function readDebug(electronApp: ElectronApplication): Promise<DebugState | undefined> {
  return electronApp.evaluate(
    () => (globalThis as typeof globalThis & { __fengAppDebug?: DebugState }).__fengAppDebug,
  );
}

/** 照 m9-dispatch.spec.ts 的办法：不经界面，直接走 preload 白名单发派活指令。 */
async function dispatch(
  page: Page,
  op: string,
  payload: Record<string, unknown> = {},
): Promise<void> {
  await page.evaluate(
    async (command) => {
      await (window as unknown as TestWindow).fengApp.dispatchCommand(command);
    },
    { op, ...payload },
  );
}

/**
 * 派活规则默认没有任何成员，点名 fake-member 会被规则判成「成员不存在」而不派活。
 * 先经 dispatch-rules/command 写一条含 fake-member 的规则，调度派活才有落点。
 */
async function allowFakeMember(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await (window as unknown as TestWindow).fengApp.dispatchRulesCommand({
      op: 'set',
      data: { members: [{ memberId: 'fake-member', enabled: true, maxConcurrent: 2 }] },
    });
  });
}

function schedulesOf(debug: DebugState | undefined): readonly ScheduleProbe[] {
  return debug?.dispatchStates.at(-1)?.schedules ?? [];
}

function schedTaskIds(debug: DebugState | undefined): readonly string[] {
  const tasks = debug?.taskBoardStates.at(-1)?.tasks ?? [];
  return tasks.map((task) => task.id).filter((id) => id.startsWith('sched-'));
}

function noticeCount(debug: DebugState | undefined, kind: string): number {
  return (debug?.dispatchNotices ?? []).filter((notice) => notice.kind === kind).length;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sleepUntil(targetMs: number): Promise<void> {
  return sleep(Math.max(0, targetMs - Date.now()));
}

/** 首窗口先出启动页，握手后才换真界面；连接状态在换页后才出现，别把它当首屏元素等。 */
async function waitForConnected(page: Page, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (
      await page
        .locator('.statusbar[data-connection="已连接"]')
        .isVisible()
        .catch(() => false)
    ) {
      return;
    }
    if (Date.now() >= deadline) {
      await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible({
        timeout: 1_000,
      });
    }
    await page.waitForTimeout(200);
  }
}

/** 加任务前先把秒数推过阈值：这样下一次整分钟不会「刚加完就到点」，等派活的窗口短而确定。 */
async function waitForSecondAtLeast(threshold: number): Promise<void> {
  const now = new Date();
  if (now.getSeconds() >= threshold) {
    return;
  }
  const target = new Date(now);
  target.setSeconds(threshold, 0);
  await sleepUntil(target.getTime());
}

/**
 * 读一次调度表并等它满足条件。schedule-list 每调一次都会推一份新状态，
 * 所以读到的永远是插件刚算出来的 lastRun/nextRun，不吃缓存。
 */
async function pollSchedule(
  page: Page,
  electronApp: ElectronApplication,
  accept: (entry: ScheduleProbe | undefined) => boolean,
  timeoutMs: number,
): Promise<ScheduleProbe> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    await dispatch(page, 'schedule-list');
    // 状态要经基座转到窗口壳才进调试快照，等一拍再读，避免读到上一份。
    await sleep(200);
    const entry = schedulesOf(await readDebug(electronApp))[0];
    if (entry !== undefined && accept(entry)) {
      return entry;
    }
    if (Date.now() >= deadline) {
      throw new Error(
        `等调度条目状态超时（${timeoutMs} 毫秒），最后读到：${JSON.stringify(entry ?? null)}`,
      );
    }
    await sleep(300);
  }
}

/** 等任务中心里的定时任务条数变成期望值；派活的板事件与状态事件不在同一条路上，各等到位再断言。 */
async function waitForSchedTaskCount(
  electronApp: ElectronApplication,
  count: number,
  timeoutMs: number,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const ids = schedTaskIds(await readDebug(electronApp));
    if (ids.length === count) {
      return;
    }
    if (Date.now() >= deadline) {
      throw new Error(
        `等任务中心里的定时任务变成 ${count} 条超时（${timeoutMs} 毫秒），现在有 ${ids.length} 条：${JSON.stringify(ids)}`,
      );
    }
    await sleep(250);
  }
}

test('M19 定时任务：每分钟任务派出一次后暂停就不再派', async () => {
  // 用例里有两段跨整分钟的等待，默认 60 秒的用例超时不够。
  test.setTimeout(180_000);
  const { electronApp, page } = await launchApp();
  try {
    await waitForConnected(page);
    await allowFakeMember(page);

    await waitForSecondAtLeast(45);
    await dispatch(page, 'schedule-add', {
      cron: '* * * * *',
      timezone: 'Asia/Shanghai',
      text: 'M19 e2e 每分钟任务',
      memberId: MEMBER_ID,
      sessionMode: 'new',
      catchUp: 'skip',
    });

    const added = await pollSchedule(page, electronApp, () => true, 20_000);
    expect(added.cron).toBe('* * * * *');
    expect(added.memberId).toBe(MEMBER_ID);
    expect(added.paused).toBe(false);
    expect(added.lastRun).toBeNull();
    expect(added.nextRun).not.toBeNull();

    // 到点派活：状态里的 lastRun 有值，任务中心上多出一条 sched- 任务。
    const firstRun = await pollSchedule(
      page,
      electronApp,
      (entry) => entry !== undefined && entry.lastRun !== null,
      75_000,
    );
    const runAtMs = Date.parse(String(firstRun.lastRun));
    expect(Number.isNaN(runAtMs)).toBe(false);
    await waitForSchedTaskCount(electronApp, 1, 15_000);

    // 刚派完就暂停：此时下一个整分钟还没到，暂停能挡住下一次到点。
    await dispatch(page, 'schedule-pause', { id: added.id });
    const paused = await pollSchedule(page, electronApp, (entry) => entry?.paused === true, 15_000);
    expect(paused.nextRun).toBeNull();
    expect(paused.lastRun).toBe(firstRun.lastRun);

    // 下一个整分钟之后的那次 30 秒轮询，就是「本该派活」的时刻；等它过完再看有没有多派。
    const boundaryMs = Math.ceil((runAtMs + 1) / MINUTE_MS) * MINUTE_MS;
    const dueTickMs =
      runAtMs + Math.ceil((boundaryMs - runAtMs) / POLL_INTERVAL_MS) * POLL_INTERVAL_MS;
    await sleepUntil(dueTickMs + WATCH_MARGIN_MS);
    expect(Date.now()).toBeGreaterThan(dueTickMs);

    const afterPause = await pollSchedule(page, electronApp, () => true, 15_000);
    expect(afterPause.paused).toBe(true);
    expect(afterPause.lastRun).toBe(firstRun.lastRun);
    const debug = await readDebug(electronApp);
    expect(schedTaskIds(debug)).toHaveLength(1);
    expect(noticeCount(debug, 'schedule_running')).toBe(0);
    expect(noticeCount(debug, 'schedule_error')).toBe(0);
  } finally {
    await electronApp.close();
  }
});

test('M19 定时任务：catchUp=latest 关掉应用过两个整分钟再启动只补跑一次', async () => {
  test.setTimeout(240_000);
  const first = await launchApp();
  const dataDir = first.dataDir ?? '';
  let second: Awaited<ReturnType<typeof launchApp>> | undefined;
  try {
    expect(dataDir).not.toBe('');
    await waitForConnected(first.page);
    await allowFakeMember(first.page);

    await dispatch(first.page, 'schedule-add', {
      cron: '* * * * *',
      timezone: 'Asia/Shanghai',
      text: 'M19 e2e 补跑任务',
      memberId: MEMBER_ID,
      sessionMode: 'new',
      catchUp: 'latest',
    });
    const added = await pollSchedule(first.page, first.electronApp, () => true, 20_000);
    expect(added.catchUp).toBe('latest');
    expect(added.lastRun).toBeNull();

    // 从条目锚点（创建时刻）往后数两个整分钟，让两个到点时刻都落在停机窗口里。
    const createdAtMs = Date.parse(added.createdAt);
    expect(Number.isNaN(createdAtMs)).toBe(false);
    const firstBoundaryMs = Math.ceil((createdAtMs + 1) / MINUTE_MS) * MINUTE_MS;
    const secondBoundaryMs = firstBoundaryMs + MINUTE_MS;

    await first.electronApp.close();
    await sleepUntil(secondBoundaryMs + WATCH_MARGIN_MS);
    expect(Date.now()).toBeGreaterThan(secondBoundaryMs);

    // 同一个数据目录再起一次：两次到点都错过了，latest 只会补最近那一次。
    const relaunchAtMs = Date.now();
    second = await launchApp({
      useTempDataDir: false,
      env: { FENG_DATA_DIR: dataDir },
    });
    await waitForConnected(second.page);
    await allowFakeMember(second.page);
    const caughtUp = await pollSchedule(
      second.page,
      second.electronApp,
      (entry) => entry !== undefined && entry.lastRun !== null,
      30_000,
    );
    const catchUpMs = Date.parse(String(caughtUp.lastRun));
    expect(Number.isNaN(catchUpMs)).toBe(false);
    // lastRun 按计划时刻记（63c3539、69e3204）：补的是最近一个已到点的整分钟，记的就是那个整分钟，
    // 不是重启的时刻。重启加上等待连上可能跨过下一分钟（本机实测 18:28:05 起、18:29 才补完），
    // 那一分钟同样落在停机窗口里，补它也算对；所以只限定在重启所在那一分钟到下一分钟之间。
    const relaunchBoundaryMs = Math.floor(relaunchAtMs / MINUTE_MS) * MINUTE_MS;
    expect(catchUpMs).toBeGreaterThanOrEqual(secondBoundaryMs);
    expect(catchUpMs).toBeGreaterThanOrEqual(relaunchBoundaryMs);
    expect(catchUpMs).toBeLessThan(relaunchBoundaryMs + 2 * MINUTE_MS);
    expect(catchUpMs % MINUTE_MS).toBe(0);

    // 只补一次：派活记录只有一条，也没有「上一次还没结束」这类重复补跑的痕迹。
    await waitForSchedTaskCount(second.electronApp, 1, 15_000);
    const debug = await readDebug(second.electronApp);
    expect(schedTaskIds(debug)).toHaveLength(1);
    expect(noticeCount(debug, 'schedule_running')).toBe(0);
    expect(noticeCount(debug, 'schedule_error')).toBe(0);
  } finally {
    await second?.electronApp.close();
  }
});
