import { describe, expect, it } from 'vitest';
import {
  accept,
  claim,
  createCenter,
  publish,
  submit,
  viewCenter,
} from '../../plugins/task-board/center.mjs';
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

  it('主会话自做的验收后记成自做：报表单列「主助手自做」行，不拉低成员的耗时', () => {
    const now = 1_000_000;
    const center = createCenter();
    const scheduler = { role: 'scheduler' } as const;
    const dispatcher = { role: 'dispatcher' } as const;
    const leaf = (title: string, writeScope: string[]) => ({
      title,
      goal: '能跑',
      repoPath: '',
      writeScope,
      steps: ['改'],
      verify: '看',
    });
    const mine = publish(center, scheduler, leaf('主会话自己收尾', ['src/self/a.ts']), now).task!
      .id;
    expect(
      accept(center, scheduler, { taskId: mine, note: '主会话做完，提交 abc1234' }, now).error,
    ).toBe('');

    const theirs = publish(center, scheduler, leaf('成员做的', ['src/member/b.ts']), now).task!.id;
    claim(center, dispatcher, { memberId: 'feng', sessionId: 'feng-s1', taskId: theirs }, now);
    submit(
      center,
      dispatcher,
      { taskId: theirs, changedFiles: ['src/member/b.ts'] },
      now + 120_000,
    );
    accept(center, scheduler, { taskId: theirs }, now + 120_001);

    const theirs2 = publish(center, scheduler, leaf('成员做的第二件', ['src/member/c.ts']), now)
      .task!.id;
    claim(center, dispatcher, { memberId: 'feng', sessionId: 'feng-s1', taskId: theirs2 }, now);
    submit(
      center,
      dispatcher,
      { taskId: theirs2, changedFiles: ['src/member/c.ts'] },
      now + 60_000,
    );
    accept(center, scheduler, { taskId: theirs2 }, now + 60_001);

    const view = viewCenter(center, now + 120_001);
    expect(view.tasks.find((task) => task.id === mine)?.doneBySelf).toBe(true);
    // 报表函数收的是纯记录数组；把视图里的任务摊成新对象传进去，内容一致，类型是记录。
    const reports = buildTaskReports(
      { tasks: view.tasks.map((task) => ({ ...task })) },
      now + 120_001,
    );
    // 成员那行只算两件成员自己的 180000 毫秒，自做件的耗时没并进来。
    expect(reports.stats.byMember.find((row) => row.name === 'feng')).toMatchObject({
      tasks: 2,
      accepted: 2,
      activeMs: 180_000,
    });
    // 自做件单列在「主助手自做」一行。
    expect(reports.stats.byMember.find((row) => row.name === '主助手自做')).toMatchObject({
      tasks: 1,
      accepted: 1,
    });
    expect(reports.stats.byMember).toHaveLength(2);
    expect(reports.handoff).toContain('验收：主会话做完，提交 abc1234');
    // 自做件在交接里挂在「未派」下，成员的活照旧挂在自己名下。
    expect(reports.handoff).toContain('成员：未派');
    expect(reports.handoff).toContain('成员：feng');
    expect(reports.changes).toContain('## t1 主会话自己收尾');
    expect(reports.changes).toContain('## t2 成员做的');
    expect(reports.changes).toContain('## t3 成员做的第二件');
  });
});
