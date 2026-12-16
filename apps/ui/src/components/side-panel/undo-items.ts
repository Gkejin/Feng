/**
 * 右栏「审阅 · 上一轮」读工作副本插件的撤回清单和某一条的前后全文，和「改动文件」组、撤回中心同一份数据：
 * 清单由 worktrees/state 的 undoHistory 带来，前后全文由命令 undoDetail 要（回包 op 是 undoDetail）。
 * 工作副本插件没加载时不发命令（同 ChangesSection 的 worktreesLoaded）。
 */
import { useCallback, useEffect, useState } from 'react';
import { parseWorktreesStateEvent, type WorktreeUndoItem } from '@feng/contracts';
import { useRuntimeState } from '../../host/react';
import { worktreesLoaded } from './ChangesSection';

const NONE: readonly WorktreeUndoItem[] = [];

export function useUndoItems(): readonly WorktreeUndoItem[] {
  const [items, setItems] = useState<readonly WorktreeUndoItem[]>(NONE);
  const ready = useRuntimeState((state) => worktreesLoaded(state.backendPlugins));
  useEffect(
    () =>
      window.fengApp.onPluginEvent((event) => {
        const parsed = parseWorktreesStateEvent(event);
        if (parsed?.state.undoHistory !== undefined) setItems(parsed.state.undoHistory);
      }),
    [],
  );
  useEffect(() => {
    if (!ready) return;
    void window.fengApp.worktreesCommand({ op: 'undoHistory' }).catch(() => undefined);
  }, [ready]);
  return items;
}

export type UndoDetailState =
  | { readonly phase: 'loading' }
  | { readonly phase: 'ready'; readonly before: string; readonly after: string }
  | { readonly phase: 'error'; readonly error: string; readonly retry: () => void };

/** 工作副本插件回的一份状态，对正看的这条有什么用；没用回 null（和撤回中心 detailFromState 同一个认法）。 */
export function undoDetailFrom(
  id: string,
  state: {
    readonly op: string;
    readonly errors: readonly string[];
    readonly undoDetail?: {
      readonly id: string;
      readonly beforeText: string | null;
      readonly afterText: string;
    };
  },
): { before: string; after: string } | { error: string } | null {
  if (id === '' || state.op !== 'undoDetail') return null;
  if (state.errors.length > 0) return { error: state.errors.join('；') };
  const detail = state.undoDetail;
  if (detail?.id !== id) return null;
  return { before: detail.beforeText ?? '', after: detail.afterText };
}

/** 读不到回音时说的话：工作副本插件没开或命令没发出去。 */
export const UNDO_DETAIL_UNREACHABLE =
  '没读到这处改动：工作副本插件没回音，到设置「插件」里看它开着没';

export function useUndoDetail(id: string): UndoDetailState {
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((value) => value + 1), []);
  const [state, setState] = useState<UndoDetailState>({ phase: 'loading' });
  useEffect(() => {
    let live = true;
    setState({ phase: 'loading' });
    const off = window.fengApp.onPluginEvent((event) => {
      const parsed = parseWorktreesStateEvent(event);
      if (parsed === null || !live) return;
      const found = undoDetailFrom(id, parsed.state);
      if (found === null) return;
      setState(
        'error' in found
          ? { phase: 'error', error: found.error, retry }
          : { phase: 'ready', ...found },
      );
    });
    void window.fengApp.worktreesCommand({ op: 'undoDetail', id }).catch(() => {
      if (live) setState({ phase: 'error', error: UNDO_DETAIL_UNREACHABLE, retry });
    });
    return () => {
      live = false;
      off();
    };
  }, [id, attempt, retry]);
  return state;
}
