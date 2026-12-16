// 走查 80：定时任务列表一行只放最要紧的——做什么、几点、派给谁、状态点；不写时区名。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SCHEDULE_LOCAL_TIMEZONE } from '../../packages/contracts/src/index';
import {
  patchOf,
  addPayloadOf,
  draftOf,
  stepChoice,
} from '../../plugins/schedule/client/ui/editor-draft';
import { readSchedules, type ScheduleItem } from '../../plugins/schedule/client/ui/schedule-data';
import {
  NO_TEXT_TITLE,
  nextText,
  rowView,
  whenOf,
} from '../../plugins/schedule/client/ui/schedule-row';

const NOW = new Date(2026, 11, 16, 8, 0).getTime();

function raw(more: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 's1',
    name: null,
    cron: '0 9 * * *',
    timezone: SCHEDULE_LOCAL_TIMEZONE,
    text: '只回一句「定时任务跑了」加当前时间',
    memberId: 'feng',
    sessionMode: 'new',
    sessionId: null,
    worktree: null,
    catchUp: 'latest',
    paused: false,
    createdAt: '2026-12-01T00:00:00.000Z',
    lastRun: null,
    resumedAt: null,
    anchorAt: null,
    nextRun: new Date(2026, 11, 16, 9, 0).toISOString(),
    ...more,
  };
}

