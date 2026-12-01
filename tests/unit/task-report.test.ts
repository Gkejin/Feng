import { describe, expect, it } from 'vitest';
import { buildDailyDiary, buildTaskReports } from '../../plugins/task-board/report.mjs';

describe('任务统计与交接导出', () => {
  it('执行时长不含等待，用量未上报不写成 0，改动清单只收已完成任务', () => {
    const reports = buildTaskReports(
      {
        tasks: [
          {
            id: 't1',
            title: '改代码',
            status: 'accepted',
            statusLabel: '已完成',
            taskType: '开发',
            lastMemberId: 'feng',
            goal: '能跑',
            activeMs: 120000,
            segmentStartedAt: null,
            submission: {
              summary: '改好了',
              changedFiles: ['src/a.ts', 'docs/交付.md'],
              artifacts: [
                {
                  path: 'docs/交付.md',
                  absolutePath: 'D:/副本/t1/docs/交付.md',
                  type: '文档',
                  description: '程序从工作目录收集的新文档',
                },
              ],
            },
            review: { note: '通过' },
            readOnly: false,
            usage: {
              input: 100,
              cost: 0.2,
              currency: 'CNY',
              tokenReported: true,
              costReported: true,
            },
          },
          {
            id: 't2',
            title: '在查',
            status: 'claimed',
            statusLabel: '进行中',
            taskType: '调研',
            lastMemberId: 'marvis',
            goal: '查清',
            activeMs: 60000,
            segmentStartedAt: 1000,
            submission: null,
            review: null,
            readOnly: true,
            usage: { input: 0, cost: 0, currency: '', tokenReported: false, costReported: false },
          },
        ],
      },
      61000,
    );
    expect(reports.stats.byMember.find((row) => row.name === 'feng')).toMatchObject({
      tasks: 1,
      accepted: 1,
      activeMs: 120000,
      input: 100,
    });
    expect(reports.stats.byMember.find((row) => row.name === 'marvis')).toMatchObject({
      activeMs: 120000,
      tokenReported: false,
    });
    expect(reports.handoff).toContain('token 未上报');
    expect(reports.handoff).toContain('src/a.ts');
    expect(reports.handoff).toContain('docs/交付.md（文档，D:/副本/t1/docs/交付.md）');
    expect(reports.changes).toContain('新产物：docs/交付.md');
    expect(reports.changes).toContain('改代码');
    expect(reports.changes).not.toContain('在查');
  });

  it('今日日记只收当天任务，并写出结果与改动', () => {
    const today = new Date(2026, 10, 29, 12);
    const diary = buildDailyDiary(
      {
        tasks: [
          {
            title: '今天的活',
            statusLabel: '已完成',
            taskType: '开发',
            lastMemberId: 'feng',
            activeMs: 60000,
            finishedAt: today.getTime(),
            submission: { summary: '做完了', changedFiles: ['a.ts'] },
          },
          {
            title: '昨天的活',
            statusLabel: '已完成',
            finishedAt: new Date(2026, 10, 28, 12).getTime(),
          },
        ],
      },
      today,
    );
    expect(diary.filename).toBe('风-日记-2026-11-29.md');
    expect(diary.text).toContain('今天的活');
    expect(diary.text).toContain('a.ts');
    expect(diary.text).not.toContain('昨天的活');
  });
});
