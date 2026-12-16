import { useCallback, useEffect, useRef, useState } from 'react';
import {
  parseMemoryStateEvent,
  parseWorktreesStateEvent,
  type MemoryUndoItem,
  type WorktreeCheckpointItem,
  type WorktreeRecord,
  type WorktreeUndoItem,
  type WorktreeUndoPreview,
} from '@feng/contracts';
import {
  createStore,
  EMPTY_WORKSPACE_STORE,
  FoldToggle,
  groupsCommand,
  memberDisplayName,
  memoryCommand,
  messageOf,
  onPluginEvent,
  serviceRef,
  useFocusTarget,
  useMemberLook,
  useService,
  useStore,
  whenText,
  WORKSPACE,
  worktreesCommand,
  type StoreApi,
} from '@host';
import {
  checkpointCountText,
  checkpointGroupTitle,
  checkpointTag,
  groupCheckpoints,
  moreCheckpointText,
} from './checkpoint-groups';
import { DETAIL_LOADING, detailFromState, type DetailView } from './line-diff';
import { msUntilNextDeadline } from './undo-clock';
import {
  CHECKPOINT_SENT_NOTICE,
  GO_APPROVE,
  GO_APPROVE_FAILED,
  UNDO_AWAITING,
  UNDO_SENT_NOTICE,
  checkpointStateLabel,
  undoStateLabel,
} from './undo-copy';
import { matchesFilters, NOT_IN_RECENT, undoFocusPlan } from './undo-focus';
import { closeUndoCenter } from './UndoCenterDialog';
import {
  finishedKind,
  isAwaitingApproval,
  pendingUndoApproval,
  releaseKind,
  withoutSent,
  withSent,
  type UndoKind,
} from './undo-pending';
import {
  isMemoryFileItem,
  MEMORY_FILE_CONFIRM,
  memoryItemLine,
  restoreFilePayload,
} from './memory-files';
import './undo-center.css';

/** 任务中心那份账里没结束的件带标题：撤回中心只借它把任务编号换成标题，查不到就不露编号。 */
interface CenterTitles {
  readonly center: { readonly tasks: readonly { readonly id: string; readonly title: string }[] };
}
/**
 * 任务中心对外的口子（t1694）：按审批卡编号定位那张卡，没对话号的在任务中心「等你处理」里就地展开。
 * 只照名字和形状取，不引任务中心的代码；任务中心没装时取到 undefined。
 */
const OPEN_APPROVAL = serviceRef<{ readonly open: (approvalId: string) => boolean }>(
  'task-board.open-approval',
);
const TASK_BOARD = serviceRef<{ readonly store: StoreApi<CenterTitles> }>('task-board.usage');
const EMPTY_TASK_BOARD = createStore<CenterTitles>(() => ({ center: { tasks: [] } }));

/** 记忆页、撤回中心自己做的改动记成这几个操作者，显示成「我」（同记忆管理页）。 */
/** 定位到的那一条闪一下多久，跟设置搜索命中闪一下同长。 */
const FLASH_MS = 1500;
const SELF_ACTORS = new Set(['memory-page', 'undo-center']);

const MEMORY_REPLY_MS = 15_000;
let memoryRequestSeq = 0;

/** 发一条记忆命令，等同一个 requestId 的状态回包；超时算没成。 */
function askMemory(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
  memoryRequestSeq += 1;
  const requestId = `undo-center-file-${Date.now().toString(36)}-${memoryRequestSeq}`;
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      off();
      reject(new Error('记忆插件没有回话'));
    }, MEMORY_REPLY_MS);
    const off = onPluginEvent((event) => {
      const parsed = parseMemoryStateEvent(event);
      if (parsed?.state.requestId !== requestId) return;
      window.clearTimeout(timer);
      off();
      resolve(parsed.state);
    });
    memoryCommand({ ...payload, requestId }).catch((failure: unknown) => {
      window.clearTimeout(timer);
      off();
      reject(failure instanceof Error ? failure : new Error(String(failure)));
    });
  });
}

function documentVersionOf(state: Record<string, unknown>): string {
  const document = state['document'];
  if (typeof document !== 'object' || document === null) return '';
  const version = (document as Record<string, unknown>)['version'];
  return typeof version === 'string' ? version : '';
}

function failureOf(state: Record<string, unknown>): string | null {
  if (state['code'] === undefined) return null;
  return typeof state['error'] === 'string' && state['error'] !== ''
    ? state['error']
    : '没收到原因';
}

/** 工作副本后端回的报错按是哪一步说清：别的插件的操作出错也会传到这里，统一写「没能…」。 */
const OP_FAILED: Readonly<Partial<Record<string, string>>> = {
  undoWrite: '没能撤回',
  undoCheckpoint: '没能回到这个恢复点',
  previewUndoCheckpoint: '没能预览这个恢复点',
  checkpointHistoryPage: '没能读到更早的恢复点',
};

/** 「什么时候」用全软件同一种写法（@host 的 whenText）。 */
function time(value: number): string {
  return whenText(value);
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values.filter((value) => value !== ''))].sort((left, right) =>
    left.localeCompare(right, 'zh-CN'),
  );
}

/** 成员动用的工具写成一个动作，英文工具名放悬停：普通人看「跑命令」比看 bash 明白。 */
function toolText(tool: string | undefined): string {
  const name = (tool ?? '').trim();
  if (name === '' || name === 'worktree-write') return '改文件';
  if (/^git\b/i.test(name)) return '版本操作';
  if (/bash|shell|powershell|cmd|terminal|exec|command/i.test(name)) return '跑命令';
  if (/delete|remove|unlink/i.test(name)) return '删文件';
  if (/write|edit|create|patch|apply|replace/i.test(name)) return '改文件';
  if (/fetch|http|web|browser|url/i.test(name)) return '上网';
  return '其他操作';
}

