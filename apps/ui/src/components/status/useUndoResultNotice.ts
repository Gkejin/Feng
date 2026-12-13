/**
 * 撤回结果的窗口级提示：撤回中心关着或看不见时，撤回的结果也能被看到。
 * done、denied 走普通提示条，8 秒后自己收；failed 走失败色、role=alert，用户关掉才收；都带「看撤回中心」。
 * 撤回中心开着且看得见时不出，免得和面板里那句出两遍。同一个结果（resultId）只提示一次。
 * 规格见记忆仓库 项目/风/调研/界面参考/撤回中心/撤回中心.md 第 4 节「① 撤回结果」。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { parseWorktreesStateEvent, type WorktreeUndoResult } from '@feng/contracts';
import { useRuntime } from '../../host/react';

/** done、denied 的提示条多久自己收。 */
export const UNDO_NOTICE_AUTO_CLOSE_MS = 8000;
/** 撤回中心对话框的标题，用来认它开没开着。 */
export const UNDO_CENTER_TITLE = '撤回中心';
/** 点「看撤回中心」时撤回中心插件关着，跟右栏「改动文件」同一句。 */
export const OPEN_FAILED_TEXT = '没能打开撤回中心：撤回中心插件关着。到设置「插件」里打开它后再试';
/** 记住的结果编号上限：够去重就行，不无限长。 */
const SEEN_LIMIT = 200;

export interface UndoResultNoticeView {
  readonly resultId: string;
  readonly kind: WorktreeUndoResult['kind'];
  readonly entryId: string;
  readonly text: string;
  readonly tone: 'neutral' | 'danger';
  readonly role: 'status' | 'alert';
  /** 多久后自己收；null 是用户关掉才收。 */
  readonly autoCloseMs: number | null;
}

/** 路径里的文件名：「src/a/b.ts」写「b.ts」；没有路径写「这处改动」。 */
export function fileNameOf(relativePath: string): string {
  const name =
    relativePath
      .split(/[\\/]/u)
      .filter((part) => part !== '')
      .pop() ?? '';
  return name === '' ? '这处改动' : name;
}

/** 一次撤回结果在窗口上写什么、用哪种提示。 */
export function undoResultNoticeOf(result: WorktreeUndoResult): UndoResultNoticeView {
  const base = { resultId: result.resultId, kind: result.kind, entryId: result.entryId };
  if (result.kind === 'done') {
    return {
      ...base,
      text: `已撤回：${fileNameOf(result.relativePath)}`,
      tone: 'neutral',
      role: 'status',
      autoCloseMs: UNDO_NOTICE_AUTO_CLOSE_MS,
    };
  }
  if (result.kind === 'denied') {
    return {
      ...base,
      text: '没撤回：审批没通过，文件保持原样',
      tone: 'neutral',
      role: 'status',
      autoCloseMs: UNDO_NOTICE_AUTO_CLOSE_MS,
    };
  }
  const reason = result.reason.trim();
  return {
    ...base,
    text: `撤回没成：${reason === '' ? '原因没报上来，到撤回中心看那一条' : reason}`,
    tone: 'danger',
    role: 'alert',
    autoCloseMs: null,
  };
}

/** 撤回中心开着且看得见：窗口在前台，打开的对话框里有一个标题是「撤回中心」。 */
export function undoCenterShowingIn(dialogTitles: readonly string[], visible: boolean): boolean {
  return visible && dialogTitles.some((title) => title.trim() === UNDO_CENTER_TITLE);
}

/** 从页面上读撤回中心开没开着：撤回中心是插件，外壳只认它画出来的对话框标题。 */
export function undoCenterShowing(doc: Document = document): boolean {
  const titles = Array.from(doc.querySelectorAll('[role="dialog"] .dialog-title')).map(
    (node) => node.textContent ?? '',
  );
  return undoCenterShowingIn(titles, doc.visibilityState === 'visible');
}

/**
 * 收到一个结果要不要提示：没见过、撤回中心没开着才提示。见过的编号记进 seen（原地改，超上限丢最早的）。
 * 撤回中心开着时也记下编号：关上以后同一个结果再随状态发来，不补出提示。
 */
export function acceptUndoResult(
  seen: Set<string>,
  result: WorktreeUndoResult,
  showing: boolean,
): UndoResultNoticeView | null {
  if (seen.has(result.resultId)) return null;
  seen.add(result.resultId);
  if (seen.size > SEEN_LIMIT) {
    const oldest = seen.values().next().value;
    if (oldest !== undefined) seen.delete(oldest);
  }
  return showing ? null : undoResultNoticeOf(result);
}

export interface UndoResultNotice {
  readonly view: UndoResultNoticeView | null;
  readonly dismiss: () => void;
  /** 打开撤回中心并把那一条摆到眼前；撤回中心插件关着时返回 false。 */
  readonly openCenter: () => boolean;
}

/** 窗口顶层用：订阅工作副本状态里的 undoResult，出一条提示。新结果顶掉旧的那条。 */
export function useUndoResultNotice(
  isShowing: () => boolean = undoCenterShowing,
): UndoResultNotice {
  const runtime = useRuntime();
  const [view, setView] = useState<UndoResultNoticeView | null>(null);
  const seen = useRef(new Set<string>());
  const showing = useRef(isShowing);
  useEffect(() => {
    showing.current = isShowing;
  }, [isShowing]);

  useEffect(() => {
    const off = window.fengApp.onPluginEvent((event) => {
      const result = parseWorktreesStateEvent(event)?.state.undoResult;
      if (result === undefined) return;
      const next = acceptUndoResult(seen.current, result, showing.current());
      if (next !== null) setView(next);
    });
    return off;
  }, []);

  useEffect(() => {
    const closeAfter = view?.autoCloseMs ?? null;
    if (closeAfter === null) return undefined;
    const timer = window.setTimeout(() => setView(null), closeAfter);
    return () => window.clearTimeout(timer);
  }, [view]);

  const dismiss = useCallback(() => setView(null), []);
  const openCenter = useCallback((): boolean => {
    const entryId = view?.entryId ?? '';
    const opened = runtime.runCommand('undo-center.open');
    if (opened && entryId !== '') runtime.store.setState({ focus: `undo:${entryId}` });
    // 撤回中心插件关着时命令没人接：这条提示换成一句怎么打开，用户关掉才收。
    setView((current) =>
      opened || current === null
        ? null
        : { ...current, text: OPEN_FAILED_TEXT, tone: 'danger', role: 'alert', autoCloseMs: null },
    );
    return opened;
  }, [runtime, view]);

  return { view, dismiss, openCenter };
}
