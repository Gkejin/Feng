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
  /** 在哪个资料文件夹里问的：换了文件夹这份就不算数。旧版存的没有这一项。 */
  readonly directory?: string;
  readonly question: string;
  readonly passages: readonly Passage[];
  readonly semantic: SemanticStatus | null;
  readonly limit: number;
}

/**
 * 「交给风回答」「存进记忆」会关掉资料库跳走；上一次问的存在这里，重开问答页原样摆回。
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

/**
 * 记下的这次问答是不是这个文件夹的：存了文件夹的照文件夹比；旧版没存的，只在文件夹没换过
 * （刚打开时从空读到设置值，或者就是这个）时算数。
 */
export function askBelongsTo(ask: LastAsk, directory: string, previous: string): boolean {
  if (ask.directory !== undefined) return ask.directory === directory;
  return previous === '' || previous === directory;
}

export function useLastAsk(): LastAsk | null {
  return useStore(asks, (state) => state.last);
}

/** 交给风回答以后的那句：只填进输入框，不替人发。 */
export const BUTLER_FILLED = '已填进输入框，核对后点发送';

/**
 * 刚交给风：资料库关掉跳回对话后，由资料库对话框那层出一条轻提示。记的是第几次，连点两次也重新出。
 */
const butlerHints = createStore<{ readonly seq: number }>(() => ({ seq: 0 }));

export function announceButlerFilled(): void {
  butlerHints.setState((state) => ({ seq: state.seq + 1 }));
}

export function useButlerHint(): number {
  return useStore(butlerHints, (state) => state.seq);
}

/** 资料库的页签：全部资料、问答、图片搜索、设置。 */
export type KnowledgeTab = 'notes' | 'ask' | 'images' | 'settings';

/**
 * 跳走时停在哪个页签：交给风回答、存进记忆会关掉资料库跳走，重开时回到原来那页，不落回空的「全部资料」。
 * 只记跳走那一次，重开读一次就清；平常关掉再开，有上一次问答开「问答」，没有开「全部资料」。
 * 只在这次开着风时有效，插件卸下时清掉。
 */
const tabs = createStore<{ readonly tab: KnowledgeTab | null }>(() => ({ tab: null }));

export function rememberTab(tab: KnowledgeTab): void {
  tabs.setState({ tab });
}

export function initialTab(): KnowledgeTab {
  return tabs.getState().tab ?? (lastAsk() !== null ? 'ask' : 'notes');
}

/** 重开读过那一页就清掉（放在挂载后做：严格模式下初值会算两次）。 */
export function forgetTab(): void {
  tabs.setState({ tab: null });
}

/** 装上：登记「打开资料库」命令；左栏入口（写「资料库」）和命令面板都读这一条。 */
export function startKnowledge(host: PluginHost): Disposer {
  const stopCommand = host.commands.register('knowledge.open', {
    label: '打开资料库',
    keywords: [
      '笔记',
      '知识库',
      '关联',
      '图片',
      '颜色',
      '风格',
      '搜索',
      '问答',
      '提问',
      '找原文',
      '查资料',
    ],
    sideShortcut: { icon: 'books', testId: 'open-knowledge-center', sideLabel: '资料库' },
    run: () => ui.getState().setOpen(true),
  });
  return () => {
    stopCommand();
    ui.getState().setOpen(false);
    clearLastAsk();
    tabs.setState({ tab: null });
    butlerHints.setState({ seq: 0 });
  };
}
