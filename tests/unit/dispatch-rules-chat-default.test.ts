import { describe, expect, it, vi } from 'vitest';

// node 环境没有 DOM 和 React 渲染器：把 React 的几个 hook 换成最小记账实现，
// 直接调用组件函数拿元素树，就能查下拉选项、警示和存盘失败后的回退。
const hooks = vi.hoisted(() => {
  const states: unknown[] = [];
  const ids: string[] = [];
  let cursor = 0;
  let idCursor = 0;

  function useState<T>(initial: T): [T, (next: T | ((prev: T) => T)) => void] {
    const index = cursor++;
    if (!(index in states)) states[index] = initial;
    const set = (next: T | ((prev: T) => T)): void => {
      const value =
        typeof next === 'function' ? (next as (prev: T) => T)(states[index] as T) : next;
      states[index] = value;
    };
    return [states[index] as T, set];
  }

  function useRef<T>(initial: T): { current: T } {
    return { current: initial };
  }

  // useId 只给弹窗里的控件发稳定的 id：单独记账，不占 useState 的序号，免得后面的状态错位。
  function useId(): string {
    const index = idCursor++;
    if (!(index in ids)) ids[index] = `feng-test-id-${String(index)}`;
    return ids[index]!;
  }

  function useMemo<T>(factory: () => T): T {
    return factory();
  }

  function useCallback<T>(factory: T): T {
    return factory;
  }

  function useEffect(): void {
    return undefined;
  }

  return {
    useState,
    useRef,
    useId,
    useMemo,
    useCallback,
    useEffect,
    beginRender(): void {
      cursor = 0;
      idCursor = 0;
    },
    reset(values: readonly unknown[]): void {
      states.length = 0;
      states.push(...values);
      cursor = 0;
      idCursor = 0;
    },
  };
});

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, ...hooks };
});

// 根 tsconfig 不映射插件源码里的 react；算出来的路径运行期载入，类型检查止于本文件。
const dispatchUrl = '../../apps/ui/src/components/settings/DispatchRules';
const { DispatchRules } = (await import(dispatchUrl)) as {
  DispatchRules: () => unknown;
};

interface Element {
  readonly type: unknown;
  readonly props: Record<string, unknown>;
}

function asElement(node: unknown): Element | null {
  return node !== null && typeof node === 'object' ? (node as Element) : null;
}

function findAll(node: unknown, type: string): Element[] {
  if (Array.isArray(node)) return node.flatMap((item) => findAll(item, type));
  const element = asElement(node);
  if (element === null) return [];
  return [...(element.type === type ? [element] : []), ...findAll(element.props['children'], type)];
}

function textOf(node: unknown): string {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  const element = asElement(node);
  return element === null ? '' : textOf(element.props['children']);
}

function rules(chatDefaultTarget: string) {
  return {
    chatDefaultTarget,
    members: [
      { memberId: 'feng', enabled: true },
      { memberId: 'claude', enabled: true },
      { memberId: 'marvis', enabled: false },
    ],
  };
}

function fakeState(chatDefaultTarget: string, overrides: Record<string, unknown> = {}) {
  return {
    rules: rules(chatDefaultTarget),
    loaded: true,
    problem: '',
    setProblem: vi.fn(),
    save: vi.fn(() => Promise.resolve('')),
    ...overrides,
  };
}

// 从「分工规则」这一节里取出「没点名时发给」那一行，状态由 fakeState 直接喂进去。
function rowComponent(): (props: { state: unknown }) => Element {
  hooks.reset([]);
  const root = DispatchRules() as Element;
  const children = root.props['children'] as readonly unknown[];
  const row = children[1] as { type: (props: { state: unknown }) => Element };
  return row.type;
}

const ChatDefaultTargetRow = rowComponent();

function renderRow(state: unknown): Element {
  hooks.reset([null, '']);
  return ChatDefaultTargetRow({ state });
}

function errors(tree: Element): Element[] {
  return findAll(tree, 'p').filter((item) => item.props['className'] === 'settings-field-error');
}

describe('「分工规则」里的「没点名时发给」', () => {
  it('下拉只列开着的成员，默认选风', () => {
    const tree = renderRow(fakeState('feng'));
    const select = findAll(tree, 'select')[0];
    expect(select?.props['value']).toBe('feng');
    const options = findAll(tree, 'option');
    expect(options.map((option) => option.props['value'])).toEqual(['feng', 'claude']);
    expect(options.map((option) => textOf(option.props['children']))).toEqual([
      '风',
      'Claude Code',
    ]);
    expect(errors(tree)).toHaveLength(0);
  });

  it('已选成员关着时照样列出并标「没开」，行下出警示', () => {
    const tree = renderRow(fakeState('marvis'));
    const select = findAll(tree, 'select')[0];
    expect(select?.props['value']).toBe('marvis');
    const options = findAll(tree, 'option');
    expect(options.map((option) => option.props['value'])).toEqual(['feng', 'claude', 'marvis']);
    expect(textOf(options[2]?.props['children'])).toBe('Marvis（没开）');
    expect(
      errors(tree).some((item) => textOf(item).includes('在分工规则里关着，没点名的话没人接')),
    ).toBe(true);
  });

  it('存盘失败退回原来的人，行下写没能改成发给谁和原因', async () => {
    const save = vi.fn(() => Promise.resolve('没能保存：原因'));
    const setProblem = vi.fn();
    const state = fakeState('feng', { save, setProblem });
    const tree = renderRow(state);
    const select = findAll(tree, 'select')[0];
    const onChange = select?.props['onChange'] as (event: { target: { value: string } }) => void;
    onChange({ target: { value: 'claude' } });
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(save).toHaveBeenCalledTimes(1);
    const saved = (save.mock.calls as unknown as unknown[][])[0]?.[0] as {
      chatDefaultTarget: string;
    };
    expect(saved.chatDefaultTarget).toBe('claude');
    expect(setProblem).toHaveBeenCalledWith('');
    hooks.beginRender();
    const after = ChatDefaultTargetRow({ state });
    expect(findAll(after, 'select')[0]?.props['value']).toBe('feng');
    expect(errors(after).map(textOf)).toEqual(['没能改成发给 Claude Code：原因']);
  });
});
