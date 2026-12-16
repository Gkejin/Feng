// 问答卡（走查 99）：一次一题的翻页文字、字母键挑选项、推荐标、多选、其他回答、全部发送前核对、跳过倒计时；
// 卡上的 questionFields 按外部数据收，计划定了以后那一行怎么写。
import { describe, expect, it } from 'vitest';
import { QUESTION_SKIPPED_REASON, questionFieldsFrom } from '@feng/contracts';
import {
  AWAITING_INPUT_LABEL,
  sessionsAwaitingInput,
  type ApprovalCard,
  type PlanCardData,
} from '@host';
import { OTHER, submittedAnswers } from '../../plugins/approvals/client/ui/question-answers';
import {
  choiceRows,
  clampPage,
  firstProblem,
  isPicked,
  OTHER_LABEL,
  pageLabel,
  pickRow,
  questionSettledHead,
  rowForKey,
  skipText,
  yesNoField,
} from '../../plugins/approvals/client/ui/question-paging';
import { parseQuestionFields } from '../../plugins/approvals/client/ui/question-parse';
import { parseCard } from '../../plugins/approvals/client/ui/queue';
import { planSettledHead } from '../../plugins/approvals/client/ui/plan-state';

const fields = questionFieldsFrom({
  type: 'object',
  properties: {
    pick: {
      type: 'string',
      title: '用哪个库',
      enum: ['a', 'b', 'c'],
      'x-feng-recommended': 'b',
      'x-feng-other': true,
    },
    many: { type: 'array', title: '要哪些', items: { type: 'string', enum: ['x', 'y'] } },
    note: { type: 'string', title: '还有什么' },
  },
  required: ['pick', 'many'],
});
const [pick, many, note] = fields;
if (pick === undefined || many === undefined || note === undefined) throw new Error('题目没收全');

describe('问答卡翻页', () => {
  it('写「第 n 项，共 m 项」，只有一题时不出翻页那行', () => {
    expect(pageLabel(0, 3)).toBe('第 1 项，共 3 项');
    expect(pageLabel(2, 3)).toBe('第 3 项，共 3 项');
    expect(pageLabel(0, 1)).toBeNull();
    expect(pageLabel(0, 0)).toBeNull();
  });

  it('翻页不越界', () => {
    expect(clampPage(-1, 3)).toBe(0);
    expect(clampPage(5, 3)).toBe(2);
    expect(clampPage(1, 0)).toBe(0);
  });
});

describe('选项和字母键', () => {
  it('选项按 A、B、C 标字母，推荐项带推荐，其他回答排最后', () => {
    const rows = choiceRows(pick);
    expect(rows.map((row) => row.letter)).toEqual(['A', 'B', 'C', 'D']);
    expect(rows.filter((row) => row.recommended).map((row) => row.value)).toEqual(['b']);
    expect(rows.at(-1)).toMatchObject({ label: OTHER_LABEL, other: true, value: OTHER });
  });

  it('成员没让自己写时没有其他回答那行', () => {
    expect(choiceRows(many).some((row) => row.other)).toBe(false);
  });

  it('按字母键挑：大小写都认，带 Alt、Ctrl 的不算，没那么多项回 -1', () => {
    const rows = choiceRows(pick);
    expect(rowForKey('b', rows, {})).toBe(1);
    expect(rowForKey('C', rows, {})).toBe(2);
    expect(rowForKey('a', rows, { alt: true })).toBe(-1);
    expect(rowForKey('a', rows, { ctrl: true })).toBe(-1);
    expect(rowForKey('z', rows, {})).toBe(-1);
    expect(rowForKey('Enter', rows, {})).toBe(-1);
  });

  it('单选换成新挑的那项，多选能勾几项、再按一次去掉', () => {
    expect(pickRow(pick, 'a', 'b')).toBe('b');
    let value = pickRow(many, [], 'x');
    value = pickRow(many, value, 'y');
    expect(value).toEqual(['x', 'y']);
    expect(isPicked(many, value, 'x')).toBe(true);
    expect(pickRow(many, value, 'x')).toEqual(['y']);
  });

  it('是非题画成「是」「否」两块，挑了记成是非', () => {
    const [flag] = questionFieldsFrom({
      type: 'object',
      properties: { ok: { type: 'boolean', title: '要不要' } },
    });
    if (flag === undefined) throw new Error('是非题没收到');
    expect(choiceRows(flag).map((row) => row.label)).toEqual(['是', '否']);
    expect(pickRow(flag, undefined, 'false')).toBe(false);
    expect(isPicked(flag, false, 'false')).toBe(true);
  });
});

describe('全部发送前核对', () => {
  it('没答的题说清是第几项', () => {
    const problem = firstProblem(fields, { pick: 'a' }, {});
    expect(problem?.index).toBe(1);
    expect(problem?.message.startsWith('第 2 项：')).toBe(true);
  });

  it('选了其他回答却没写，说要写上再发', () => {
    const problem = firstProblem(fields, { pick: OTHER, many: ['x'] }, { pick: '  ' });
    expect(problem?.index).toBe(0);
    expect(problem?.message).toContain(OTHER_LABEL);
  });

  it('都答了回 null；其他回答换成自己写的那句交出去', () => {
    const answers = { pick: OTHER, many: ['y'] };
    const others = { pick: '用自己写的' };
    expect(firstProblem(fields, answers, others)).toBeNull();
    expect(submittedAnswers(fields, answers, others)).toEqual({
      pick: '用自己写的',
      many: ['y'],
    });
  });

  it('只有一题时不写「第 1 项」', () => {
    const problem = firstProblem([pick], {}, {});
    expect(problem?.message.startsWith('第')).toBe(false);
  });
});

