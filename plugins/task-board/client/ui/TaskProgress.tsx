/**
 * 群聊时间线末尾的任务状态条：本段对话交代的件（来源对话号等于当前对话），一件一条，
 * 说清谁在做、做到哪、交回没有、通过没有；状态变了原地换字，不追加新条。
 * 同一上级拆出的几件合成一条组条；点状态条打开任务中心并展开那一件。
 * 规格见记忆仓库 项目/风/调研/界面参考/群聊里看任务进度/群聊里看任务进度.md 第三节。
 */
import { useEffect, useRef, useState } from 'react';
import {
  clock,
  createStore,
  EMPTY_WORKSPACE_STORE,
  FoldToggle,
  serviceRef,
  shownSessionId,
  useHost,
  useMemberLook,
  useService,
  useStore,
  WORKSPACE,
  type Disposer,
  type PluginHost,
  type StoreApi,
} from '@host';
import { newlyDelivered, snapshotOf, type StatusSnapshot } from './progress-changes';
import {
  changedCountText,
  displayTitle,
  doerName,
  doerOf,
  runningMeta,
  spanText,
  stuckReason,
} from './center-view';
import { useTaskBoard, type CenterEventItem, type CenterTaskItem } from './session';
import { taskFocusOf } from './open-task';
import './task-progress.css';

/** 一条对话里先露几条，其余「还有 N 件」原地展开。 */
export const PROGRESS_PREVIEW = 3;

/** 本段对话交代的、要出条的件：已取消的不出，只当分组的上级本身不出。 */
export function sessionTasks(
  tasks: readonly CenterTaskItem[],
  sessionId: string,
): CenterTaskItem[] {
  if (sessionId === '') return [];
  return tasks.filter(
    (task) =>
      (task.sourceConversationId ?? '') === sessionId &&
      task.status !== 'cancelled' &&
      !task.container,
  );
}

/**
 * 这一刻要出条的件：载荷里本段对话的件，加上先前出过、现在从载荷里消失但事件里报了通过的
 * （已结束的件不在载荷里；通过的留到切走对话）。事件里报了取消或没报的不留。
 */
export function shownTasks(
  previous: ReadonlyMap<string, CenterTaskItem>,
  live: readonly CenterTaskItem[],
  events: readonly CenterEventItem[],
): Map<string, CenterTaskItem> {
  const next = new Map<string, CenterTaskItem>();
  for (const task of live) next.set(task.id, task);
  for (const [id, task] of previous) {
    if (next.has(id)) continue;
    if (task.status === 'accepted') {
      next.set(id, task);
      continue;
    }
    const passed = events.find((event) => event.taskId === id && event.kind === 'accepted');
    if (passed !== undefined) {
      next.set(id, { ...task, status: 'accepted', finishedAt: passed.at || task.finishedAt });
    }
  }
  return next;
}

export interface ProgressText {
  readonly text: string;
  /** 进行中有进展句时的第二行。 */
  readonly sub: string;
  /** 卡住、待重排、失联、联系不上：这一行换警示色。 */
  readonly warn: boolean;
  /** 排队中：淡字。 */
  readonly faint: boolean;
}

/** 一件一行的字：沿用任务中心的说法，不另造词。 */
export function rowText(
  task: CenterTaskItem,
  now: number,
  nameOf: (memberId: string) => string,
): ProgressText {
  const title = `《${displayTitle(task)}》`;
  const name = nameOf(doerOf(task));
  const line = (text: string, warn = false, sub = '', faint = false): ProgressText => ({
    text,
    sub,
    warn,
    faint,
  });
  if (task.mergeStatus === 'blocked' || task.status === 'stuck' || task.status === 'replan') {
    return line(`卡住${title}：${stuckReason(task, name)}`, true);
  }
  if (task.status === 'lost') {
    const span = task.updatedAt > 0 ? spanText(now - task.updatedAt) : '';
    return line(`失联${title}：${span === '' ? '刚刚' : span}没动静`, true);
  }
  if (task.status === 'claimed') {
    const meta = runningMeta(task, now);
    if (meta.warn) return line(`${name} · 在做${title}· ${meta.text}`, true);
    const span = task.claimedAt > 0 ? spanText(now - task.claimedAt) : '';
    const progress = task.progressText.trim();
    return line(
      `${name} · 在做${title}· ${span === '' ? '刚开始' : span}`,
      false,
      progress === '' ? '' : `最新：${progress}`,
    );
  }
  if (task.status === 'submitted') {
    return line(`${name} · 已交回${title}· ${changedCountText(task)}`);
  }
  if (task.status === 'accepted') {
    const at = task.finishedAt > 0 ? clock(task.finishedAt) : '';
    return line(at === '' ? `${name} · 验收通过${title}` : `${name} · 验收通过${title}· ${at}`);
  }
  return line(`${title}排队中，等派给成员`, false, '', true);
}

