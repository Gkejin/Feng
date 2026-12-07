import { createStore, useStore, type Disposer, type PluginHost } from '@host';
import type { Passage, SemanticStatus } from './KnowledgeAsk';

/** 资料库对话框的开关：命令面板和左栏入口都调这里，卸下插件时收回去。 */
interface UiState {
  readonly open: boolean;
  readonly setOpen: (open: boolean) => void;
}

const ui = createStore<UiState>((set) => ({
  open: false,
  setOpen: (open) => set({ open }),
}));

export function useKnowledgeUi<T>(selector: (state: UiState) => T): T {
  return useStore(ui, selector);
}

/** 问答页上一次问的：问句、找到的段、按意思找的状态、这次上限。 */
export interface LastAsk {
  readonly question: string;
  readonly passages: readonly Passage[];
  readonly semantic: SemanticStatus | null;
  readonly limit: number;
}

/**
 * 「交给管家回答」「存进记忆」会关掉资料库跳走；上一次问的存在这里，重开问答页原样摆回。
 * 只在这次开着风时有效，不跨重启；插件卸下时清掉。
 */
const asks = createStore<{ readonly last: LastAsk | null }>(() => ({ last: null }));

export function rememberAsk(ask: LastAsk): void {
  asks.setState({ last: ask });
}

export function lastAsk(): LastAsk | null {
  return asks.getState().last;
}

export function clearLastAsk(): void {
  asks.setState({ last: null });
}

export function useLastAsk(): LastAsk | null {
  return useStore(asks, (state) => state.last);
}

/** 装上：登记「打开资料库」命令；左栏入口（写「资料库」）和命令面板都读这一条。 */
export function startKnowledge(host: PluginHost): Disposer {
  const stopCommand = host.commands.register('knowledge.open', {
    label: '打开资料库',
    keywords: ['笔记', '知识库', '关联', '图片', '颜色', '风格', '搜索'],
    sideShortcut: { icon: 'books', testId: 'open-knowledge-center', sideLabel: '资料库' },
    run: () => ui.getState().setOpen(true),
  });
  return () => {
    stopCommand();
    ui.getState().setOpen(false);
    clearLastAsk();
  };
}