describe('跳过倒计时', () => {
  const now = 1_000_000;
  it('设置是 0（卡上没有 skipAt）不显示', () => {
    expect(skipText(undefined, now)).toBe('');
    expect(skipText(0, now)).toBe('');
  });

  it('两分钟内按秒，再多按分钟往上取整，到点写正在跳过', () => {
    expect(skipText(now + 45_000, now)).toBe('还剩 45 秒，到点会跳过');
    expect(skipText(now + 119_500, now)).toBe('还剩 2 分钟，到点会跳过');
    expect(skipText(now + 300_000, now)).toBe('还剩 5 分钟，到点会跳过');
    expect(skipText(now - 1, now)).toBe('到点了，正在跳过');
  });
});

describe('卡上的题目按外部数据收', () => {
  it('坏栏只丢那一栏，重名只留第一个，没选项的选择题当文字题', () => {
    const parsed = parseQuestionFields([
      { name: 'a', kind: 'choice', title: '挑', options: [{ value: 'x', recommended: true }] },
      { name: 'a', kind: 'text', title: '重名' },
      { kind: 'text', title: '没名字' },
      { name: 'b', kind: 'choice', title: '空选项', options: [], multiple: true },
      'garbage',
    ]);
    expect(parsed.map((field) => field.name)).toEqual(['a', 'b']);
    expect(parsed[0]?.options?.[0]).toEqual({ value: 'x', label: 'x', recommended: true });
    expect(parsed[1]).toMatchObject({ kind: 'text' });
    expect(parsed[1]?.multiple).toBeUndefined();
  });

  it('审批推来的卡带着题目和跳过时刻，读成卡时不丢（原来丢了，问答卡画不出来）', () => {
    const card = parseCard(
      {
        approvalId: 'q1',
        category: 'question',
        status: 'pending',
        conversationId: 's-1',
        questionFields: [{ name: 'a', kind: 'text', title: '写一句', required: true }],
        skipAt: 123,
      },
      'q',
    );
    expect(card?.questionFields?.map((field) => field.name)).toEqual(['a']);
    expect(card?.skipAt).toBe(123);
  });
});

describe('需要您的输入', () => {
  it('有问答卡等着回答的对话才算，已经定了的、危险动作卡不算', () => {
    const base = { status: 'pending', category: 'question', conversationId: 's-1' };
    const data = {
      approvals: {
        q: [
          base,
          { ...base, conversationId: 's-2', status: 'allowed' },
          { ...base, conversationId: 's-3', category: 'command' },
          { ...base, conversationId: '' },
        ] as unknown as ApprovalCard[],
      },
      plans: {},
    };
    expect([...sessionsAwaitingInput(data)]).toEqual(['s-1']);
    expect(AWAITING_INPUT_LABEL).toBe('需要您的输入');
  });
});

describe('计划定了以后那一行', () => {
  const plan: PlanCardData = {
    id: 'p1',
    queueId: 'q',
    taskId: 's-1',
    goal: '改登录',
    memberId: 'm',
    steps: [],
    held: [],
    approved: false,
    revised: false,
    at: 1,
    approvedAt: 0,
  };
  it('批了写成员可以改文件、跑命令了；不做了、接着改各有说法', () => {
    expect(planSettledHead({ ...plan, approved: true })).toContain('可以改文件、跑命令了');
    expect(planSettledHead({ ...plan, revised: true, dropped: true })).toContain('不做了');
    expect(planSettledHead({ ...plan, revised: true })).toContain('重拆');
  });
});

describe('只问一个是非的卡仍是签条', () => {
  it('一栏没写题目的是非回那一栏；写了题目、几道题、选择题都画问答卡', () => {
    const bare = questionFieldsFrom({ type: 'object', properties: { ok: { type: 'boolean' } } });
    expect(yesNoField(bare)?.name).toBe('ok');
    const titled = questionFieldsFrom({
      type: 'object',
      properties: { ok: { type: 'boolean', title: '要不要备份' } },
    });
    expect(yesNoField(titled)).toBeNull();
    expect(yesNoField(fields)).toBeNull();
    expect(yesNoField([pick])).toBeNull();
    expect(yesNoField([])).toBeNull();
  });

  it('没人等的卡顶上分得清跳过、撤回、重启和成员退出', () => {
    const base = { status: 'expired', reason: '', restarted: false } as const;
    expect(questionSettledHead({ ...base, reason: QUESTION_SKIPPED_REASON })).toBe(
      `已跳过 · ${QUESTION_SKIPPED_REASON}`,
    );
    expect(questionSettledHead({ ...base, status: 'withdrawn' })).toContain('成员不等了');
    expect(questionSettledHead({ ...base, restarted: true })).toContain('风重启过');
    expect(questionSettledHead(base)).toContain('成员退出了');
  });
});