/** 组条里一件算哪一类。 */
function stateWord(task: CenterTaskItem): string {
  if (task.mergeStatus === 'blocked' || ['stuck', 'replan'].includes(task.status)) return '卡住';
  if (task.status === 'lost') return '失联';
  if (task.status === 'claimed') return '在做';
  if (task.status === 'submitted') return '已交回';
  if (task.status === 'accepted') return '验收通过';
  return '排队中';
}

const STATE_ORDER = ['卡住', '失联', '在做', '已交回', '验收通过', '排队中'] as const;

/** 组条那一行：「《上级标题》3 件：1 在做、1 已交回、1 排队中」。 */
export function groupText(title: string, tasks: readonly CenterTaskItem[]): string {
  const counts = new Map<string, number>();
  for (const task of tasks) counts.set(stateWord(task), (counts.get(stateWord(task)) ?? 0) + 1);
  const parts = STATE_ORDER.filter((word) => counts.has(word)).map(
    (word) => `${String(counts.get(word))} ${word}`,
  );
  return `《${title}》${String(tasks.length)} 件：${parts.join('、')}`;
}

export interface ProgressItem {
  readonly kind: 'task' | 'group';
  /** 单件是任务编号，组条是上级编号。 */
  readonly id: string;
  readonly title: string;
  readonly tasks: readonly CenterTaskItem[];
}

/**
 * 按交代先后排成一条条：同一上级下有两件以上的合成组条（排在最早那件的位置），
 * 只剩一件的照单件出。组条标题用上级标题，上级不在载荷里时写「一组任务」。
 */
export function progressItems(
  shown: readonly CenterTaskItem[],
  all: readonly CenterTaskItem[],
): ProgressItem[] {
  const sorted = [...shown].sort((a, b) => a.createdAt - b.createdAt);
  const byParent = new Map<string, CenterTaskItem[]>();
  for (const task of sorted) {
    if (task.parentId === '') continue;
    byParent.set(task.parentId, [...(byParent.get(task.parentId) ?? []), task]);
  }
  const items: ProgressItem[] = [];
  const placed = new Set<string>();
  for (const task of sorted) {
    const siblings = task.parentId === '' ? [] : (byParent.get(task.parentId) ?? []);
    if (siblings.length < 2) {
      items.push({ kind: 'task', id: task.id, title: displayTitle(task), tasks: [task] });
      continue;
    }
    if (placed.has(task.parentId)) continue;
    placed.add(task.parentId);
    const parent = all.find((entry) => entry.id === task.parentId);
    items.push({
      kind: 'group',
      id: task.parentId,
      title: parent === undefined ? '一组任务' : displayTitle(parent),
      tasks: siblings,
    });
  }
  return items;
}

/** 点状态条发的焦点：任务中心接「task:」开头的，打开整页、展开那一件。 */
export function focusTargetOf(taskId: string): string {
  return taskFocusOf(taskId);
}

function TaskLine({
  task,
  now,
  nameOf,
  onOpen,
  onSession,
}: {
  readonly task: CenterTaskItem;
  readonly now: number;
  readonly nameOf: (memberId: string) => string;
  readonly onOpen: (taskId: string) => void;
  readonly onSession: (sessionId: string) => void;
}) {
  const line = rowText(task, now, nameOf);
  const sessionId = task.claimSessionId || task.lastSessionId;
  return (
    <div
      className="tp-row"
      data-task-id={task.id}
      data-warn={line.warn ? 'true' : undefined}
      data-faint={line.faint ? 'true' : undefined}
    >
      <button
        type="button"
        className="tp-main"
        title={`${line.text}（点开在任务中心看）`}
        onClick={() => onOpen(task.id)}
      >
        <span className="tp-text">{line.text}</span>
        {line.sub === '' ? null : <span className="tp-sub">{line.sub}</span>}
      </button>
      {sessionId === '' ? null : (
        <button type="button" className="link-btn tp-session" onClick={() => onSession(sessionId)}>
          去对话看
        </button>
      )}
    </div>
  );
}

