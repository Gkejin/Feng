import { describe, expect, it } from 'vitest';
import { NoticeBar } from '../../apps/ui/src/components/status/NoticeBar';

interface NoticeElement {
  readonly props: {
    readonly role?: string;
    readonly className: string;
    readonly children: readonly unknown[];
  };
}

function notice(value: unknown): NoticeElement {
  return value as NoticeElement;
}

function textOf(value: unknown): string {
  if (value === null || value === undefined || value === false) return '';
  if (typeof value === 'string' || typeof value === 'number') return String(value);
  if (Array.isArray(value)) return value.map(textOf).join('');
  const record = value as { props?: { children?: unknown } } | null;
  return textOf(record?.props?.children);
}

describe('共用提示条', () => {
  it('失败提示和恢复提示各自给对语义与动作', () => {
    const failure = notice(
      NoticeBar({
        text: '没暂停成：基座还没连上',
        tone: 'danger',
        retry: () => undefined,
      }),
    );
    expect(failure.props.role).toBe('alert');
    expect(failure.props.className).toContain('is-danger');
    expect(textOf(failure.props.children[0])).toBe('没暂停成：基座还没连上');
    expect(textOf(failure.props.children.filter(Boolean)[1])).toBe('重试');

    const resumed = notice(
      NoticeBar({
        text: '停了不到 1 分钟。期间停下了 1 个在干活的成员，排队的 1 件没动。',
        details: ['排队任务：写文档'],
        onClose: () => undefined,
      }),
    );
    expect(resumed.props.role).toBe('status');
    expect(textOf(resumed.props.children[0])).toBe(
      '停了不到 1 分钟。期间停下了 1 个在干活的成员，排队的 1 件没动。',
    );
    const textChildren =
      (resumed.props.children[0] as { props?: { children?: readonly unknown[] } }).props
        ?.children ?? [];
    const numberSpans = textChildren.filter(
      (child) =>
        (child as { props?: { className?: string } }).props?.className === 'app-notice-num',
    );
    expect(numberSpans.map(textOf)).toEqual(['1 分钟', '1 个', '1 件']);
    const resumedChildren = resumed.props.children.filter(Boolean);
    expect(resumedChildren).toHaveLength(3);
    expect(textOf(resumedChildren[2])).toBe('关上');
  });
});
