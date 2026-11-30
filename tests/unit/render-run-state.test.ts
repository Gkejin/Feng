import { describe, expect, it, vi } from 'vitest';

const {
  createRunState,
  projectUpdate,
  groupedBars,
  buildRestoreMenu,
  editResend,
  recordStep,
  setDeterminacy,
  clearDeterminacy,
  rerunStep,
  UPDATE_KINDS,
} = await import('../../plugins/render-run/state.mjs');

describe('render-run 执行条数据整理', () => {
  it('七类事件各整理出对应数据', () => {
    const state = createRunState();
    for (const kind of UPDATE_KINDS) {
      projectUpdate(state, { kind, text: `正文-${kind}`, raw: `原始-${kind}` });
    }
    const groups = groupedBars(state);
    expect(state.bars).toHaveLength(7);
    for (const kind of UPDATE_KINDS) {
      const bars = groups[kind];
      expect(bars).toHaveLength(1);
      expect(bars[0]?.kind).toBe(kind);
      expect(bars[0]?.title).toBeTruthy();
      expect(bars[0]?.body).toBe(`正文-${kind}`);
      expect(bars[0]?.raw).toBe(`原始-${kind}`);
      expect(bars[0]?.collapsed).toBe(true);
    }
  });

  it('未知 kind 归到 config，不会丢数据', () => {
    const state = createRunState();
    const bar = projectUpdate(state, { kind: '不认识', text: '兜底' });
    expect(bar.kind).toBe('config');
    expect(bar.body).toBe('兜底');
  });
});

describe('render-run 检查点还原菜单', () => {
  it('一个检查点产出三种还原方式', () => {
    const menu = buildRestoreMenu([{ id: 'cp-1', round: 2 }]);
    expect(menu).toHaveLength(3);
    expect(menu.map((item) => item.mode)).toEqual(['code', 'conversation', 'both']);
    expect(menu.every((item) => item.checkpointId === 'cp-1')).toBe(true);
    expect(menu.every((item) => item.label.length > 0)).toBe(true);
  });

  it('非法检查点被跳过', () => {
    expect(buildRestoreMenu([null, {}, { id: 'ok', round: 1 }])).toHaveLength(3);
  });
});

describe('render-run 编辑重发', () => {
  it('编辑重发记录原文与改文', () => {
    const state = createRunState();
    const step = recordStep(state, { id: 's1', status: 'error', params: { text: '旧' } });
    const updated = editResend(state, 's1', '新');
    expect(updated?.resends).toEqual([{ from: '旧', to: '新' }]);
    expect(updated?.params['text']).toBe('新');
    expect(step.status).toBe('pending');
  });
});

describe('render-run 三档确定性标记', () => {
  it('一开始没有标记：成员一轮做完才给档位', () => {
    expect(createRunState().determinacy).toBe('');
  });

  it('等批准、等回答、停下了把标记清掉，不说成拿不准', () => {
    const state = createRunState();
    setDeterminacy(state, 'certain', '做完了');
    expect(clearDeterminacy(state)).toEqual({ determinacy: '', summary: '' });
    expect(state.determinacy).toBe('');
    expect(state.summary).toBe('');
  });

  it('三档都能出现，拿不准只说事实不问确认', () => {
    const state = createRunState();
    expect(setDeterminacy(state, 'certain', '已完成')).toEqual({
      determinacy: 'certain',
      summary: '已完成',
    });
    expect(setDeterminacy(state, 'likely', '应该没问题')).toEqual({
      determinacy: 'likely',
      summary: '应该没问题',
    });
    const uncertain = setDeterminacy(state, 'uncertain', '改了配置，需要你确认');
    expect(uncertain).toEqual({ determinacy: 'uncertain', summary: '改了配置' });
    const blank = setDeterminacy(state, 'uncertain', '');
    expect(blank.summary).toBe('这一步的结果没核实');
    expect(blank.summary).not.toContain('需要你确认');
  });

  it('未知档位降级为 uncertain，摘要只说没核实', () => {
    const state = createRunState();
    const result = setDeterminacy(state, '不知道', '结果未知');
    expect(result.determinacy).toBe('uncertain');
    expect(result.summary).toBe('结果未知');
    expect(result.summary).not.toContain('需要你确认');
  });
});

describe('render-run 按步重跑', () => {
  it('失败步改参数重跑时假成员只多一次该步调用', () => {
    const state = createRunState();
    recordStep(state, { id: 's1', status: 'ok', params: { path: 'a' } });
    recordStep(state, { id: 's2', status: 'error', params: { path: 'b' } });
    recordStep(state, { id: 's3', status: 'ok', params: { path: 'c' } });
    const executor = vi.fn();
    const calls = rerunStep(state, 's2', { path: 'b-fixed' }, executor);
    expect(calls).toBe(1);
    expect(executor).toHaveBeenCalledTimes(1);
    expect(executor).toHaveBeenCalledWith({ stepId: 's2', params: { path: 'b-fixed' } });
    expect(state.steps.map((step) => step.runs)).toEqual([0, 1, 0]);
    expect(state.steps.map((step) => step.status)).toEqual(['ok', 'ok', 'ok']);
    expect(state.steps[1]?.params['path']).toBe('b-fixed');
    expect(state.steps[0]?.params['path']).toBe('a');
    expect(state.steps[2]?.params['path']).toBe('c');
  });

  it('找不到步骤时不调用 executor', () => {
    const state = createRunState();
    const executor = vi.fn();
    expect(rerunStep(state, '不存在', {}, executor)).toBe(0);
    expect(executor).not.toHaveBeenCalled();
  });
});
