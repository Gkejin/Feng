import { useEffect, useState } from 'react';
import {
  parseWorktreesStateEvent,
  type WorktreeUndoItem,
  type WorktreeUndoResult,
} from '@feng/contracts';
import { useRuntime, useRuntimeState } from '../../host/react';
import { useShownConversation } from './shown-conversation';
import { useShownWorkspaces } from './side-workspace';
import './side-panel.css';

/** 右栏只列最近几条，全部的在撤回中心里看。 */
export const CHANGES_SHOWN = 8;

/** 改动记录存在「工作副本」插件里，它不跟启动一起加载，界面得先看它到没到位。 */
const WORKTREES_PLUGIN_ID = 'worktrees';

/**
 * 工作副本插件加载完了才去读撤回记录：没加载时这条命令没人接，
 * 基座只能回 PLUGIN_NOT_LOADED，后台每次启动都记一条「命令失败」的噪声。
 * 基座还没报上装着哪些插件时（清单是 null）也当作没加载，先不发。
 */
export function worktreesLoaded(loaded: ReadonlySet<string> | null | undefined): boolean {
  return loaded?.has(WORKTREES_PLUGIN_ID) === true;
}

/**
 * 这次对话里还能撤回的改动，新的在前；已合并、已撤销、失效的和标明不可撤回的不算「这次的改动」。
 * 只认派活时记下的对话号：别的对话的、没记对话号的旧记录都不列，它们在撤回中心里看；
 * 临时新对话还没有对话号，一条都不列。
 */
export function visibleChanges(
  items: readonly WorktreeUndoItem[],
  conversationId: string,
): WorktreeUndoItem[] {
  if (conversationId === '') return [];
  return items
    .filter(
      (item) =>
        item.conversationId === conversationId &&
        item.state === 'available' &&
        item.undoable !== false,
    )
    .sort((a, b) => b.createdAt - a.createdAt);
}

/** 撤回成功的那行灰着留多久再消失。 */
export const UNDONE_TRACE_MS = 5000;

/** 右栏记下的一次撤回结果：只在界面里，不存库；切换对话就清掉。 */
export interface UndoTrace {
  readonly kind: WorktreeUndoResult['kind'];
  readonly reason: string;
  readonly at: number;
}

/** 右栏一行：照常能点的改动、撤回成功后短留的灰行，或带一行警示小字的改动。 */
export type ChangeRow =
  | { readonly kind: 'change'; readonly item: WorktreeUndoItem; readonly warning: string }
  | { readonly kind: 'undone'; readonly item: WorktreeUndoItem };

/** 收到一次撤回结果，记进这条改动的留痕；新的盖掉旧的。 */
export function withUndoTrace(
  traces: ReadonlyMap<string, UndoTrace>,
  result: WorktreeUndoResult,
  now: number,
): Map<string, UndoTrace> {
  const next = new Map(traces);
  next.set(result.entryId, { kind: result.kind, reason: result.reason, at: now });
  return next;
}

/** 没撤成的那行下面写什么：审批没通过单说，别的带上原因。 */
export function undoWarningOf(trace: UndoTrace | undefined): string {
  if (trace === undefined || trace.kind === 'done') return '';
  if (trace.kind === 'denied') return '上次撤回没通过审批';
  const reason = trace.reason.trim();
  return reason === '' ? '上次撤回没成' : `上次撤回没成：${reason}`;
}

/**
 * 右栏要画的行：还能撤回的改动照常列（最多 CHANGES_SHOWN 条），没撤成的带警示小字；
 * 刚撤回成功的那行按原来的先后插回去，灰着留 UNDONE_TRACE_MS 再消失。灰行是状态行，不算进计数。
 */
export function changeRows(
  items: readonly WorktreeUndoItem[],
  conversationId: string,
  traces: ReadonlyMap<string, UndoTrace>,
  now: number,
): ChangeRow[] {
  const shown = visibleChanges(items, conversationId).slice(0, CHANGES_SHOWN);
  const shownIds = new Set(shown.map((item) => item.id));
  const undone =
    conversationId === ''
      ? []
      : items.filter((item) => {
          const trace = traces.get(item.id);
          return (
            item.conversationId === conversationId &&
            !shownIds.has(item.id) &&
            trace?.kind === 'done' &&
            now - trace.at < UNDONE_TRACE_MS
          );
        });
  const rows: ChangeRow[] = [
    ...shown.map((item): ChangeRow => ({
      kind: 'change',
      item,
      warning: undoWarningOf(traces.get(item.id)),
    })),
    ...undone.map((item): ChangeRow => ({ kind: 'undone', item })),
  ];
  return rows.sort((a, b) => b.item.createdAt - a.item.createdAt);
}

function LineCount({ item }: { item: WorktreeUndoItem }) {
  if (item.added === undefined && item.removed === undefined) return null;
  return (
    <span
      className="side-change-count"
      aria-label={`加 ${item.added ?? 0} 行，删 ${item.removed ?? 0} 行`}
    >
      <span className="side-change-add">+{item.added ?? 0} 行</span>
      <span className="side-change-del">−{item.removed ?? 0} 行</span>
    </span>
  );
}

/**
 * 这一组要不要露出来：当前对话一条可看的改动（含刚撤回的灰行）都没有、也没有要说的话，就整组不画。
 * 主会话经任务中心发的活不带对话号，这一组对它们永远是空的，空着只占地方。
 */
export function changesGroupShown(rowCount: number, notice: string): boolean {
  return rowCount > 0 || notice !== '';
}

