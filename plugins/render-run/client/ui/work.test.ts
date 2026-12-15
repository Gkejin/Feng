import { describe, expect, it } from 'vitest';
import { type TimelineItem, type WorkBlock } from '@host';
import {
  DETERMINACY_WORDS,
  describeWork,
  groupSteps,
  LONG_STEP_MS,
  orderSteps,
  PLAN_STATE_WORDS,
  planOf,
  planStateText,
  showStepTime,
  stepOf,
  stepStateText,
  summaryWithDeterminacy,
} from './work';

function item(partial: Partial<TimelineItem> & { id: string }): TimelineItem {
  return {
    sessionId: 's-1',
    memberId: 'claude',
    role: 'message',
    text: '',
    at: 1,
    seq: 1,
    round: 1,
    updatedAt: partial.at ?? 1,
    streaming: false,
    detail: {},
    ...partial,
  };
}

function work(steps: TimelineItem[], plan: TimelineItem | null = null) {
  return { kind: 'work', key: 'w', steps, plan } satisfies WorkBlock;
}

describe('执行条摘要', () => {
  const pending = item({
    id: 't1',
    role: 'tool_call',
    text: '删除旧的构建目录 build',
    detail: { kind: 'delete', status: 'pending', approval: 'pending', approvalId: 'ap-1' },
  });

  it('成员问你的那一步：动词是「问你」；审批状态认自动放行和已失效', () => {
    const asking = stepOf(
      item({
        id: 'q1',
        role: 'tool_call',
        text: '要不要接着跑全部测试？',
        detail: { kind: 'question', status: 'pending', approval: 'pending', approvalId: 'ap-q' },
      }),
    );
    expect(asking).toMatchObject({ kind: 'question', verb: '问你', approval: 'pending' });
    for (const approval of ['auto', 'expired'] as const) {
      const step = stepOf(
        item({ id: `s-${approval}`, role: 'tool_call', text: '读', detail: { approval } }),
      );
      expect(step.approval).toBe(approval);
    }
  });

  it('有一步等批准：状态是等你批准，摘要写那一步', () => {
    const view = describeWork(work([pending]), true);
    expect(view.status).toBe('waiting');
    expect(view.summary).toBe('等你批准：删除旧的构建目录 build');
  });

  it('还在回话：写正在做的那一步，动词按工具类别', () => {
    const running = item({
      id: 't2',
      role: 'tool_call',
      text: 'pnpm build',
      detail: { kind: 'execute', status: 'in_progress' },
    });
    expect(describeWork(work([running]), true)).toMatchObject({
      status: 'running',
      summary: '在跑：pnpm build',
    });
  });

  it('这一轮停在没成的一步上：标出来，并要求执行条展开', () => {
    const failed = item({
      id: 't3',
      role: 'tool_call',
      text: '跑测试',
      detail: { kind: 'execute', status: 'failed' },
    });
    expect(describeWork(work([failed]), false)).toMatchObject({
      status: 'failed',
      summary: '第 1 步没成：跑测试',
      hasFailure: true,
      failedId: 't3',
    });
  });

  it('你没批准的那步不算失败', () => {
    const rejected = item({
      id: 't4',
      role: 'tool_call',
      text: '删除旧的构建目录 build',
      detail: { kind: 'delete', status: 'failed', approval: 'rejected' },
    });
    expect(describeWork(work([rejected]), false)).toMatchObject({
      status: 'rejected',
      summary: '你没批准：删除旧的构建目录 build',
      hasFailure: false,
    });
  });

  it('提问那步：摘要跟展开后的步骤标签用同一个词', () => {
    const title = '要不要接着跑全部测试？';
    for (const approval of ['pending', 'rejected'] as const) {
      const asking = item({
        id: `q-${approval}`,
        role: 'tool_call',
        text: title,
        detail: { kind: 'question', status: 'pending', approval },
      });
      expect(describeWork(work([asking]), false).summary).toBe(
        `${stepStateText(stepOf(asking))}：${title}`,
      );
    }
  });

  it('不再回话但有步骤没做完：停下了', () => {
    const halfway = item({
      id: 't5',
      role: 'tool_call',
      text: '改文件',
      detail: { kind: 'edit', status: 'in_progress' },
    });
    expect(describeWork(work([halfway]), false).status).toBe('stopped');
  });

  it('做完了：数改动过的文件；有计划时按计划算进度', () => {
    const edited = item({
      id: 't6',
      role: 'tool_call',
      text: '改 layout.md',
      detail: { kind: 'edit', status: 'completed', locations: [{ path: 'docs/layout.md' }] },
    });
    const plan = item({
      id: 'p1',
      role: 'plan',
      detail: {
        entries: [
          { content: '读', status: 'completed' },
          { content: '改', status: 'completed' },
          { content: '验', status: 'pending' },
        ],
      },
    });
    const view = describeWork(work([edited], plan), false);
    expect(view.summary).toBe('跑了 1 步，动了 1 个文件');
    expect([view.done, view.total]).toEqual([2, 3]);
  });

  it('做完只说查得到的影响：跑过命令也算，动过文件就报数', () => {
    const ran = item({
      id: 'c1',
      role: 'tool_call',
      text: 'pnpm build',
      detail: { kind: 'execute', status: 'completed' },
    });
    expect(describeWork(work([ran]), false).summary).toBe('跑了 1 步，没动文件');
    const edited = item({
      id: 'c2',
      role: 'tool_call',
      text: '改文件',
      detail: { kind: 'edit', status: 'completed', locations: [{ path: 'docs/a.md' }] },
    });
    expect(describeWork(work([edited, ran]), false).summary).toBe('跑了 2 步，动了 1 个文件');
  });
});