function GroupLine({
  item,
  now,
  nameOf,
  onOpen,
  onSession,
}: {
  readonly item: ProgressItem;
  readonly now: number;
  readonly nameOf: (memberId: string) => string;
  readonly onOpen: (taskId: string) => void;
  readonly onSession: (sessionId: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const warn = item.tasks.some((task) => rowText(task, now, nameOf).warn);
  return (
    <div className="tp-group" data-task-id={item.id} data-warn={warn ? 'true' : undefined}>
      <button
        type="button"
        className="tp-main"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        <span className="tp-text">{groupText(item.title, item.tasks)}</span>
      </button>
      {expanded ? (
        <div className="tp-children">
          {item.tasks.map((task) => (
            <TaskLine
              key={task.id}
              task={task}
              now={now}
              nameOf={nameOf}
              onOpen={onOpen}
              onSession={onSession}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** 「12 分钟」这类说法一分钟重算一次。 */
function useMinute(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

/**
 * 状态条里有件刚变成「已交回」时记一笔：对话插件的时间线读这份，没停在底部就出「有新内容」胶囊。
 * seq 每有一回交回加一，sessionId 是哪段对话；只经宿主的服务口子给出去，不碰时间线内部。
 */
export interface ProgressNews {
  readonly seq: number;
  readonly sessionId: string;
}

export const PROGRESS_NEWS = serviceRef<{ readonly store: StoreApi<ProgressNews> }>(
  'task-board.progress-news',
);

const news = createStore<ProgressNews>(() => ({ seq: 0, sessionId: '' }));

// 状态条挂着时才提供这份服务；同时挂着几条（分屏）只提供一次，最后一条卸下时收回。
let newsHolders = 0;
let releaseNews: Disposer | null = null;

function useProvideNews(host: PluginHost): void {
  useEffect(() => {
    newsHolders += 1;
    releaseNews ??= host.services.provide(PROGRESS_NEWS, { store: news });
    return () => {
      newsHolders -= 1;
      if (newsHolders === 0 && releaseNews !== null) {
        releaseNews();
        releaseNews = null;
      }
    };
  }, [host]);
}

/** 挂在时间线末尾（跟「等你定」卡同槽，排在它前面）：先看进度，再看等你定。 */
export function TaskProgressSlot() {
  const host = useHost();
  const board = useTaskBoard();
  const workspaceService = useService(WORKSPACE);
  const workspace = useStore(workspaceService?.store ?? EMPTY_WORKSPACE_STORE);
  const lookOf = useMemberLook(workspaceService);
  const activeSession = shownSessionId(workspace);
  useProvideNews(host);
  // 跟上一次看到的这段对话的件比，有件刚变成已交回就记一笔；读完一次才开始比。
  const lastSeen = useRef<StatusSnapshot | null>(null);
  useEffect(() => {
    if (!board.loaded) return;
    const tasks = sessionTasks(board.center.tasks, activeSession);
    const fresh = newlyDelivered(lastSeen.current, activeSession, tasks);
    lastSeen.current = snapshotOf(activeSession, tasks);
    if (fresh.length > 0) {
      news.setState((state) => ({ seq: state.seq + 1, sessionId: activeSession }));
    }
  }, [board.loaded, board.center.tasks, activeSession]);
  const now = useMinute();
  const [all, setAll] = useState(false);
  // 先前出过的件：通过后从载荷里消失也留到切走对话；换了对话就清掉。
  const seen = useRef<{ session: string; tasks: ReadonlyMap<string, CenterTaskItem> }>({
    session: '',
    tasks: new Map(),
  });
  const previous = seen.current.session === activeSession ? seen.current.tasks : new Map();
  const shown = shownTasks(
    previous,
    sessionTasks(board.center.tasks, activeSession),
    board.center.events,
  );
  useEffect(() => {
    seen.current = { session: activeSession, tasks: shown };
  });
  useEffect(() => setAll(false), [activeSession]);

  const items = progressItems([...shown.values()], board.center.tasks);
  if (items.length === 0) return null;
  const nameOf = (memberId: string): string => doerName(memberId, (id) => lookOf(id).label);
  const open = (taskId: string): void => {
    host.layout.openPage('main');
    host.focus.request(focusTargetOf(taskId));
  };
  const toSession = (sessionId: string): void => {
    host.navigation.request('session', { sessionId });
    host.layout.show('center');
  };
  const visible = all ? items : items.slice(0, PROGRESS_PREVIEW);
  return (
    <div className="decision-row tp-slot" data-kind="task-progress">
      <div className="tp-list" role="list" aria-label="本段对话交代的任务">
        {visible.map((item) => (
          <div role="listitem" key={item.id}>
            {item.kind === 'group' ? (
              <GroupLine
                item={item}
                now={now}
                nameOf={nameOf}
                onOpen={open}
                onSession={toSession}
              />
            ) : (
              <TaskLine
                task={item.tasks[0]!}
                now={now}
                nameOf={nameOf}
                onOpen={open}
                onSession={toSession}
              />
            )}
          </div>
        ))}
        {items.length > PROGRESS_PREVIEW ? (
          <FoldToggle
            className="tp-more"
            open={all}
            onToggle={() => setAll(!all)}
            label={all ? '收起' : '其余'}
            count={all ? undefined : items.length - PROGRESS_PREVIEW}
            unit="件"
          />
        ) : null}
      </div>
    </div>
  );
}
