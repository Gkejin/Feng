import { useMemo } from 'react';
import { MEMORY_STATE_EVENT } from '@feng/contracts';
import { createStore, getSettings, patchSettings, useHost, useStore } from '@host';
import { MemoryPage } from './MemoryPage';
import { parseMemoryHash, type MemoryPageTarget } from './memory-hash';
import type { MemoryBridge } from './session';

/**
 * 记忆页开没开、开到哪一处：命令面板、左栏入口、深链和别处递来的草稿都从这里开，页面自己读这一份。
 * 插件关掉时整块贡献一起卸下，开关跟着回到关着。
 */
/** 别处递来、还没填进新便签的那段话。 */
interface MemoryDraftRequest {
  readonly label: string;
  readonly content: string;
}

interface PageState {
  readonly open: boolean;
  readonly target: MemoryPageTarget | null;
  readonly draft: MemoryDraftRequest | null;
}

const page = createStore<PageState>(() => ({ open: false, target: null, draft: null }));

/** 打开前在哪、焦点在谁身上：关页时照原样退回去。 */
const returnTo: { hash: string; focus: HTMLElement | null } = { hash: '', focus: null };

/** 地址里写哪一处；便签和文档的定位行号不写进地址，和原来打开时一样。 */
function hashOf(target: MemoryPageTarget | null): string {
  if (target === null) return '#/memory';
  return `#/memory/${target.kind}/${encodeURIComponent(target.value)}`;
}

/** 打开记忆页；已经开着就只换开到哪一处，不重记打开前的位置。 */
export function openMemory(target: MemoryPageTarget | null = null): void {
  if (!page.getState().open) {
    returnTo.hash = window.location.hash;
    returnTo.focus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  }
  page.setState({ open: true, target });
  window.history.replaceState(
    null,
    '',
    `${window.location.pathname}${window.location.search}${hashOf(target)}`,
  );
}

/** 打开记忆页并把递来的那段填进一条新便签；页面填好就清掉，不会重复填。 */
export function openMemoryDraft(label: string, content: string): void {
  openMemory(null);
  page.setState({ draft: { label, content } });
}

/**
 * 深链进来的：#/memory/… 交给记忆页，别的地址不动；地址照原样留着，不改写成去掉行号的样子。
 * 原来关着的（比如设置里点「去记忆管理」），记下改地址前在哪、焦点在谁身上，关页时退回去。
 */
export function openMemoryFromHash(hash: string, previousHash = ''): boolean {
  const target = parseMemoryHash(hash);
  if (target === undefined) return false;
  if (!page.getState().open) {
    returnTo.hash = parseMemoryHash(previousHash) === undefined ? previousHash : '';
    returnTo.focus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  }
  page.setState({ open: true, target });
  return true;
}

/** 关页：地址退回打开前的样子，焦点还给打开它的那个按钮；别的页要开时让位，焦点留给新页。 */
export function closeMemory(restoreFocus = true): void {
  if (!page.getState().open) return;
  page.setState({ open: false, target: null, draft: null });
  window.history.replaceState(
    null,
    '',
    `${window.location.pathname}${window.location.search}${returnTo.hash}`,
  );
  const focus = returnTo.focus;
  if (restoreFocus && focus !== null) window.setTimeout(() => focus.focus(), 0);
}

/** 记忆页本体：桥照宿主给的接口搭，页里的命令、事件和设置读写都走它。 */
export function MemoryOverlay() {
  const host = useHost();
  const open = useStore(page, (state) => state.open);
  const target = useStore(page, (state) => state.target);
  const draft = useStore(page, (state) => state.draft);
  const bridge = useMemo<MemoryBridge>(
    () => ({
      command: (payload) => host.backend.command(payload),
      subscribe: (listener) => host.events.on(MEMORY_STATE_EVENT, listener),
      getSettings: () => getSettings(),
      patchSettings: (values) => patchSettings(values),
    }),
    [host],
  );
  if (!open) return null;
  return (
    <MemoryPage
      bridge={bridge}
      target={target}
      draftRequest={draft}
      onDraftTaken={() => page.setState({ draft: null })}
      onNavigate={(next) => openMemory(next)}
      onBack={closeMemory}
    />
  );
}
