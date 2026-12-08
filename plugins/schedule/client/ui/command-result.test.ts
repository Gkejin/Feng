import { describe, expect, it } from 'vitest';
import type { ScheduleView } from '@feng/contracts';
import {
  failureText,
  isScheduleFailureNotice,
  noReplyOutcome,
  outcomeFromError,
  outcomeFromNotice,
  outcomeFromState,
  startCommand,
} from './command-result';

function entry(id: string, paused = false): ScheduleView {
  return {
    id,
    cron: '0 9 * * *',
    timezone: 'Asia/Shanghai',
    text: `每天早上整理待办（${id}）`,
    memberId: 'feng',
    sessionMode: 'new',
    sessionId: null,
    worktree: null,
    catchUp: 'latest',
    paused,
    createdAt: '2026-12-01T00:00:00.000Z',
    lastRun: null,
    resumedAt: null,
    anchorAt: null,
    nextRun: '2026-12-10T01:00:00.000Z',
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
      text: '还没等到保存的结果。看一眼下面的清单：有这一条就点「取消」收起，没有就再点「保存」',
    });
    const remove = noReplyOutcome(startCommand('schedule-remove', 'a', LIST, '没能删除定时任务'));
    expect(remove.ok).toBe(false);
    expect(remove.ok ? '' : remove.text).toContain('再点一次「删除」');
  });
});