describe('计划', () => {
  it('计划项是一串字时当作还没开始的步骤', () => {
    const plan = item({
      id: 'p2',
      role: 'plan',
      detail: { plan: ['整理七类事件', '回写到执行条'] },
    });
    expect(planOf(plan)).toEqual([
      { content: '整理七类事件', status: 'pending' },
      { content: '回写到执行条', status: 'pending' },
    ]);
  });
});

describe('S18 三档确定性标记', () => {
  const done = describeWork(
    work([
      item({
        id: 'd1',
        role: 'tool_call',
        text: '读文件',
        detail: { kind: 'read', status: 'completed' },
      }),
    ]),
    false,
  );

  it('三档都只有字，不加颜色、底色、边框', () => {
    // 确定的不标字：「确定」挨着摘要像一颗确认按钮（走查第 67 条）
    expect(DETERMINACY_WORDS).toEqual({ certain: '', likely: '可能', uncertain: '拿不准' });
  });

  it('后端没给就不出标记，拿不准的摘要才换成口语说法', () => {
    expect(summaryWithDeterminacy(done, '', '')).toBe(done.summary);
    expect(summaryWithDeterminacy(done, 'certain', '已验证')).toBe(done.summary);
    expect(summaryWithDeterminacy(done, 'uncertain', '这一步的结果没核实')).toBe(
      '这一步的结果没核实',
    );
    expect(summaryWithDeterminacy(done, 'uncertain', '')).toBe(done.summary);
  });

  it('单个词的状态标签用 4.7 的六个主态词', () => {
    const base = {
      id: 's',
      kind: 'read',
      verb: '读',
      title: 'x',
      approval: '',
      approvalId: '',
      command: '',
      paths: [],
      output: '',
      at: 0,
      updatedAt: 0,
      durationMs: 0,
    } as const;
    expect(stepStateText({ ...base, status: 'pending' })).toBe('排队');
    expect(stepStateText({ ...base, status: 'in_progress' })).toBe('执行中');
    expect(stepStateText({ ...base, status: 'completed' })).toBe('');
    expect(stepStateText({ ...base, status: 'failed' })).toBe('失败');
    expect(stepStateText({ ...base, status: 'pending', approval: 'pending' })).toBe('等批准');
    expect(
      stepStateText({ ...base, status: 'pending', kind: 'question', approval: 'rejected' }),
    ).toBe('你没同意');
    expect(PLAN_STATE_WORDS).toMatchObject({
      completed: '',
      in_progress: '执行中',
      pending: '排队',
    });
    expect(planStateText('pending', false)).toBe('排队');
    expect(planStateText('pending', true)).toBe('没做');
    expect(planStateText('completed', true)).toBe('');
    const timed = { at: 0, updatedAt: 0, durationMs: 0 };
    expect(showStepTime({ ...timed, status: 'completed', updatedAt: 2_000 }, 0, false)).toBe(false);
    expect(showStepTime({ ...timed, status: 'completed', updatedAt: LONG_STEP_MS }, 0, false)).toBe(
      true,
    );
    // 没成的一步「失败」两个字已经标了，短的不再挂「0 秒」
    expect(showStepTime({ ...timed, status: 'failed' }, 0, false)).toBe(false);
    expect(showStepTime({ ...timed, status: 'in_progress' }, 5_000, true)).toBe(true);
    expect(showStepTime({ ...timed, status: 'pending' }, 5_000, true)).toBe(false);
    expect(planStateText('failed', false)).toBe('失败');
    expect(planStateText('cancelled', false)).toBe('已取消');
    expect(planStateText('weird', false)).toBe('状态没取到');
  });
});

