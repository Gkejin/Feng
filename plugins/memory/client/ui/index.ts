import { definePlugin, PAGE_OPENING_EVENT, type Disposer, type PluginHost } from '@host';
import { MemoryHomeCard } from './MemoryHomeChoice';
import {
  MemoryOverlay,
  closeMemory,
  openMemory,
  openMemoryDraft,
  openMemoryFromHash,
} from './MemoryOverlay';
import { MemorySyncBlock } from './MemorySyncBlock';

/**
 * 记忆页的入口：命令面板和左栏一条命令、地址里的 #/memory/… 深链、别处递来的记忆草稿，都从这开页。
 * 关掉插件时这些入口跟着命令表和插槽一起收回去。
 */
function startMemoryPage(host: PluginHost): Disposer {
  const stopCommand = host.commands.register('memory.open', {
    label: '打开记忆管理',
    keywords: ['记忆', '规则', '小组记忆', '群记忆', '成员记忆', '项目资料', '撤销'],
    run: () => openMemory(),
  });
  const onHash = (event?: HashChangeEvent): void => {
    openMemoryFromHash(window.location.hash, event === undefined ? '' : new URL(event.oldURL).hash);
  };
  // 装上时地址里可能已经带着深链（体检的「定位」就这么开），先认一次。
  onHash();
  window.addEventListener('hashchange', onHash);
  // 别处递来的草稿（资料库「存进记忆」）：开记忆页、填进一条新便签，确认后点「保存」才写；
  // preventDefault 告诉递草稿的那边有人接了。
  const onDraft = (event: Event): void => {
    const detail = (event as CustomEvent<{ text?: unknown; label?: unknown }>).detail;
    if (typeof detail?.text !== 'string' || typeof detail?.label !== 'string') return;
    event.preventDefault();
    const label = detail.label;
    const text = detail.text;
    // 递草稿的那边接着就收起自己的整页（资料库），宿主收页时会请记忆页让位；
    // 等这一轮同步的事做完再开，记忆页才不会刚开就被收掉。
    queueMicrotask(() => openMemoryDraft(label, text));
  };
  window.addEventListener('feng-memory-draft', onDraft);
  // 宿主要在中栏开设置页、插件整页，或跳回对话了：记忆页让位，不然新页落在它底下。
  const onPageOpening = (): void => closeMemory(false);
  window.addEventListener(PAGE_OPENING_EVENT, onPageOpening);
  return () => {
    window.removeEventListener(PAGE_OPENING_EVENT, onPageOpening);
    stopCommand();
    window.removeEventListener('hashchange', onHash);
    window.removeEventListener('feng-memory-draft', onDraft);
    closeMemory();
  };
}

export default definePlugin({
  id: 'memory',
  title: '记忆管理',
  backend: 'memory',
  activate: startMemoryPage,
  contributes: [
    { slot: 'app.overlay', component: MemoryOverlay },
    { slot: 'app.overlay', component: MemoryHomeCard },
    { slot: 'settings.member-tier', component: MemorySyncBlock },
  ],
});
