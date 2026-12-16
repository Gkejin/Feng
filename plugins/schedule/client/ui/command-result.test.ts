import { describe, expect, it } from 'vitest';
import {
  failureText,
  isScheduleFailureNotice,
  noReplyOutcome,
  outcomeFromError,
  outcomeFromNotice,
  outcomeFromReceipt,
  outcomeFromState,
  resumeNoteOf,
  startCommand,
} from './command-result';
import type { RunItem, ScheduleItem } from './schedule-data';

function run(id: string): RunItem {
  return {
    id,
    sessionId: id,
    trigger: 'manual',
    status: 'running',
    plannedAt: 0,
    startedAt: 0,
    finishedAt: null,
    result: '',
    error: '',
  };
}

function entry(id: string, paused = false, more: Partial<ScheduleItem> = {}): ScheduleItem {
  return {
    id,
    name: '',
    cron: '0 9 * * *',
    timezone: 'Asia/Shanghai',
    text: `每天早上整理待办（${id}）`,
    memberId: 'feng',
    catchUp: 'latest',
    paused,
    lastRun: Number.NaN,
    nextRun: Date.parse('2026-12-10T01:00:00.000Z'),
    runs: [],
    ...more,
  };
}

const LIST = [entry('a'), entry('b', true)];

describe('定时任务命令成没成', () => {
  it('按钮忙的记号照旧：新建 add，暂停继续 toggle:条目，删除 remove:条目', () => {
    expect(startCommand('schedule-add', '', LIST, '没能保存定时任务').key).toBe('add');
    expect(startCommand('schedule-pause', 'a', LIST, '没能暂停定时任务').key).toBe('toggle:a');
    expect(startCommand('schedule-resume', 'b', LIST, '没能继续定时任务').key).toBe('toggle:b');
    expect(startCommand('schedule-remove', 'a', LIST, '没能删除定时任务').key).toBe('remove:a');
  });

  it('保存：清单里多出一条才算成；推来的还是老清单就接着等', () => {
    const command = startCommand('schedule-add', '', LIST, '没能保存定时任务');
    expect(outcomeFromState(command, LIST)).toBeNull();
    expect(outcomeFromState(command, [...LIST, entry('c')])).toEqual({ ok: true });
  });

  it('暂停、继续：那一条状态真的变了才算成', () => {
    const pause = startCommand('schedule-pause', 'a', LIST, '没能暂停定时任务');
    expect(outcomeFromState(pause, LIST)).toBeNull();
    expect(outcomeFromState(pause, [entry('a', true), entry('b', true)])).toEqual({ ok: true });
    const resume = startCommand('schedule-resume', 'b', LIST, '没能继续定时任务');
    expect(outcomeFromState(resume, LIST)).toBeNull();
    expect(outcomeFromState(resume, [entry('a'), entry('b')])).toEqual({ ok: true });
  });

  it('删除：那一条从清单里没了才算成', () => {
    const command = startCommand('schedule-remove', 'a', LIST, '没能删除定时任务');
    expect(outcomeFromState(command, LIST)).toBeNull();
    expect(outcomeFromState(command, [entry('b', true)])).toEqual({ ok: true });
  });

  it('等结果时来了定时任务报错：算这条没成，表单里写「没能保存定时任务：原因。再试一次」', () => {
    const command = startCommand('schedule-add', '', LIST, '没能保存定时任务');
    expect(
      outcomeFromNotice(command, {
        kind: 'schedule_storage',
        message: '调度存档写入失败，调度指令未执行：磁盘满了',
      }),
    ).toEqual({
      ok: false,
      text: '没能保存定时任务：调度存档写入失败，调度指令未执行：磁盘满了。再试一次',
    });
    const remove = startCommand('schedule-remove', 'a', LIST, '没能删除定时任务');
    expect(
      outcomeFromNotice(remove, {
        kind: 'schedule_error',
        message: '任务安排没能完成：找不到调度条目（a）',
      }),
    ).toEqual({
      ok: false,
      text: '没能删除定时任务：任务安排没能完成：找不到调度条目（a）。再试一次',
    });
  });

  it('别的提示（派活暂停之类）跟这条命令无关，不算没成', () => {
    const command = startCommand('schedule-pause', 'a', LIST, '没能暂停定时任务');
    expect(
      outcomeFromNotice(command, { kind: 'dispatch_paused', message: '派活暂停了' }),
    ).toBeNull();
    expect(isScheduleFailureNotice('schedule_skipped')).toBe(false);
    expect(isScheduleFailureNotice('schedule_error')).toBe(true);
    expect(isScheduleFailureNotice('schedule_storage')).toBe(true);
  });

  it('命令没送到：原因照写；原因末尾的句号不重复，空原因也有下一步', () => {
    const command = startCommand('schedule-resume', 'b', LIST, '没能继续定时任务');
    expect(outcomeFromError(command, '风的后台服务暂时无法响应操作。')).toEqual({
      ok: false,
      text: '没能继续定时任务：风的后台服务暂时无法响应操作。再试一次',
    });
    expect(failureText('没能保存定时任务', '  ')).toBe('没能保存定时任务。再试一次');
  });

  it('半分钟还认不出：不说没成，请人看一眼清单再决定', () => {
    const add = noReplyOutcome(startCommand('schedule-add', '', LIST, '没能保存定时任务'));
    expect(add).toEqual({
      ok: false,
      text: '还没等到保存的结果。看一眼清单：有这一条就点「取消」收起，没有就再点「保存」',
    });
    const remove = noReplyOutcome(startCommand('schedule-remove', 'a', LIST, '没能删除定时任务'));
    expect(remove.ok).toBe(false);
    expect(remove.ok ? '' : remove.text).toContain('再删一次');
    const runNow = noReplyOutcome(startCommand('schedule-run-now', 'a', LIST, '没跑起来'));
    expect(runNow.ok ? '' : runNow.text).toContain('历次结果');
  });

  it('立即跑一次：那一条多出一次运行才算成；还是原来那几次就接着等', () => {
    const before = [entry('a', false, { runs: [run('old')] })];
    const command = startCommand('schedule-run-now', 'a', before, '「甲」没跑起来');
    expect(command.key).toBe('run:a');
    expect(outcomeFromState(command, before)).toBeNull();
    expect(
      outcomeFromState(command, [entry('a', false, { runs: [run('new'), run('old')] })]),
    ).toEqual({ ok: true });
  });

  it('改任务：改的字段在清单里都对上才算成；名字两头空白不算差别；条目没了算没成', () => {
    const command = startCommand('schedule-update', 'a', LIST, '没能改定时任务', {
      name: ' 日报 ',
      cron: '30 8 * * *',
    });
    expect(command.key).toBe('update:a');
    expect(outcomeFromState(command, LIST)).toBeNull();
    expect(
      outcomeFromState(command, [entry('a', false, { name: '日报', cron: '30 8 * * *' })]),
    ).toEqual({ ok: true });
    expect(outcomeFromState(command, [entry('b')])).toEqual({
      ok: false,
      text: '没能改定时任务：这一条已经不在了。再试一次',
    });
  });

  it('回执带 ok:false：就是这条没成，原因照写；不带的回执不算数', () => {
    const command = startCommand('schedule-run-now', 'a', LIST, '「甲」没跑起来');
    expect(
      outcomeFromReceipt(command, {
        ok: false,
        error: '「甲」派给的成员正忙或额度不够，这次没跑：等成员空了再点',
      }),
    ).toEqual({
      ok: false,
      text: '「甲」没跑起来：「甲」派给的成员正忙或额度不够，这次没跑：等成员空了再点。再试一次',
    });
    expect(outcomeFromReceipt(command, { schedules: [] } as { ok?: unknown })).toBeNull();
    expect(outcomeFromReceipt(command, { ok: false })).toEqual({
      ok: false,
      text: '「甲」没跑起来。再试一次',
    });
  });

  it('等「继续」时来了「已继续，这次没跑」的提示：记下来写在那一条下面，不算没成', () => {
    const resume = startCommand('schedule-resume', 'b', LIST, '没能继续定时任务');
    const notice = {
      kind: 'schedule_running',
      message: '「甲」已继续，派活整体暂停着，这次没跑：先恢复派活再点',
    };
    expect(resumeNoteOf(resume, notice)).toBe(notice.message);
    expect(outcomeFromNotice(resume, notice)).toBeNull();
    const pause = startCommand('schedule-pause', 'a', LIST, '没能暂停定时任务');
    expect(resumeNoteOf(pause, notice)).toBe('');
  });
});