/**
 * 右栏第四组「改动文件」：这次对话里成员在工作副本写下、现在还能撤回的文件，每行写对象和增删行数。
 * 点一行打开撤回中心看前后对比、决定撤不撤；这里只看不撤，撤回要过审批，不在 272px 里做。
 * 主会话直接改的文件不经工作副本，没有记录，先不列。
 * 对话绑了工作区时这一组合进「审阅」（ReviewSection 的「上一轮」），这里不画。
 * 规格见记忆仓库 项目/风/调研/界面参考/右侧面板/右侧面板.md「定下的做法」。
 */
export function ChangesSection() {
  const runtime = useRuntime();
  const [items, setItems] = useState<readonly WorktreeUndoItem[]>([]);
  const [notice, setNotice] = useState('');
  const [traces, setTraces] = useState<ReadonlyMap<string, UndoTrace>>(() => new Map());
  const [now, setNow] = useState(() => Date.now());
  const ready = useRuntimeState((state) => worktreesLoaded(state.backendPlugins));
  const conversationId = useShownConversation();
  // 这段对话绑了工作区时，「审阅」组的「上一轮」接这份数据并能看差异：这一组不再单独画（ReviewSection）。
  const inReview = useShownWorkspaces().roots.length > 0;

  useEffect(() => {
    const off = window.fengApp.onPluginEvent((event) => {
      const parsed = parseWorktreesStateEvent(event);
      if (parsed?.state.undoHistory !== undefined) setItems(parsed.state.undoHistory);
      const result = parsed?.state.undoResult;
      if (result !== undefined) {
        const at = Date.now();
        setTraces((current) => withUndoTrace(current, result, at));
        setNow(at);
      }
    });
    return off;
  }, []);

  // 切换对话就清掉留痕：灰行和警示小字只管这次对话。
  useEffect(() => {
    setTraces(new Map());
  }, [conversationId]);

  // 有灰行时到点再画一次，让它消失；不做渐隐，减少动画时也一样直接没了。
  useEffect(() => {
    const due = [...traces.values()]
      .filter((trace) => trace.kind === 'done')
      .map((trace) => trace.at + UNDONE_TRACE_MS - now)
      .filter((wait) => wait > 0);
    if (due.length === 0) return undefined;
    const timer = window.setTimeout(() => setNow(Date.now()), Math.min(...due));
    return () => window.clearTimeout(timer);
  }, [traces, now]);

  // 插件到位后读一次现状；读不到就保持空状态，不在右栏报错，撤回中心里有重试。
  // 没到位就等它加载（装上了基座会重报清单，这里跟着再跑一遍），不在启动时盲发命令。
  useEffect(() => {
    if (!ready) return;
    void window.fengApp.worktreesCommand({ op: 'undoHistory' }).catch(() => undefined);
  }, [ready]);

  const changes = visibleChanges(items, conversationId);
  const rows = changeRows(items, conversationId, traces, now);
  // 撤回中心是能单独关的插件：关着时命令没人接，右栏只说一句，不报错也不弹窗。
  // 点某一行时带上它的编号：撤回中心打开后接「undo:编号」，把那一条摆到眼前。
  const open = (item?: WorktreeUndoItem) => {
    const opened = runtime.runCommand('undo-center.open');
    if (opened && item !== undefined) runtime.store.setState({ focus: `undo:${item.id}` });
    setNotice(opened ? '' : '没能打开撤回中心：撤回中心插件关着。到设置「插件」里打开它后再试');
  };
  /** 一行的读屏名和悬停提示：哪个文件、在撤回中心看这处改动、撤回要先批准，带上增删几行。 */
  const nameOf = (item: WorktreeUndoItem): string => {
    const head = `${item.label}：在撤回中心看这处改动，撤回要先批准`;
    if (item.added === undefined && item.removed === undefined) return head;
    return head + `（加 ${item.added ?? 0} 行，删 ${item.removed ?? 0} 行）`;
  };
  if (inReview || !changesGroupShown(rows.length, notice)) return null;
  return (
    <section className="side-group" aria-label="改动文件" data-kind="side-changes">
      <h3 className="side-head">
        <span>改动文件</span>
        {changes.length > 0 && <span>{changes.length}</span>}
      </h3>
      {notice !== '' ? <p className="side-empty">{notice}</p> : null}
      {rows.length === 0 ? null : (
        <ul className="side-list">
          {rows.map((row) =>
            row.kind === 'undone' ? (
              // 刚撤回的那行：灰着、不能点，留一会儿就没了。
              <li key={row.item.id} data-state="undone">
                <p className="side-empty">{row.item.label}：已撤回</p>
              </li>
            ) : (
              <li key={row.item.id}>
                <button
                  type="button"
                  className="side-change"
                  title={nameOf(row.item)}
                  aria-label={nameOf(row.item)}
                  onClick={() => open(row.item)}
                >
                  <span className="side-change-label">{row.item.label}</span>
                  <LineCount item={row.item} />
                </button>
                {row.warning === '' ? null : (
                  <p className="side-empty field-error" role="status">
                    {row.warning}
                  </p>
                )}
              </li>
            ),
          )}
          {changes.length > CHANGES_SHOWN && (
            <li>
              <button type="button" className="side-more" onClick={() => open()}>
                还有 {changes.length - CHANGES_SHOWN} 个文件，到撤回中心看
              </button>
            </li>
          )}
        </ul>
      )}
    </section>
  );
}
