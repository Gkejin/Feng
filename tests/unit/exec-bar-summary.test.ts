// 走查第 3、4、6、66、67 条：执行条时长取值和取整、整轮做完收成一行「跑了 N 步 · 用时」、
// 中途没成又绕过去的整轮算做成、重跑那排只挂在停住这一轮的那步、失败说明写实际报的错。
import { describe, expect, it } from 'vitest';
import type { TimelineItem, WorkBlock } from '@host';
import {
  DETERMINACY_WORDS,
  blockingFailure,
  describeWork,
  durationText,
  failureReason,
  hadFailure,
  shouldCollapse,
  showStepTime,
  stepDuration,
  stepOf,
} from '../../plugins/render-run/client/ui/work';

function step(
  id: string,
  at: number,
  detail: Record<string, unknown>,
  updatedAt = at,
): TimelineItem {
  return {
    id,
    sessionId: 's-1',
    memberId: 'feng',
    role: 'tool_call',
    text: id,
    at,
    seq: at,
    round: 1,
    updatedAt,
    streaming: false,
    detail,
  };
}

function work(steps: TimelineItem[], startedAt?: number): WorkBlock {
  return { kind: 'work', key: 'w', steps, plan: null, ...(startedAt ? { startedAt } : {}) };
}

describe('时长的取值和取整（走查第 3 条）', () => {
  it('四舍五入到秒，0.9 秒不截成 0 秒，不到 1 秒说「不到 1 秒」', () => {
    expect(durationText(400)).toBe('不到 1 秒');
    expect(durationText(1_400)).toBe('1 秒');
    expect(durationText(1_600)).toBe('2 秒');
    expect(durationText(59_600)).toBe('1 分钟');
    expect(durationText(125_000)).toBe('2 分 5 秒');
    expect(durationText(185_000)).toBe('3 分 5 秒');
    expect(durationText(12 * 60_000 + 40_000)).toBe('13 分钟');
    expect(durationText(2 * 3_600_000)).toBe('2 小时');
    expect(durationText(Number.NaN)).toBe('不到 1 秒');
  });

  it('成员自己量过的耗时（风程序模式的子调用）优先：它跑完才报，首尾时刻是同一刻', () => {
    const sub = stepOf(
      step('c1', 5_000, { kind: 'read', status: 'completed', _meta: { durationMs: 12_300 } }),
    );
    expect(sub.durationMs).toBe(12_300);
    expect(stepDuration(sub, 0, false)).toBe(12_300);
    expect(showStepTime(sub, 0, false)).toBe(true);
    // 没量过的照首尾时刻算；给了坏值当没给
    const plain = stepOf(
      step('c2', 5_000, { status: 'completed', _meta: { durationMs: -3 } }, 7_000),
    );
    expect(plain.durationMs).toBe(0);
    expect(stepDuration(plain, 0, false)).toBe(2_000);
  });

  it('还在做的那步数到现在；这一轮停了就不再往上走', () => {
    const running = stepOf(step('c3', 1_000, { status: 'in_progress' }, 2_000));
    expect(stepDuration(running, 9_000, true)).toBe(8_000);
    expect(stepDuration(running, 9_000, false)).toBe(1_000);
    expect(showStepTime(running, 9_000, false)).toBe(false);
  });
});

describe('整轮收成一行（走查第 66、67 条）', () => {
  it('做完的标题只写跑了几步，动过文件补一句；用时由执行条接在后面', () => {
    const steps = Array.from({ length: 45 }, (_, index) =>
      step(`s${String(index)}`, 1_000 + index, { kind: 'execute', status: 'completed' }),
    );
    const view = describeWork(work(steps, 1), false);
    expect(view.status).toBe('done');
    expect(view.summary).toBe('跑了 45 步，没动文件');
    expect(view.summary).not.toContain('成功');
  });

  it('中途一步没成、后面自己绕过去了：整轮算做成，标题不写失败，也不自动收起藏住那一步', () => {
    const steps = [
      step('a', 1, { kind: 'execute', status: 'completed' }),
      step('b', 2, { kind: 'execute', status: 'failed' }),
      step('c', 3, { kind: 'execute', status: 'completed' }),
    ];
    const view = describeWork(work(steps), false);
    expect(view).toMatchObject({ status: 'done', hasFailure: false, failedId: '' });
    expect(blockingFailure(view.steps)).toBeUndefined();
    expect(hadFailure(view.steps)).toBe(true);
    expect(shouldCollapse('running', view.status, 'standard', hadFailure(view.steps))).toBe(false);
  });

  it('停在没成的那步上：标题的「第 N 步」就是按先后数到的那一步，重跑只挂在它下面', () => {
    const steps = [
      step('a', 1, { kind: 'execute', status: 'failed' }),
      step('b', 2, { kind: 'execute', status: 'completed' }),
      step('c', 3, { kind: 'read', status: 'completed' }),
      step('d', 4, { kind: 'execute', status: 'failed' }),
      step('e', 5, { kind: 'execute', status: 'failed' }),
    ];
    const view = describeWork(work(steps), false);
    expect(view.status).toBe('failed');
    expect(view.summary).toBe('第 5 步没成：e');
    expect(view.failedId).toBe('e');
    expect(view.steps.map((entry) => entry.id)).toEqual(['a', 'b', 'c', 'd', 'e']);
  });

  it('还在回话时没成的那步可能马上被绕过去：先不判整轮没成', () => {
    const view = describeWork(work([step('a', 1, { status: 'failed' })]), true);
    expect(view).toMatchObject({ status: 'running', hasFailure: false, failedId: '' });
  });

  it('跑着的这一轮做成了就收起；没成的、「展开」档的不收', () => {
    expect(shouldCollapse('running', 'done', 'standard')).toBe(true);
    expect(shouldCollapse('waiting', 'done', 'summary')).toBe(true);
    expect(shouldCollapse('running', 'failed', 'standard')).toBe(false);
    expect(shouldCollapse('running', 'done', 'full')).toBe(false);
    expect(shouldCollapse('done', 'done', 'standard')).toBe(false);
    expect(shouldCollapse('running', 'done', 'standard', true)).toBe(false);
  });

  it('确定的结果不标「确定」两个字：挨着摘要像一颗确认按钮', () => {
    expect(DETERMINACY_WORDS.certain).toBe('');
  });
});

describe('失败说明写实际报的错（走查第 6 条）', () => {
  it('取输出最后几行有字的，原样写；令牌先打码', () => {
    const fakeKey = ['sk', 'abcdefghijklmnopqrst'].join('-');
    const output = [
      '$ pnpm build',
      '',
      'src/a.ts(3,1): error TS2304: Cannot find name foo.',
      `token ${fakeKey}`,
      'bash: exit status 2',
      '',
    ].join('\n');
    const reason = failureReason({ output });
    expect(reason.split('\n')).toHaveLength(3);
    expect(reason).toContain('error TS2304');
    expect(reason).toContain('bash: exit status 2');
    expect(reason).not.toContain(fakeKey);
  });

  it('没有输出就是空的，不编一句', () => {
    expect(failureReason({ output: '' })).toBe('');
    expect(failureReason({ output: '\n  \n' })).toBe('');
  });
});