/** 列表底部那行：后端总数比已显示的多时写「还有 N 条更早的记录」，全显示完就是空串、不出这行。 */
export function moreUndoText(total: number, shown: number): string {
  const rest = total - shown;
  return rest > 0 ? `还有 ${rest} 条更早的记录` : '';
}

/**
 * 后端每次只推一页撤回记录（undoOffset 起的那一页），这里拼回界面已显示的整串：
 * 第 0 页换掉最前面那段，已经翻出来的更早记录留着接在后面；更早的一页接在 offset 处；同一条只留一份。
 */
export function mergeUndoPage<T extends { readonly id: string }>(
  shown: readonly T[],
  page: readonly T[],
  offset: number,
): readonly T[] {
  const ids = new Set(page.map((item) => item.id));
  if (offset <= 0) {
    const last = page.length === 0 ? -1 : shown.findIndex((item) => item.id === page.at(-1)?.id);
    const rest = last >= 0 ? shown.slice(last + 1) : shown.slice(page.length);
    return [...page, ...rest.filter((item) => !ids.has(item.id))];
  }
  const head = shown.slice(0, offset).filter((item) => !ids.has(item.id));
  return [...head, ...page];
}

/**
 * 「看完整差异」展开的那块：在读、读不到、按行对比三种样子。没变的行折着，点「没变的 N 行」展开；
 * 加减号读屏不念，另给一句只念不显示的「加上」「删去」。
 */
function UndoDiff({
  id,
  view,
  onRetry,
}: {
  readonly id: string;
  readonly view: DetailView;
  readonly onRetry: () => void;
}) {
  const [unfolded, setUnfolded] = useState<ReadonlySet<number>>(() => new Set());
  if (view.kind === 'loading') {
    return (
      <p id={id} className="undo-muted" role="status">
        {DETAIL_LOADING}
      </p>
    );
  }
  if (view.kind === 'failed') {
    return (
      <p id={id} className="undo-error" role="alert">
        {view.reason}
        {view.retry === true ? (
          <button className="link-btn" type="button" onClick={onRetry}>
            再读一次
          </button>
        ) : null}
      </p>
    );
  }
  return (
    <div id={id} className="undo-diff" role="region" aria-label="完整差异" tabIndex={0}>
      {view.created ? <p className="undo-diff-note">改之前没有这个文件，下面都是加上的行</p> : null}
      <ol className="undo-diff-lines">
        {view.blocks.flatMap((block) =>
          block.kind === 'fold' && !unfolded.has(block.start)
            ? [
                <li key={`fold-${block.start}`} className="undo-diff-fold">
                  <FoldToggle
                    open={false}
                    onToggle={() => setUnfolded((open) => new Set(open).add(block.start))}
                    label="没变的行"
                    count={block.lines.length}
                    unit="行"
                  />
                </li>,
              ]
            : block.lines.map((line, index) => (
                <li key={block.start + index} className={`undo-diff-line is-${line.kind}`}>
                  <span className="undo-diff-mark" aria-hidden="true">
                    {line.kind === 'added' ? '+' : line.kind === 'removed' ? '−' : ''}
                  </span>
                  {line.kind === 'same' ? null : (
                    <span className="sr-only">{line.kind === 'added' ? '加上：' : '删去：'}</span>
                  )}
                  <span className="undo-diff-text">{line.text}</span>
                </li>
              )),
        )}
      </ol>
    </div>
  );
}

/** 等待批准那一行后面的「去批准」：状态里还没带上审批卡编号时不出。 */
function GoApprove({
  approvalId,
  onOpen,
  testId,
}: {
  readonly approvalId: string;
  readonly onOpen: (approvalId: string) => void;
  readonly testId: string;
}) {
  if (approvalId === '') return null;
  return (
    <>
      {' '}
      <button
        className="link-btn"
        type="button"
        data-testid={testId}
        onClick={() => onOpen(approvalId)}
      >
        {GO_APPROVE}
      </button>
    </>
  );
}

