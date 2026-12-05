import { createStore, useStore, type Disposer, type PluginHost } from '@host';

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
  };
}
