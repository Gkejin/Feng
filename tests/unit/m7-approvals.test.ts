import { describe, expect, it } from 'vitest';

const {
  APPROVAL_CARD_FIELDS,
  APPROVAL_KEYS,
  EDIT_OPTIONS,
  approveCard,
  approvePlan,
  autoApprove,
  buildCard,
  checkBeforeExecute,
  createApprovalState,
  editCard,
  enqueueCard,
  enqueuePlan,
  holdPlanWrite,
  isAutoApprovable,
  notify,
  rejectCard,
  setInterrupt,
  viewState,
} = await import('../../plugins/approvals/state.mjs');
const { computeCommandHash, normalizeCommand, normalizePaths, verifyBinding } =
  await import('../../plugins/approvals/binding.mjs');

const baseCard = {
  id: 'approval-1',
  taskId: 'task-1',
  approvalId: 'ap-1',
  source: 'member',
  category: 'delete',
  command: 'del C:\\work\\copy\\draft.txt',
  paths: ['C:\\work\\copy\\draft.txt'],
  workCopy: 'C:\\work\\copy',
  reversible: false,
  why: '建议的最小改法',
  ifNot: '不这么做会删错文件',
  alternative: '改成移到副本内回收站',
};

describe('M7 审批服务', () => {
  it('五样字段和键位常量齐全，缺一项就报错', () => {
    expect(APPROVAL_CARD_FIELDS).toEqual([
      'command',
      'paths',
      'workCopy',
      'reversible',
      'why',
      'ifNot',
      'alternative',
    ]);
    expect(APPROVAL_KEYS.approve).toEqual(['Alt+A']);
    expect(APPROVAL_KEYS.reject).toEqual(['Alt+R']);
    expect(APPROVAL_KEYS.safe).toEqual(['Enter']);
    expect(() => buildCard({ ...baseCard, alternative: undefined })).toThrow('审批卡缺字段');
    const card = buildCard(baseCard);
    expect(card.sessionSkipAvailable).toBe(false);
    expect(card.commandHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('批准和拒绝都回传成员决策，删除类不带本次不再询问', () => {
    const state = createApprovalState();
    enqueueCard(state, baseCard);
    const approved = approveCard(state, 'ap-1', '批准执行');
    expect(approved?.status).toBe('approved');
    expect(state.decisions.at(-1)).toMatchObject({ approvalId: 'ap-1', allowed: true });
    expect(state.decisions.at(-1)?.reason).toBe('批准执行');
    expect(approved?.sessionSkipAvailable).toBe(false);

    enqueueCard(state, { ...baseCard, id: 'approval-2', approvalId: 'ap-2' });
    const rejected = rejectCard(state, 'ap-2', '驳回请求');
    expect(rejected?.status).toBe('rejected');
    expect(rejected?.reason).toBe('驳回请求');
    expect(state.decisions.at(-1)).toMatchObject({ approvalId: 'ap-2', allowed: false });
  });

  it('只读且可撤销、范围清楚的动作先做后告知，不占队列', () => {
    expect(isAutoApprovable({ readOnly: true, reversible: true, clearScope: true })).toBe(true);
    expect(isAutoApprovable({ readOnly: true, reversible: false, clearScope: true })).toBe(false);
    const state = createApprovalState();
    const card = autoApprove(state, {
      ...baseCard,
      id: 'approval-ro',
      approvalId: 'ap-ro',
      category: 'read',
      readOnly: true,
      reversible: true,
      clearScope: true,
    });
    expect(card.status).toBe('auto');
    expect(state.queue).toHaveLength(1);
    expect(state.decisions.at(-1)).toMatchObject({ allowed: true, reason: '只读自动放行' });
  });

  it('计划先批准后执行：批准前的写只 held，批准后记 result', () => {
    const state = createApprovalState();
    const plan = enqueuePlan(state, {
      taskId: 'task-plan',
      steps: ['读任务卡', '写两处文件'],
    });
    expect(plan.approved).toBe(false);
    expect(holdPlanWrite(state, plan.id, { command: 'write result.txt' }).held).toBe(true);
    expect(viewState(state)['plans']).toMatchObject([
      { approved: false, held: [{ command: 'write result.txt' }] },
    ]);
    expect(approvePlan(state, plan.id)?.approved).toBe(true);
    expect(holdPlanWrite(state, plan.id, { command: 'write result.txt' }).held).toBe(false);
  });

  it('同类动作三个合并成一张卡', () => {
    const state = createApprovalState();
    for (const index of [1, 2, 3]) {
      enqueueCard(state, {
        ...baseCard,
        id: `approval-${index}`,
        approvalId: `ap-${index}`,
        category: 'config',
      });
    }
    expect(state.queue).toHaveLength(1);
    expect(state.queue[0]?.merged).toBe(3);
  });

  it('输入或读 diff 时通知延迟到停顿', () => {
    const state = createApprovalState();
    setInterrupt(state, 'typing', true);
    expect(notify(state, { taskId: 'task-1', category: 'plan', message: '稍后' }).delayed).toBe(
      true,
    );
    setInterrupt(state, 'typing', false);
    setInterrupt(state, 'diff', true);
    expect(notify(state, { taskId: 'task-1', category: 'plan', message: '稍后' }).delayed).toBe(
      true,
    );
    setInterrupt(state, 'diff', false);
    expect(notify(state, { taskId: 'task-1', category: 'plan', message: '现在' }).delayed).toBe(
      false,
    );
  });

  it('编辑只给固定选项，改完回到待批', () => {
    const state = createApprovalState();
    enqueueCard(state, baseCard);
    approveCard(state, 'ap-1');
    const card = editCard(state, 'ap-1', {
      option: '缩小到指定文件',
      paths: ['C:\\work\\copy\\safe.txt'],
    });
    expect(card?.status).toBe('pending');
    expect(card?.edit?.option).toBe('缩小到指定文件');
    expect(EDIT_OPTIONS).toEqual(['改路径', '改参数', '缩小到指定文件']);
  });
});

describe('M7 审批对象哈希绑定', () => {
  const request = {
    command: 'write C:\\work\\copy\\result.txt',
    paths: ['C:\\work\\copy\\result.txt', 'C:\\work\\copy\\note.txt'],
    workCopy: 'C:\\work\\copy',
  };

  it('同一命令、同一路径集合、同一工作副本哈希稳定', () => {
    expect(normalizePaths(['b', './a', 'a'])).toEqual(['a', 'b']);
    expect(normalizeCommand('  write   result.txt  ')).toBe('write result.txt');
    const first = computeCommandHash(request);
    const reordered = computeCommandHash({
      command: 'write   C:\\work\\copy\\result.txt',
      paths: ['C:\\work\\copy\\note.txt', 'C:\\work\\copy\\result.txt'],
      workCopy: 'C:\\work\\copy\\',
    });
    expect(first).toBe(reordered);
    expect(verifyBinding(request, first)).toBe(true);
    expect(verifyBinding(request, '0'.repeat(64))).toBe(false);
  });

  it('命令改一个字符就哈希不同', () => {
    const changed = { ...request, command: request.command.replace('result', 'resolt') };
    expect(computeCommandHash(changed)).not.toBe(computeCommandHash(request));
  });

  it('批准 A 执行 B：打回待批，并用同一 approval_id 留两条审计决策', () => {
    const state = createApprovalState();
    enqueueCard(state, { ...baseCard, ...request, approvalId: 'ap-bind' });
    approveCard(state, 'ap-bind');
    expect(state.decisions.at(-1)?.allowed).toBe(true);
    const result = checkBeforeExecute(state, 'ap-bind', {
      ...request,
      command: 'write C:\\work\\copy\\other.txt',
    });
    expect(result.allowed).toBe(false);
    expect(result.card?.status).toBe('pending');
    expect(state.decisions).toHaveLength(2);
    expect(state.decisions[1]).toMatchObject({ approvalId: 'ap-bind', allowed: false });
  });

  it('批准 A 执行 A：放行并执行', () => {
    const state = createApprovalState();
    const card = buildCard({ ...baseCard, ...request, approvalId: 'ap-ok' });
    card.commandHash = computeCommandHash(request);
    state.queue.push(card);
    approveCard(state, 'ap-ok');
    const result = checkBeforeExecute(state, 'ap-ok', request);
    expect(result.allowed).toBe(true);
    expect(result.card?.status).toBe('executed');
  });
});
