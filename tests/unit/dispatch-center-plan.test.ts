import { describe, expect, it } from 'vitest';
import { planRequest } from '../../plugins/dispatch/center-wiring.mjs';
import { planDispatch } from '../../plugins/dispatch-rules/plan.mjs';
import { taskCard, type CenterTask } from '../../plugins/task-board/center.mjs';

/** 跟默认规则一样：「方案」标签认「步骤」这个词，方案类的活先给 Claude；没命中就按先后派给 Marvis。 */
const RULES = {
  version: 1,
  members: [
    {
      memberId: 'claude',
      enabled: true,
      tags: [],
      maxConcurrent: 2,
      keepSession: true,
      modelSelectable: false,
    },
    {
      memberId: 'marvis',
      enabled: true,
      tags: [],
      maxConcurrent: 2,
      keepSession: true,
      modelSelectable: false,
    },
  ],
  taskTags: [
    { id: 'plan', name: '方案', keywords: ['方案', '规划', '计划', 'plan', 'roadmap', '步骤'] },
  ],
  assignmentRules: [
    {
      id: 'plan-to-claude',
      when: { tags: ['plan'] },
      prefer: ['claude'],
      exclusive: false,
      enabled: true,
    },
  ],
  proposalRules: [],
  modelRoutes: [],
  defaultMemberOrder: ['marvis'],
};

function makeTask(extra: Partial<CenterTask> = {}): CenterTask {
  return {
    id: 't1',
    parentId: '',
    title: '把 README 里的错字改掉',
    goal: '错字没了',
    repoPath: 'D:/仓库',
    writeScope: ['README.md'],
    readOnly: false,
    steps: ['找错字', '改掉'],
    verify: '人看一眼',
    stopWhen: '',
    notes: '',
    dependsOn: [],
    order: 0,
    pinnedMember: '',
    sessionPolicy: 'auto',
    taskType: '',
    status: 'open',
    version: 1,
    versionNote: '',
    attempt: 0,
    failures: [],
    claim: null,
    lastMemberId: '',
    lastSessionId: '',
    submission: null,
    review: null,
    stuckReason: '',
    cancelReason: '',
    createdAt: 0,
    updatedAt: 0,
    startedAt: null,
    finishedAt: null,
    segmentStartedAt: null,
    activeMs: 0,
    ...extra,
  } as CenterTask;
}

describe('任务中心交给派活规则的请求', () => {
  it('打标签只看任务自己写的内容：卡片模板里的「步骤：」不再把每件活都打成「方案」', () => {
    const task = makeTask();
    const card = taskCard(task);
    expect(card).toContain('步骤：');
    // 旧做法：整张卡拿去打标签，模板字样「步骤」误中「方案」，派给了 Claude。
    expect(planDispatch(RULES, { text: card, duty: {} }, {}).memberId).toBe('claude');
    const request = planRequest(card, task, { duty: {} });
    expect(request['tagText']).toBe('把 README 里的错字改掉\n错字没了\n找错字\n改掉');
    expect(request['steps']).toEqual(['找错字', '改掉']);
    expect(request['text']).toBe(card);
    const plan = planDispatch(RULES, request, {});
    expect(plan.tags).not.toContain('plan');
    expect(plan.memberId).toBe('marvis');
  });

  it('任务自己写了「方案」才打成方案；点名、在岗和名额照带', () => {
    const task = makeTask({ title: '出一份重构方案', steps: ['看现状', '写出做法'] });
    const request = planRequest(taskCard(task), task, {
      memberId: 'marvis',
      duty: { claude: true },
      capacities: { marvis: 2 },
    });
    expect(request).toMatchObject({
      memberId: 'marvis',
      duty: { claude: true },
      capacities: { marvis: 2 },
    });
    const { memberId: _pinned, ...free } = request;
    void _pinned;
    expect(planDispatch(RULES, free, {}).tags).toContain('plan');
  });

  it('没给任务（老调用）就照全文打标签', () => {
    expect(planRequest('卡片全文', undefined, { duty: {} })).toEqual({
      text: '卡片全文',
      duty: {},
    });
  });
});
