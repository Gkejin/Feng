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
import { memoryDraftListener } from './memory-draft';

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
  // 别处递来的草稿（资料库「存进记忆」）：开记忆页、填进一条新便签，确认后点「保存」才写。
  // 递的那边接着收起自己的整页、会请记忆页让位，所以开页等这一拍跑完（memory-draft.ts）。
  // 插件在这一拍里被关掉了就不再开页。
  let alive = true;
  const onDraft = memoryDraftListener((label, text) => {
    if (alive) openMemoryDraft(label, text);
  });
  window.addEventListener('feng-memory-draft', onDraft);
  // 宿主要在中栏开设置页、插件整页，或跳回对话了：记忆页让位，不然新页落在它底下。
  const onPageOpening = (): void => closeMemory(false);
  window.addEventListener(PAGE_OPENING_EVENT, onPageOpening);
  return () => {
    alive = false;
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