function itemOf(more: Record<string, unknown> = {}): ScheduleItem {
  const [item] = readSchedules([raw(more)]);
  if (item === undefined) throw new Error('读不出这一条');
  return item;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('一行显示什么', () => {
  it('没名字用「做什么」那句当标题；有名字用名字，全文进悬停', () => {
    expect(rowView(itemOf(), NOW).title).toBe('只回一句「定时任务跑了」加当前时间');
    const named = rowView(itemOf({ name: '  测试用定时任务 ' }), NOW);
    expect(named.title).toBe('测试用定时任务');
    expect(named.titleHint).toBe('只回一句「定时任务跑了」加当前时间');
    expect(rowView(itemOf({ text: '  ' }), NOW).title).toBe(NO_TEXT_TITLE);
  });

  it('几点写人话「每天 9:00」，认不出的写「自定义时间」原写法进悬停', () => {
    const view = rowView(itemOf(), NOW);
    expect(view.when).toBe('每天 9:00');
    expect(view.whenRaw).toBe('');
    expect(whenOf('*/7 3-5 * 2 *')).toEqual({ text: '自定义时间', raw: '*/7 3-5 * 2 *' });
    expect(whenOf('')).toEqual({ text: '自定义时间', raw: '' });
  });

  it('派给谁按名单写名字，名单里没有的写「未知成员」', () => {
    expect(rowView(itemOf(), NOW).memberName).toBe('风');
    expect(rowView(itemOf({ memberId: 'gone-member' }), NOW).memberName).toBe('未知成员');
  });

  it('不写时区名：本机的、老条目存的 IANA 时区都只照显示时间', () => {
    for (const timezone of [SCHEDULE_LOCAL_TIMEZONE, 'Asia/Manila', 'America/New_York']) {
      const view = rowView(itemOf({ timezone }), NOW);
      const shown = [view.title, view.when, view.whenRaw, view.status.label, view.next].join(' ');
      expect(shown).not.toMatch(/时间（|标准时间|Asia\/|America\/|UTC|GMT/u);
      expect(view.when).toBe('每天 9:00');
    }
  });

  it('补不补做、下一次不挂在行上：下一次只给点开那块，暂停写「已暂停」', () => {
    const item = itemOf();
    expect(nextText(item, NOW)).toBe('今天 09:00');
    expect(nextText(itemOf({ paused: true }), NOW)).toBe('已暂停');
    expect(nextText(itemOf({ nextRun: null }), NOW)).toContain('排不出来');
    const view = rowView(item, NOW);
    expect(Object.values(view).join(' ')).not.toMatch(/补做|补跑|改成不补/u);
  });
});

describe('状态点取值', () => {
  it('没跑过：never，念「还没跑过」', () => {
    expect(rowView(itemOf(), NOW).status).toEqual({ kind: 'never', label: '还没跑过' });
  });

  it('只有老记账 lastRun、没有运行记录：ran，说上次什么时候跑过', () => {
    const status = rowView(
      itemOf({ lastRun: new Date(2026, 11, 15, 22, 11).toISOString() }),
      NOW,
    ).status;
    expect(status).toEqual({ kind: 'ran', label: '上次 昨天 22:11 跑过' });
  });

  it('看最新那次：在跑、做完、没做成（带原因）', () => {
    const at = new Date(2026, 11, 16, 7, 30).toISOString();
    const runOf = (status: string, more: Record<string, unknown> = {}) => ({
      id: `r-${status}`,
      scheduleId: 's1',
      taskId: `r-${status}`,
      sessionId: 'sched-s1-1',
      trigger: 'resume',
      plannedAt: at,
      startedAt: at,
      status,
      finishedAt: null,
      result: null,
      error: null,
      ...more,
    });
    expect(rowView(itemOf({ runs: [runOf('running')] }), NOW).status).toEqual({
      kind: 'running',
      label: '正在跑（点「继续」时跑的，今天 07:30 开始）',
    });
    expect(rowView(itemOf({ runs: [runOf('done')] }), NOW).status).toEqual({
      kind: 'done',
      label: '上次 今天 07:30 做完了',
    });
    expect(
      rowView(itemOf({ runs: [runOf('failed', { error: '成员说没做完' })] }), NOW).status,
    ).toEqual({ kind: 'failed', label: '上次 今天 07:30 没做成：成员说没做完' });
  });
});

describe('数据按外部数据收', () => {
  it('不是数组按空清单；坏条目丢掉，别的照常', () => {
    expect(readSchedules(undefined)).toEqual([]);
    const items = readSchedules([null, { id: '' }, 'x', raw({ id: 'ok' })]);
    expect(items.map((item) => item.id)).toEqual(['ok']);
  });

  it('字段类型不对按空值；补做选项认不出按不补；运行记录坏一次只丢这一次', () => {
    const [item] = readSchedules([
      raw({
        name: 3,
        text: null,
        catchUp: 'sometimes',
        paused: 'yes',
        runs: [{ id: 'bad', trigger: 'whenever', status: 'done' }, 'x'],
      }),
    ]);
    expect(item?.name).toBe('');
    expect(item?.text).toBe('');
    expect(item?.catchUp).toBe('skip');
    expect(item?.paused).toBe(false);
    expect(item?.runs).toEqual([]);
  });
});

describe('新建、改发什么', () => {
  it('新建一律按本机时区存，不写死某个时区名', () => {
    const payload = addPayloadOf({
      name: ' 日报 ',
      text: ' 汇总 ',
      memberId: 'feng',
      cron: '0 9 * * *',
      catchUp: 'skip',
    });
    expect(payload).toMatchObject({
      name: '日报',
      text: '汇总',
      timezone: SCHEDULE_LOCAL_TIMEZONE,
      catchUp: 'skip',
    });
  });

  it('改的时候只发改过的；一项没改发空的；老条目改了时间才顺手换成本机时区', () => {
    const old = itemOf({ timezone: 'Asia/Manila' });
    expect(patchOf(old, draftOf(old))).toEqual({});
    expect(patchOf(old, { ...draftOf(old), catchUp: 'skip' })).toEqual({ catchUp: 'skip' });
    expect(patchOf(old, { ...draftOf(old), cron: '30 8 * * *' })).toEqual({
      cron: '30 8 * * *',
      timezone: SCHEDULE_LOCAL_TIMEZONE,
    });
    const local = itemOf();
    expect(patchOf(local, { ...draftOf(local), cron: '30 8 * * *', name: '早报' })).toEqual({
      name: '早报',
      cron: '30 8 * * *',
    });
  });

  it('补做选项单选组按方向键换选，到头绕回，Home、End 选头尾，别的键不管', () => {
    const options = ['latest', 'skip'] as const;
    expect(stepChoice(options, 'latest', 'ArrowRight')).toBe('skip');
    expect(stepChoice(options, 'skip', 'ArrowDown')).toBe('latest');
    expect(stepChoice(options, 'latest', 'ArrowUp')).toBe('skip');
    expect(stepChoice(options, 'skip', 'Home')).toBe('latest');
    expect(stepChoice(options, 'latest', 'End')).toBe('skip');
    expect(stepChoice(options, 'latest', 'Tab')).toBeNull();
    expect(stepChoice([], 'latest', 'ArrowRight')).toBeNull();
  });
});