describe('S19 执行条整理', () => {
  const step = (id: string, kind: string, path = '') =>
    stepOf(
      item({
        id,
        role: 'tool_call',
        text: id,
        at: Number(id.slice(1)),
        detail: {
          kind,
          status: kind === 'execute' && id === 's9' ? 'failed' : 'completed',
          locations: path === '' ? [] : [{ path }],
        },
      }),
    );

  it('步骤按先后排，没成的也不挪到最上面：摘要的「第 N 步」跟展开后数的对得上', () => {
    const rows = orderSteps([step('s1', 'read'), step('s9', 'execute'), step('s2', 'read')]);
    expect(rows.map((entry) => entry.id)).toEqual(['s1', 's2', 's9']);
  });

  it('连着读同一个目录至少三步才并成一组', () => {
    const rows = groupSteps([
      step('s1', 'read', 'src/a.ts'),
      step('s2', 'read', 'src/b.ts'),
      step('s3', 'read', 'src/c.ts'),
      step('s4', 'edit', 'src/d.ts'),
    ]);
    expect(rows).toMatchObject([
      { kind: 'reads', dir: 'src', steps: [{ id: 's1' }, { id: 's2' }, { id: 's3' }] },
      { kind: 'step', step: { id: 's4' } },
    ]);
    expect(
      groupSteps([step('s1', 'read', 'src/a.ts'), step('s2', 'read', 'src/b.ts')]),
    ).toHaveLength(2);
  });

  it('做完的摘要只说跑了几步、动没动文件，不替会话打包票能撤', () => {
    const changed = describeWork(
      work([
        item({
          id: 'w1',
          role: 'tool_call',
          text: '改文件',
          detail: { kind: 'edit', status: 'completed', locations: [{ path: 'docs/a.md' }] },
        }),
      ]),
      false,
    );
    expect(changed.summary).toBe('跑了 1 步，动了 1 个文件');
    expect(changed.summary).not.toContain('撤回');
    const clean = describeWork(
      work([
        item({
          id: 'w2',
          role: 'tool_call',
          text: '读文件',
          detail: { kind: 'read', status: 'completed' },
        }),
      ]),
      false,
    );
    expect(clean.summary).toBe('跑了 1 步，没动文件');
  });
});

describe('每一步的证据', () => {
  it('终端编号不上界面：只带编号时拿原始输出顶上', () => {
    const step = stepOf(
      item({
        id: 't10',
        role: 'tool_call',
        text: '跑命令',
        detail: {
          kind: 'execute',
          status: 'completed',
          content: [{ type: 'terminal', terminalId: 'term-1' }],
          rawOutput: 'hello',
        },
      }),
    );
    expect(step.output).toBe('hello');
    expect(step.output).not.toContain('term-1');
    expect(step.output).not.toContain('终端');
  });

  it('命令取原始入参；有正文就只看正文，原始输出不重复摆', () => {
    const step = stepOf(
      item({
        id: 't7',
        role: 'tool_call',
        text: '删除',
        detail: {
          kind: 'delete',
          status: 'completed',
          rawInput: { command: 'rm -rf build' },
          content: [{ type: 'content', content: { type: 'text', text: 'removed build' } }],
          rawOutput: 'exit 0',
        },
      }),
    );
    expect(step).toMatchObject({ verb: '删', command: 'rm -rf build' });
    expect(step.output).toBe('removed build');
  });

  it('没有正文时拿原始输出顶上：先取 stdout、stderr，都没有才整份摆出来', () => {
    const base = { kind: 'execute', status: 'completed' };
    const withStreams = stepOf(
      item({
        id: 't8',
        role: 'tool_call',
        detail: { ...base, rawOutput: { exitCode: 1, stdout: 'built', stderr: 'warn: slow' } },
      }),
    );
    expect(withStreams.output).toBe('built\nwarn: slow');
    const bare = stepOf(
      item({ id: 't9', role: 'tool_call', detail: { ...base, rawOutput: { exitCode: 0 } } }),
    );
    expect(bare.output).toBe('{\n  "exitCode": 0\n}');
  });
});

describe('执行条用时（真机复测第 2 条）', () => {
  it('给了这一轮起点就从起点数：命令只跑了半秒、整轮 16 秒，算 16 秒', () => {
    const steps = [
      item({
        id: 'c1',
        role: 'tool_call',
        at: 15_548,
        updatedAt: 16_044,
        detail: { status: 'completed' },
      }),
    ];
    const view = describeWork({ ...work(steps), startedAt: 25 }, false);
    expect(view.endedAt - view.startedAt).toBe(16_044 - 25);
  });

  it('没给起点（老数据）照旧从第一步算', () => {
    const steps = [
      item({
        id: 'c1',
        role: 'tool_call',
        at: 15_548,
        updatedAt: 16_044,
        detail: { status: 'completed' },
      }),
    ];
    const view = describeWork(work(steps), false);
    expect(view.startedAt).toBe(15_548);
  });
});