export function UndoCenter() {
  const workspace = useService(WORKSPACE);
  const data = useStore(workspace?.store ?? EMPTY_WORKSPACE_STORE);
  const look = useMemberLook(workspace);
  const taskBoard = useService(TASK_BOARD);
  const centerTasks = useStore(taskBoard?.store ?? EMPTY_TASK_BOARD, (board) => board.center.tasks);
  const openApproval = useService(OPEN_APPROVAL);
  const [sentUndo, setSentUndo] = useState<ReadonlySet<string>>(() => new Set());
  const [memory, setMemory] = useState<readonly MemoryUndoItem[]>([]);
  const [worktreeRows, setWorktreeRows] = useState<readonly WorktreeRecord[]>([]);
  const [worktreeUndo, setWorktreeUndo] = useState<readonly WorktreeUndoItem[]>([]);
  // 撤回记录总数：后端一页只推 200 条，比已显示的多就在列表底部写「还有 N 条」。
  const [undoTotal, setUndoTotal] = useState(0);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [worktreeCheckpoints, setWorktreeCheckpoints] = useState<readonly WorktreeCheckpointItem[]>(
    [],
  );
  // 恢复点也一页只推 200 个：总数比已翻出来的多，列表底写「还有 N 个更早的恢复点」。
  const [checkpointTotal, setCheckpointTotal] = useState(0);
  // 撤回发出后到有结果之前算「等待批准」：以状态里的 pendingApprovalId 为准，带上编号前那一小段界面自己记着。
  const pendingItem = (kind: UndoKind, id: string) =>
    kind === 'write'
      ? worktreeUndo.find((item) => item.id === id)
      : worktreeCheckpoints.find((item) => item.id === id);
  const awaiting = (kind: UndoKind, id: string): boolean =>
    isAwaitingApproval(sentUndo, pendingItem(kind, id), kind, id);
  const approvalOf = (kind: UndoKind, id: string): string =>
    pendingUndoApproval(pendingItem(kind, id));
  // 「已发出」提示条对的是哪一条：状态带上审批卡编号后，提示条上出「去批准」。
  const [sentTarget, setSentTarget] = useState<{ kind: UndoKind; id: string } | null>(null);
  const [loadingOlderCheckpoints, setLoadingOlderCheckpoints] = useState(false);
  const [undoPreview, setUndoPreview] = useState<WorktreeUndoPreview | null>(null);
  // 「预览回到这里」同一时间只开一条：记着开的是哪条，回包的预览编号对上才在那条下面展开。
  const [previewOpen, setPreviewOpen] = useState('');
  // 「看完整差异」同一时间只开一条：记着开的是哪条、展开区现在什么样；回包按编号对上才用。
  const [detail, setDetail] = useState<{ readonly id: string; readonly view: DetailView } | null>(
    null,
  );
  const detailOpen = useRef('');
  // 撤回前先就地确认：点「撤回…」露出后果和「确认撤回」，同一时刻只确认一条。
  const [confirming, setConfirming] = useState('');
  const [taskFilter, setTaskFilter] = useState('');
  const [memberFilter, setMemberFilter] = useState('');
  const [fromFilter, setFromFilter] = useState('');
  const [toFilter, setToFilter] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState('');

  // 还没读回来时不说「没有」；读的时候刷新按钮先灰掉，免得连点重复读。
  const [refreshing, setRefreshing] = useState(false);
  const [loaded, setLoaded] = useState(false);
  // 开着时到了最近一个撤回期限就重画一次：过了期的按钮当场收掉，不等人点了才被拒。
  const [, setTick] = useState(0);

  const memberName = (memberId: string): string =>
    memberDisplayName(look(memberId).label, memberId);
  const actorText = (actor: string): string =>
    SELF_ACTORS.has(actor) || actor.startsWith('memory-panel-') ? '我' : memberName(actor);
  const taskTitle = (taskId: string): string =>
    centerTasks.find((task) => task.id === taskId)?.title ?? '';
  const taskText = (taskId: string): string => {
    const title = taskTitle(taskId);
    return title === '' ? '' : ` · 任务「${title}」`;
  };

  const refresh = useCallback(async (): Promise<void> => {
    setError('');
    setRefreshing(true);
    // 两份清单各读各的，哪份没读到都要说出来，不让后一句盖掉前一句。
    const problems: string[] = [];
    try {
      await memoryCommand({ op: 'undoHistory' });
    } catch (failure: unknown) {
      problems.push(`没能读到记忆的撤回记录：${messageOf(failure)}`);
    }
    try {
      await worktreesCommand({ op: 'undoHistory' });
    } catch (failure: unknown) {
      problems.push(`没能读到工作副本的撤回记录：${messageOf(failure)}`);
    }
    if (problems.length > 0) setError(`${problems.join('；')}。点「刷新」再试一次`);
    setRefreshing(false);
    setLoaded(true);
  }, []);

  useEffect(() => {
    const off = onPluginEvent((event) => {
      const parsedMemory = parseMemoryStateEvent(event);
      if (parsedMemory?.state.undoHistory !== undefined) {
        setMemory(parsedMemory.state.undoHistory);
      }
      const parsedWorktrees = parseWorktreesStateEvent(event);
      if (parsedWorktrees !== null) {
        setWorktreeRows(parsedWorktrees.state.rows);
        const page = parsedWorktrees.state.undoHistory;
        if (page !== undefined) {
          const offset = parsedWorktrees.state.undoOffset ?? 0;
          setWorktreeUndo((shown) => mergeUndoPage(shown, page, offset));
          if (offset > 0) setLoadingOlder(false);
        }
        if (parsedWorktrees.state.undoTotal !== undefined) {
          setUndoTotal(parsedWorktrees.state.undoTotal);
        }
        const points = parsedWorktrees.state.checkpoints;
        if (points !== undefined) {
          // 跟撤回记录一样按页拼：第 0 页换掉最前面那段，翻出来的更早的留着接在后面。
          const offset = parsedWorktrees.state.checkpointOffset ?? 0;
          setWorktreeCheckpoints((shown) => mergeUndoPage(shown, points, offset));
          if (offset > 0) setLoadingOlderCheckpoints(false);
        }
        if (parsedWorktrees.state.checkpointTotal !== undefined) {
          setCheckpointTotal(parsedWorktrees.state.checkpointTotal);
        }
        if (parsedWorktrees.state.undoPreview !== undefined) {
          setUndoPreview(parsedWorktrees.state.undoPreview);
        }
        // 看完整差异的回包只落在展开区里：读不到的那句也写在那一条下面，不上面板顶。
        const detailView = detailFromState(detailOpen.current, parsedWorktrees.state);
        if (detailView !== null) setDetail({ id: detailOpen.current, view: detailView });
        if (parsedWorktrees.state.errors.length > 0 && parsedWorktrees.state.op !== 'undoDetail') {
          const failed = OP_FAILED[parsedWorktrees.state.op] ?? '工作副本没能办完这一步';
          setError(`${failed}：${parsedWorktrees.state.errors.join('；')}`);
          // 预览没读成：收起那条下面的「正在读预览…」，原因写在面板顶。
          if (parsedWorktrees.state.op === 'previewUndoCheckpoint') setPreviewOpen('');
          if (parsedWorktrees.state.op === 'checkpointHistoryPage')
            setLoadingOlderCheckpoints(false);
        }
        if (parsedWorktrees.state.notice !== undefined && parsedWorktrees.state.notice !== '') {
          setNotice(parsedWorktrees.state.notice);
        }
        const finished = finishedKind(parsedWorktrees.state.op);
        if (
          finished !== null &&
          (parsedWorktrees.state.errors.length > 0 || (parsedWorktrees.state.notice ?? '') !== '')
        ) {
          setSentUndo((sent) => releaseKind(sent, finished));
        }
      }
    });
    void refresh();
    return off;
  }, [refresh]);

  const undoMemory = async (item: MemoryUndoItem): Promise<void> => {
    setBusy(item.blockId);
    setError('');
    setNotice('');
    try {
      await memoryCommand({
        op: 'undo',
        blockId: item.blockId,
        expectedVersion: item.version,
        actor: 'undo-center',
        requestId: `undo-center-${Date.now()}`,
      });
      setConfirming('');
      await refresh();
    } catch (failure: unknown) {
      setError(
        `没能把「${item.label}」改回上一版：${messageOf(failure)}。可能刚被改过，点「刷新」看最新的再试`,
      );
    } finally {
      setBusy('');
    }
  };

  /** 「去批准」：叫任务中心定位那张审批卡，打开了就收起撤回中心，让人看得到卡。 */
  const goApprove = (approvalId: string): void => {
    const opened = openApproval?.open(approvalId) === true;
    if (opened) closeUndoCenter();
    else setError(GO_APPROVE_FAILED);
  };
  const sentApproval =
    sentTarget !== null && (notice === UNDO_SENT_NOTICE || notice === CHECKPOINT_SENT_NOTICE)
      ? approvalOf(sentTarget.kind, sentTarget.id)
      : '';

  /** 记忆文件回到上一版：先读现在这份的版本号，再让记忆插件把最近存的那一版写回去。 */
  const restoreMemoryFile = async (item: MemoryUndoItem): Promise<void> => {
    setBusy(item.blockId);
    setError('');
    setNotice('');
    const name = item.label;
    try {
      // 通用记忆、规则走 readRule，项目资料走 readProjectFile：先按规则读，读不了再按项目文件读。
      let current = await askMemory({ op: 'readRule', path: item.path ?? '' });
      if (failureOf(current) !== null) {
        current = await askMemory({ op: 'readProjectFile', path: item.path ?? '' });
      }
      const readProblem = failureOf(current);
      if (readProblem !== null) {
        setError(`没能把「${name}」换回上一版：读不到现在这份（${readProblem}）。点「刷新」再试`);
        return;
      }
      const state = await askMemory(
        restoreFilePayload(item, documentVersionOf(current), `undo-center-${Date.now()}`),
      );
      const problem = failureOf(state);
      if (problem !== null) {
        setError(
          state['code'] === 'memory-file-version-conflict'
            ? `没能把「${name}」换回上一版：它刚被别处改过。点「刷新」看最新的再试`
            : `没能把「${name}」换回上一版：${problem}。点「刷新」再试`,
        );
        return;
      }
      setConfirming('');
      setNotice(`已把「${name}」换回上一版；换之前的样子也存了一版，在这里还能再换回来`);
      await refresh();
    } catch (failure: unknown) {
      setError(`没能把「${name}」换回上一版：${messageOf(failure)}。点「刷新」再试`);
    } finally {
      setBusy('');
    }
  };

  const undoWorktree = async (item: WorktreeUndoItem): Promise<void> => {
    setBusy(item.id);
    setError('');
    setNotice('');
    setSentUndo((sent) => withSent(sent, 'write', item.id));
    try {
      await worktreesCommand({ op: 'undoWrite', id: item.id });
      setConfirming('');
      setNotice(UNDO_SENT_NOTICE);
      setSentTarget({ kind: 'write', id: item.id });
      await refresh();
    } catch (failure: unknown) {
      setSentUndo((sent) => withoutSent(sent, 'write', item.id));
      setError(`没能撤回「${item.label}」：${messageOf(failure)}。再点一次「确认撤回」试试`);
    } finally {
      setBusy('');
    }
  };

  const loadOlder = async (): Promise<void> => {
    setError('');
    setLoadingOlder(true);
    try {
      await worktreesCommand({ op: 'undoHistoryPage', offset: worktreeUndo.length });
    } catch (failure: unknown) {
      setLoadingOlder(false);
      setError(`没能读到更早的撤回记录：${messageOf(failure)}。再点一次试试`);
    }
  };

  /** 读这条的前后全文：回包经状态事件到，按编号对上才落进展开区；命令本身发不出去时在展开区说，能再读一次。 */
  const loadDetail = async (item: WorktreeUndoItem): Promise<void> => {
    detailOpen.current = item.id;
    setDetail({ id: item.id, view: { kind: 'loading' } });
    try {
      await worktreesCommand({ op: 'undoDetail', id: item.id });
    } catch (failure: unknown) {
      if (detailOpen.current !== item.id) return;
      setDetail({
        id: item.id,
        view: { kind: 'failed', reason: `没能读到完整内容：${messageOf(failure)}`, retry: true },
      });
    }
  };

  /** 「看完整差异」和「收起」是同一个按钮：开着的这条再点就收起，点别的条就换成那条。 */
  const toggleDetail = (item: WorktreeUndoItem): void => {
    if (detailOpen.current === item.id) {
      detailOpen.current = '';
      setDetail(null);
      return;
    }
    void loadDetail(item);
  };

  const loadOlderCheckpoints = async (): Promise<void> => {
    setError('');
    setLoadingOlderCheckpoints(true);
    try {
      await worktreesCommand({ op: 'checkpointHistoryPage', offset: worktreeCheckpoints.length });
    } catch (failure: unknown) {
      setLoadingOlderCheckpoints(false);
      setError(`没能读到更早的恢复点：${messageOf(failure)}。再点一次试试`);
    }
  };

  /** 预览在点的那一条下面就地展开；回包经状态事件到，编号对上才画出来。 */
  const previewCheckpoint = async (item: WorktreeCheckpointItem): Promise<void> => {
    setPreviewOpen(item.id);
    setBusy(`preview:${item.id}`);
    setError('');
    setNotice('');
    setUndoPreview(null);
    try {
      await worktreesCommand({ op: 'previewUndoCheckpoint', id: item.id });
    } catch (failure: unknown) {
      setPreviewOpen('');
      setError(`没能预览这个恢复点：${messageOf(failure)}。再点一次「预览回到这里」试试`);
    } finally {
      setBusy('');
    }
  };

  const closePreview = (): void => {
    setPreviewOpen('');
    setUndoPreview(null);
  };

  /** 「预览回到这里」和「收起」是同一个按钮：开着的这条再点就收起，点别的条就换成那条，跟「看完整差异」一样。 */
  const togglePreview = (item: WorktreeCheckpointItem): void => {
    if (previewOpen === item.id) closePreview();
    else void previewCheckpoint(item);
  };

  const undoCheckpoint = async (preview: WorktreeUndoPreview): Promise<void> => {
    setBusy(preview.checkpointId);
    setError('');
    setNotice('');
    if (preview.requiresApproval) {
      setSentUndo((sent) => withSent(sent, 'checkpoint', preview.checkpointId));
    }
    try {
      await worktreesCommand({
        op: 'undoCheckpoint',
        id: preview.checkpointId,
        expectedCurrentTree: preview.expectedCurrentTree,
      });
      setNotice(preview.requiresApproval ? CHECKPOINT_SENT_NOTICE : '已发出，马上回到这个恢复点');
      setSentTarget(
        preview.requiresApproval ? { kind: 'checkpoint', id: preview.checkpointId } : null,
      );
      closePreview();
      await refresh();
    } catch (failure: unknown) {
      setSentUndo((sent) => withoutSent(sent, 'checkpoint', preview.checkpointId));
      setError(`没能回到这个恢复点：${messageOf(failure)}。重新预览一次再试`);
    } finally {
      setBusy('');
    }
  };

  const restoreSession = async (sessionId: string, title: string): Promise<void> => {
    setBusy(sessionId);
    setError('');
    setNotice('');
    try {
      await groupsCommand({ op: 'restoreSession', sessionId });
      setNotice(`已恢复对话「${title}」`);
    } catch (failure: unknown) {
      setError(`没能恢复对话「${title}」：${messageOf(failure)}。再试一次`);
    } finally {
      setBusy('');
    }
  };

  useEffect(() => {
    const deadlines = [...worktreeUndo, ...worktreeCheckpoints]
      .filter((item) => item.state === 'available')
      .map((item) => item.deadline);
    const wait = msUntilNextDeadline(deadlines, Date.now());
    if (wait === null) return undefined;
    const timer = window.setTimeout(() => setTick((tick) => tick + 1), wait);
    return () => window.clearTimeout(timer);
  });

  // 右栏「改动文件」点过来的「undo:编号」：那一条看得见就滚到眼前、闪一下、焦点落在「撤回…」上；
  // 被筛掉就换成它那个任务再定位；不在最近 200 条里就在列表上方说一句。
  const [focusId, focusDone] = useFocusTarget('undo:');
  const [focusMissing, setFocusMissing] = useState(false);
  const [flashId, setFlashId] = useState('');
  const undoList = useRef<HTMLUListElement>(null);
  useEffect(() => {
    if (focusId === '') return undefined;
    const plan = undoFocusPlan(
      focusId,
      worktreeUndo,
      { task: taskFilter, member: memberFilter, from: fromFilter, to: toFilter },
      loaded,
    );
    if (plan.kind === 'wait') return undefined;
    if (plan.kind === 'refilter') {
      setTaskFilter(plan.filters.task);
      setMemberFilter(plan.filters.member);
      setFromFilter(plan.filters.from);
      setToFilter(plan.filters.to);
      return undefined;
    }
    focusDone();
    setFocusMissing(plan.kind === 'missing');
    if (plan.kind === 'missing') return undefined;
    const frame = window.requestAnimationFrame(() => {
      const row = undoList.current?.querySelector<HTMLElement>(
        `[data-undo-id="${CSS.escape(focusId)}"]`,
      );
      if (row === null || row === undefined) return;
      row.scrollIntoView({ block: 'center' });
      (row.querySelector<HTMLElement>('.undo-actions button') ?? row).focus({
        preventScroll: true,
      });
      setFlashId(focusId);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [focusId, focusDone, worktreeUndo, taskFilter, memberFilter, fromFilter, toFilter, loaded]);
  useEffect(() => {
    if (flashId === '') return undefined;
    const timer = window.setTimeout(() => setFlashId(''), FLASH_MS);
    return () => window.clearTimeout(timer);
  }, [flashId]);

  const archived = data.sessions.filter((session) => session.archived);
  const now = Date.now();
  const filters = { task: taskFilter, member: memberFilter, from: fromFilter, to: toFilter };
  const matches = (item: {
    readonly taskId: string;
    readonly memberId: string;
    readonly createdAt: number;
  }): boolean => matchesFilters({ id: '', ...item }, filters);
  const filteredUndo = worktreeUndo.filter(matches);
  const filteredCheckpoints = worktreeCheckpoints.filter(matches);
  const checkpointGroups = groupCheckpoints(filteredCheckpoints);
  const taskOptions = unique([
    ...worktreeRows.map((row) => row.taskId),
    ...worktreeUndo.map((item) => item.taskId),
    ...worktreeCheckpoints.map((item) => item.taskId),
  ]);
  const memberOptions = unique([
    ...worktreeRows.map((row) => row.memberId),
    ...worktreeUndo.map((item) => item.memberId),
    ...worktreeCheckpoints.map((item) => item.memberId),
  ]);
  const worktreeActive = (worktreeId: string): boolean =>
    worktreeRows.some((row) => row.id === worktreeId && row.status === 'active');
  const undoable = (item: WorktreeUndoItem): boolean =>
    item.undoable !== false &&
    item.state === 'available' &&
    now < item.deadline &&
    worktreeActive(item.worktreeId);
  const checkpointUndoable = (item: WorktreeCheckpointItem): boolean =>
    item.state === 'available' && now < item.deadline && worktreeActive(item.worktreeId);

  return (
    <section className="undo-center" data-testid="undo-center">
      <div className="undo-toolbar">
        {/* 页面说明不挂灰色小字（走查第 81 条），读屏照念。 */}
        <p className="sr-only">
          工作副本改动、恢复点、记忆和归档的对话都在这里撤回；过了期限或和后来的改动撞上的，不会硬撤。
        </p>
        <button className="ctl" type="button" disabled={refreshing} onClick={() => void refresh()}>
          {refreshing ? '正在刷新…' : '刷新'}
        </button>
      </div>
      {error !== '' ? (
        <p className="undo-error" role="alert">
          {error}
        </p>
      ) : null}
      {notice !== '' ? (
        <p className="undo-notice" role="status">
          {notice}
          {sentApproval === '' ? null : (
            <>
              {' '}
              <button
                className="link-btn"
                type="button"
                data-testid="undo-notice-go-approve"
                onClick={() => goApprove(sentApproval)}
              >
                {GO_APPROVE}
              </button>
            </>
          )}
        </p>
      ) : null}
      <div className="undo-filters" aria-label="筛选工作副本改动和恢复点">
        <label>
          任务
          <select
            data-testid="undo-filter-task"
            value={taskFilter}
            onChange={(event) => setTaskFilter(event.target.value)}
          >
            <option value="">全部任务</option>
            {taskOptions.map((taskId) => (
              <option key={taskId} value={taskId}>
                {taskTitle(taskId) === '' ? `任务 ${taskId}` : taskTitle(taskId)}
              </option>
            ))}
          </select>
        </label>
        <label>
          成员
          <select
            data-testid="undo-filter-member"
            value={memberFilter}
            onChange={(event) => setMemberFilter(event.target.value)}
          >
            <option value="">全部成员</option>
            {memberOptions.map((memberId) => (
              <option key={memberId} value={memberId}>
                {memberName(memberId)}
              </option>
            ))}
          </select>
        </label>
        <label>
          开始时间
          <input
            type="datetime-local"
            data-testid="undo-filter-from"
            value={fromFilter}
            onChange={(event) => setFromFilter(event.target.value)}
          />
        </label>
        <label>
          结束时间
          <input
            type="datetime-local"
            data-testid="undo-filter-to"
            value={toFilter}
            onChange={(event) => setToFilter(event.target.value)}
          />
        </label>
      </div>
      <h3>工作副本改动</h3>
      {filteredUndo.length === 0 ? (
        <p className="undo-empty">{loaded ? '没有符合筛选条件的工作副本改动。' : '正在读…'}</p>
      ) : null}
      {focusMissing ? (
        <p className="undo-notice" role="status" data-testid="undo-focus-missing">
          {moreUndoText(undoTotal, worktreeUndo.length) === ''
            ? NOT_IN_RECENT
            : `${NOT_IN_RECENT}，点列表下面「再看更早的」往前找`}
        </p>
      ) : null}
      <ul className="undo-list worktree-undo-list" ref={undoList}>
        {filteredUndo.map((item) => {
          const expired = item.state === 'available' && now >= item.deadline;
          const canUndo = undoable(item);
          const waiting = canUndo && awaiting('write', item.id);
          return (
            <li
              key={item.id}
              data-testid="worktree-undo-item"
              data-undo-id={item.id}
              tabIndex={-1}
              className={flashId === item.id ? 'is-flash' : undefined}
              data-state={item.state}
              data-can-undo={canUndo ? 'yes' : 'no'}
              data-awaiting={waiting ? 'yes' : undefined}
            >
              <div className="undo-item-body">
                <strong>{item.label}</strong>
                <span title={item.tool ?? ''}>
                  {memberName(item.memberId)} · {toolText(item.tool)}
                  {taskText(item.taskId)} · {time(item.createdAt)}
                </span>
                {item.relativePath === '' ? null : (
                  <p>
                    文件：<span title={item.path}>{item.relativePath}</span>
                  </p>
                )}
                <p>影响：{item.impact}</p>
                {item.kind === 'external' ? null : (
                  <>
                    <p className="undo-preview">
                      改之前：{item.beforePreview === '' ? '没有这个文件' : item.beforePreview}
                    </p>
                    <p className="undo-preview">改之后：{item.afterPreview}</p>
                    {canUndo ? (
                      <button
                        className="link-btn undo-diff-toggle"
                        type="button"
                        data-testid="worktree-undo-diff"
                        aria-expanded={detail?.id === item.id}
                        aria-controls={detail?.id === item.id ? `undo-diff-${item.id}` : undefined}
                        onClick={() => toggleDetail(item)}
                      >
                        {detail?.id === item.id ? '收起' : '看完整差异'}
                      </button>
                    ) : null}
                    {canUndo && detail?.id === item.id ? (
                      <UndoDiff
                        key={item.id}
                        id={`undo-diff-${item.id}`}
                        view={detail.view}
                        onRetry={() => void loadDetail(item)}
                      />
                    ) : null}
                  </>
                )}
                {waiting ? (
                  <span className="undo-awaiting" data-testid="worktree-undo-awaiting">
                    {UNDO_AWAITING}
                    <GoApprove
                      approvalId={approvalOf('write', item.id)}
                      onOpen={goApprove}
                      testId="worktree-undo-go-approve"
                    />
                  </span>
                ) : (
                  <span className={canUndo ? 'undo-risk' : 'undo-muted'}>
                    {undoStateLabel(item, expired, worktreeActive(item.worktreeId))}
                    {canUndo ? `，${time(item.deadline)} 前有效` : ''}
                  </span>
                )}
              </div>
              {canUndo ? (
                <div className="undo-actions">
                  {confirming === item.id && !waiting ? (
                    <>
                      <span className="undo-muted">
                        文件会改回改之前的样子，要先在「审批」里批准
                      </span>
                      <button
                        className="ctl"
                        type="button"
                        data-testid="worktree-undo-run"
                        aria-label={`确认撤回「${item.label}」`}
                        disabled={busy !== ''}
                        onClick={() => void undoWorktree(item)}
                      >
                        {busy === item.id ? '正在撤回…' : '确认撤回'}
                      </button>
                      <button className="ctl" type="button" onClick={() => setConfirming('')}>
                        不撤
                      </button>
                    </>
                  ) : (
                    <button
                      className="ctl"
                      type="button"
                      aria-label={`撤回「${item.label}」`}
                      disabled={busy !== '' || waiting}
                      onClick={() => setConfirming(item.id)}
                    >
                      撤回…
                    </button>
                  )}
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
      {moreUndoText(undoTotal, worktreeUndo.length) === '' ? null : (
        <p className="undo-empty undo-more">
          {moreUndoText(undoTotal, worktreeUndo.length)}
          <button
            className="link-btn"
            type="button"
            data-testid="worktree-undo-more"
            disabled={loadingOlder}
            onClick={() => void loadOlder()}
          >
            {loadingOlder ? '正在读…' : '再看更早的'}
          </button>
        </p>
      )}
      <h3>恢复点</h3>
      <p className="undo-empty">选一个点预览；确认后，这个点之后的改动会一起撤回。</p>
      {filteredCheckpoints.length === 0 ? (
        <p className="undo-empty">{loaded ? '没有符合筛选条件的恢复点。' : '正在读…'}</p>
      ) : null}
      {/* 按任务分组，组头用右栏组头那套样子；预览就地展开在点的那一条下面，同一时间只开一条。 */}
      <div className="worktree-checkpoint-groups" data-testid="worktree-checkpoint-list">
        {checkpointGroups.map((group) => {
          const title = checkpointGroupTitle(group.taskId, taskTitle(group.taskId));
          return (
            <section
              key={`task:${group.taskId}`}
              className="checkpoint-group"
              data-testid="worktree-checkpoint-group"
              aria-label={title}
            >
              <h4 className="checkpoint-group-head">
                <span>{title}</span>
                <span>{checkpointCountText(group.items.length)}</span>
              </h4>
              <ul className="undo-list worktree-checkpoint-list">
                {group.items.map((item) => {
                  const expired = item.state === 'available' && now >= item.deadline;
                  const canUndo = checkpointUndoable(item);
                  const waiting = canUndo && awaiting('checkpoint', item.id);
                  const open = previewOpen === item.id;
                  const preview =
                    open && undoPreview?.checkpointId === item.id ? undoPreview : null;
                  const tag = checkpointTag(item);
                  return (
                    <li
                      key={item.id}
                      data-testid="worktree-checkpoint-item"
                      data-state={item.state}
                      data-can-undo={canUndo ? 'yes' : 'no'}
                      data-awaiting={waiting ? 'yes' : undefined}
                    >
                      <div className="undo-item-body">
                        <strong>
                          {tag === '' ? null : (
                            <span className="checkpoint-first" data-testid="checkpoint-first">
                              {tag}
                            </span>
                          )}
                          {item.label}
                        </strong>
                        {/* 组头已经写了任务，这里不再重复任务名。 */}
                        <span title={item.tool}>
                          {memberName(item.memberId)} · {toolText(item.tool)} ·{' '}
                          {time(item.createdAt)}
                        </span>
                        {waiting ? (
                          <span
                            className="undo-awaiting"
                            data-testid="worktree-checkpoint-awaiting"
                          >
                            {UNDO_AWAITING}
                            <GoApprove
                              approvalId={approvalOf('checkpoint', item.id)}
                              onOpen={goApprove}
                              testId="worktree-checkpoint-go-approve"
                            />
                          </span>
                        ) : (
                          <span className={canUndo ? 'undo-risk' : 'undo-muted'}>
                            {checkpointStateLabel(item, expired, worktreeActive(item.worktreeId))}
                          </span>
                        )}
                        {!open ? null : preview === null ? (
                          <p
                            id={`checkpoint-preview-${item.id}`}
                            className="undo-checkpoint-preview undo-empty"
                            role="status"
                          >
                            正在读预览…
                          </p>
                        ) : (
                          <section
                            id={`checkpoint-preview-${item.id}`}
                            className="undo-checkpoint-preview"
                            data-testid="worktree-undo-preview"
                          >
                            <h4>回到这个恢复点，会撤回这些文件的改动</h4>
                            {preview.blocked ? (
                              <p className="undo-error" role="alert">
                                回不到这个恢复点：{preview.reason}
                              </p>
                            ) : (
                              <>
                                {preview.files.length === 0 ? (
                                  <p className="undo-empty">没有文件变化。</p>
                                ) : (
                                  <ul className="undo-preview-files">
                                    {preview.files.map((file) => (
                                      <li key={file}>{file}</li>
                                    ))}
                                  </ul>
                                )}
                                <p>
                                  {preview.requiresApproval
                                    ? '要先在「审批」里批准，批准后才会改回这些文件。'
                                    : '不用审批，确认后马上改回这些文件。'}
                                </p>
                                <button
                                  className="ctl"
                                  type="button"
                                  data-testid="worktree-checkpoint-run"
                                  disabled={
                                    busy !== '' || awaiting('checkpoint', preview.checkpointId)
                                  }
                                  onClick={() => void undoCheckpoint(preview)}
                                >
                                  {busy === preview.checkpointId
                                    ? '正在撤回…'
                                    : preview.requiresApproval
                                      ? '确认回到这个恢复点（需审批）'
                                      : '确认回到这个恢复点'}
                                </button>
                              </>
                            )}
                            <button className="ctl" type="button" onClick={closePreview}>
                              不回了
                            </button>
                          </section>
                        )}
                      </div>
                      <div className="undo-actions">
                        <button
                          className="ctl"
                          type="button"
                          data-testid="worktree-checkpoint-preview"
                          aria-label={
                            open
                              ? `收起「${item.label}」的预览`
                              : `预览回到「${item.label}」这个恢复点`
                          }
                          aria-expanded={open}
                          aria-controls={open ? `checkpoint-preview-${item.id}` : undefined}
                          disabled={!open && (!canUndo || busy !== '' || waiting)}
                          onClick={() => togglePreview(item)}
                        >
                          {busy === `preview:${item.id}`
                            ? '正在读预览…'
                            : open
                              ? '收起'
                              : '预览回到这里'}
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })}
      </div>
      {moreCheckpointText(checkpointTotal, worktreeCheckpoints.length) === '' ? null : (
        <p className="undo-empty undo-more">
          {moreCheckpointText(checkpointTotal, worktreeCheckpoints.length)}
          <button
            className="link-btn"
            type="button"
            data-testid="worktree-checkpoint-more"
            disabled={loadingOlderCheckpoints}
            onClick={() => void loadOlderCheckpoints()}
          >
            {loadingOlderCheckpoints ? '正在读…' : '再看更早的恢复点'}
          </button>
        </p>
      )}
      <h3>记忆</h3>
      {memory.length === 0 ? (
        <p className="undo-empty">{loaded ? '没有能撤回的记忆改动。' : '正在读…'}</p>
      ) : null}
      <ul className="undo-list">
        {memory.map((item) => (
          <li key={item.blockId}>
            <div>
              <strong>{item.label}</strong>
              <span>
                {actorText(item.actor)} · {time(item.createdAt)}
              </span>
              <p>{memoryItemLine(item)}</p>
            </div>
            {confirming === `memory:${item.blockId}` ? (
              <div className="undo-actions">
                <span className="undo-muted">
                  {isMemoryFileItem(item) ? MEMORY_FILE_CONFIRM : '现在的内容会换成上一版'}
                </span>
                <button
                  className="ctl"
                  type="button"
                  aria-label={`确认把「${item.label}」改回上一版`}
                  disabled={busy !== ''}
                  onClick={() =>
                    void (isMemoryFileItem(item) ? restoreMemoryFile(item) : undoMemory(item))
                  }
                >
                  {busy === item.blockId ? '正在撤回…' : '确认改回'}
                </button>
                <button className="ctl" type="button" onClick={() => setConfirming('')}>
                  不改
                </button>
              </div>
            ) : (
              <button
                className="ctl"
                type="button"
                aria-label={`把「${item.label}」改回上一版`}
                disabled={busy !== ''}
                onClick={() => setConfirming(`memory:${item.blockId}`)}
              >
                回到上一版…
              </button>
            )}
          </li>
        ))}
      </ul>
      <h3>归档的对话</h3>
      {archived.length === 0 ? <p className="undo-empty">没有归档的对话。</p> : null}
      <ul className="undo-list">
        {archived.map((session) => (
          <li key={session.id}>
            <div>
              <strong>{session.title}</strong>
              <span>{time(session.archivedAt ?? session.updatedAt)}</span>
            </div>
            <button
              className="ctl"
              type="button"
              aria-label={`恢复对话「${session.title}」`}
              disabled={busy !== ''}
              onClick={() => void restoreSession(session.id, session.title)}
            >
              {busy === session.id ? '正在恢复…' : '恢复对话'}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
