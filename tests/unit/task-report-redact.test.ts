import { describe, expect, it } from 'vitest';

/** .mjs 源码在测试里显式写签名，免得 ESLint 把整条链当 any。 */
interface TaskDiary {
  readonly date: string;
  readonly filename: string;
  readonly text: string;
}
interface ReportsLike {
  readonly handoff: string;
  readonly changes: string;
  readonly diary: TaskDiary;
}
interface ReportApi {
  buildTaskReports: (
    this: void,
    center: { tasks: Record<string, unknown>[] },
    now?: number,
  ) => ReportsLike;
}

const { buildTaskReports } = (await import(
  new URL('../../plugins/task-board/report.mjs', import.meta.url).href
)) as unknown as ReportApi;

// 假令牌照 @feng/redact 单测里认得的 openai-key 格式造，占位值，不是真凭据；
// 源码里分开写，避免提交钩子把测试样本当真密钥拦下。
const token = (tail: string) => `sk-${tail}`;
const GOAL_TOKEN = token('AAAABBBBCCCC1111');
const SUMMARY_TOKEN = token('DDDDEEEEFFFF22222');
const REVIEW_TOKEN = token('GGGGHHHHIIII333333');
const SECRETS = [GOAL_TOKEN, SUMMARY_TOKEN, REVIEW_TOKEN] as const;
const NORMAL_TEXT = '普通说明照旧保留';
const NOW = new Date(2026, 10, 29, 12).getTime();

describe('任务中心三份全文导出前过 redact', () => {
  it('任务正文、交回摘要、验收备注里的令牌在三份里都不留原文，正常文字不受影响', () => {
    const center = {
      tasks: [
        {
          id: 't-secret',
          title: '脱敏测试任务',
          status: 'accepted',
          statusLabel: '已完成',
          taskType: '开发',
          lastMemberId: 'feng',
          goal: `目标 ${NORMAL_TEXT} ${GOAL_TOKEN}`,
          activeMs: 60_000,
          segmentStartedAt: null,
          finishedAt: NOW,
          submission: {
            summary: `交回 ${NORMAL_TEXT} ${SUMMARY_TOKEN}`,
            changedFiles: ['src/a.ts'],
            artifacts: [
              {
                path: 'docs/交付.md',
                absolutePath: 'D:/副本/docs/交付.md',
                type: '文档',
                description: NORMAL_TEXT,
              },
            ],
          },
          review: { note: `验收 ${NORMAL_TEXT} ${REVIEW_TOKEN}` },
          readOnly: false,
        },
      ],
    };
    const reports = buildTaskReports(center, NOW);
    const all = [reports.handoff, reports.changes, reports.diary.text].join('\n');

    for (const token of SECRETS) {
      expect(all).not.toContain(token);
    }
    expect(reports.handoff).toContain(`«redacted ${GOAL_TOKEN.length} chars»`);
    expect(reports.handoff).toContain(`«redacted ${SUMMARY_TOKEN.length} chars»`);
    expect(reports.handoff).toContain(`«redacted ${REVIEW_TOKEN.length} chars»`);
    expect(reports.changes).toContain(`«redacted ${SUMMARY_TOKEN.length} chars»`);
    expect(reports.diary.text).toContain(`«redacted ${SUMMARY_TOKEN.length} chars»`);
    expect(all).toContain(NORMAL_TEXT);
    expect(reports.handoff).toContain('docs/交付.md');
    expect(reports.changes).toContain('docs/交付.md');
  });
});
