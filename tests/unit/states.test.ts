import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { emptyState, errorLayer, loadingLabel } from '../../apps/ui/src/states';

describe('Loading 三档', () => {
  it.each([
    [0, ''],
    [299, ''],
    [300, '正在加载…'],
    [999, '正在加载…'],
    [1000, '正在读取会话…'],
    [9999, '正在读取会话…'],
    [10000, '已经十秒了，可以取消'],
  ])('%ims 显示「%s」', (elapsed, expected) => {
    expect(loadingLabel(elapsed)).toBe(expected);
  });
});

describe('四类空状态三段齐全，前置条件缺失不用错误样式', () => {
  it.each([
    'no-content',
    'no-match',
    'no-approvals',
    'no-tasks',
    'prerequisite',
    'failed',
  ] as const)('%s 给原因句、预期句和一个主操作', (kind) => {
    const state = emptyState(kind, '代理');
    expect(state.reason.length).toBeGreaterThan(0);
    expect(state.expectation.length).toBeGreaterThan(0);
    expect(state.action.length).toBeGreaterThan(0);
    expect(state.tone).toBe(kind === 'failed' ? 'error' : 'neutral');
  });

  it('搜索无结果回显关键词', () => {
    expect(emptyState('no-match', '代理').reason).toContain('代理');
  });

  it('前置条件缺失说清缺什么、补上后会怎样', () => {
    const state = emptyState('prerequisite', 'Claude Code');
    expect(state.reason).toContain('Claude Code');
    expect(state.expectation).toContain('装好');
    expect(state.tone).toBe('neutral');
  });
});

describe('错误三层载体', () => {
  it.each(['inline', 'banner', 'screen'] as const)('%s 带错误码与人话', (level) => {
    const view = errorLayer(level, 'IPC_TIMEOUT', '批准没发出去');
    expect(view.level).toBe(level);
    expect(view.code).toBe('IPC_TIMEOUT');
    expect(view.message).toContain('批准没发出去');
    expect(view.message).not.toContain('at ');
  });

  it('行内错误给出怎么改', () => {
    expect(errorLayer('inline', 'BAD_PORT', '端口要填 1024 到 65535 之间').message).toContain(
      '1024',
    );
  });
});

describe('状态样式钩子', () => {
  const css = readFileSync(
    fileURLToPath(new URL('../../apps/ui/src/styles/states.css', import.meta.url)),
    'utf8',
  );

  it.each([
    ':hover',
    ':focus-visible',
    ':active',
    "[aria-disabled='true']",
    "[aria-invalid='true']",
    '[readonly]',
    "[aria-selected='true']",
    "[aria-busy='true']",
    '.is-empty',
    '.is-error',
    '.is-readonly',
  ])('%s 在样式表里有对应规则', (selector) => {
    expect(css).toContain(selector);
  });

  it('状态差异不只靠颜色：禁用的原因与错误的文字都留了位置', () => {
    expect(css).toContain('.state-reason');
    expect(css).toContain('.state-code');
  });
});
