import { useEffect, useState } from 'react';
import { parseWorktreesStateEvent, type WorktreeUndoItem } from '@feng/contracts';
import { useRuntime, useRuntimeState } from '../../host/react';
import { useShownConversation } from './shown-conversation';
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
 * 右栏第四组「改动文件」：这次对话里成员在工作副本写下、现在还能撤回的文件，每行写对象和增删行数。
 * 点一行打开撤回中心看前后对比、决定撤不撤；这里只看不撤，撤回要过审批，不在 272px 里做。
 * 主会话直接改的文件不经工作副本，没有记录，先不列。
 * 规格见记忆仓库 项目/风/调研/界面参考/右侧面板/右侧面板.md「定下的做法」。
 */
export function ChangesSection() {
  const runtime = useRuntime();
  const [items, setItems] = useState<readonly WorktreeUndoItem[]>([]);
  const [notice, setNotice] = useState('');
  const ready = useRuntimeState((state) => worktreesLoaded(state.backendPlugins));
  const conversationId = useShownConversation();

  useEffect(() => {
    const off = window.fengApp.onPluginEvent((event) => {
      const parsed = parseWorktreesStateEvent(event);
      if (parsed?.state.undoHistory !== undefined) setItems(parsed.state.undoHistory);
    });
    return off;
  }, []);

  // 插件到位后读一次现状；读不到就保持空状态，不在右栏报错，撤回中心里有重试。
  // 没到位就等它加载（装上了基座会重报清单，这里跟着再跑一遍），不在启动时盲发命令。
  useEffect(() => {
    if (!ready) return;
    void window.fengApp.worktreesCommand({ op: 'undoHistory' }).catch(() => undefined);
  }, [ready]);

  const changes = visibleChanges(items, conversationId);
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
  return (
    <section className="side-group" aria-label="改动文件" data-kind="side-changes">
      <h3 className="side-head">
        <span>改动文件</span>
        {changes.length > 0 && <span>{changes.length}</span>}
      </h3>
      {notice !== '' ? <p className="side-empty">{notice}</p> : null}
      {changes.length === 0 ? (
        <p className="side-empty">这次对话还没有改动文件，成员改了文件会列在这里</p>
      ) : (
        <ul className="side-list">
          {changes.slice(0, CHANGES_SHOWN).map((item) => (
            <li key={item.id}>
              <button
                type="button"
                className="side-change"
                title={nameOf(item)}
                aria-label={nameOf(item)}
                onClick={() => open(item)}
              >
                <span className="side-change-label">{item.label}</span>
                <LineCount item={item} />
              </button>
            </li>
          ))}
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
