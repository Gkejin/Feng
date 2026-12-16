/**
 * 群插件装上时建的那一份：工作区仓库、对话框开关、发给后端的命令。
 * 卸下就整份丢掉（不留旧状态），下次装上重新要。组件只在装着时挂着，所以拿得到。
 */
import { useMemo } from 'react';
import {
  APPROVALS,
  createStore,
  draftKeyOf,
  EMPTY_DRAFT,
  EMPTY_APPROVALS_STORE,
  EMPTY_TIMELINE,
  EMPTY_WORKSPACE,
  EMPTY_PENDING_SCOPE,
  pendingCards,
  requestOpenInbox,
  shownSessionId,
  useMemberLook,
  useService,
  useStore,
  WORKSPACE,
  type ApprovalCard,
  type ComposerDraft,
  type Disposer,
  type MemberLook,
  type MemberOption,
  type PendingSessionScope,
  type PluginHost,
  type StoreApi,
  type TimelineState,
  type WorkspaceData,
  type WorkspaceService,
} from '@host';
import { applyEvent } from './reducer';
import { sendFailureText } from './send-failure';
import {
  parseStaleAlert,
  RUNNING_STALE_ALERT_EVENT,
  withoutStaleAlert,
  withStaleAlert,
  type StaleAlerts,
} from './stale-alert';

export type GroupDialog = 'new' | 'settings' | null;

/** 群管理命令被后端拒了：原因原样留着；编号每来一次加一，同一句话连着被拒也认得出是新的一次。 */
export interface GroupError {
  readonly seq: number;
  readonly text: string;
}

export interface UiState {
  readonly groupError: GroupError | null;
  readonly dialog: GroupDialog;
  readonly openDialog: (dialog: GroupDialog) => void;
  readonly sessionNotice: string;
  readonly showSessionNotice: (message: string) => void;
  readonly clearSessionNotice: () => void;
  /** 在回话却几分钟没新事件的对话，按对话编号记；见 stale-alert.ts。 */
  readonly staleAlerts: StaleAlerts;
  readonly clearStaleAlert: (sessionId: string) => void;
}

interface Session {
  readonly store: StoreApi<WorkspaceData>;
  readonly ui: StoreApi<UiState>;
  readonly service: WorkspaceService;
  readonly command: (payload: Record<string, unknown>) => Promise<unknown>;
  readonly host: PluginHost;
  readonly jumpToSession: (sessionId: string) => Promise<boolean>;
  /** 每个群最后打开的对话：切走再切回来，中栏回到你刚才看的那一条。 */
  readonly lastOpened: Map<string, string>;
}

let current: Session | null = null;

function live(): Session {
  if (current === null) {
    throw new Error('帮手小组插件还没装上');
  }
  return current;
}

/** 分出新对话等后端回状态最多等多久；过了还没有这个对话就算没分成。 */
const FORK_WAIT_MS = 2000;

/** 后端没分出新对话时的说法：调用方接在「没能…：」「没问出去：」后面。 */
export const FORK_FAILED = '分出新对话没成';

/** 等后端回来的状态里出现这个对话；已经有就马上回 true，等到期限还没有回 false。 */
export function waitForSession(
  store: StoreApi<WorkspaceData>,
  sessionId: string,
  timeoutMs: number,
): Promise<boolean> {
  const landed = (data: WorkspaceData): boolean =>
    data.sessions.some((session) => session.id === sessionId);
  if (landed(store.getState())) return Promise.resolve(true);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      stopWatch();
      resolve(false);
    }, timeoutMs);
    const stopWatch = store.subscribe((data) => {
      if (!landed(data)) return;
      clearTimeout(timer);
      stopWatch();
      resolve(true);
    });
  });
}

/** 命令面板里「恢复正在看的已归档对话」出不出：正看着一个对话，而且它确实已归档。 */
export function restoreAvailable(data: WorkspaceData): boolean {
  const id = shownSessionId(data);
  return id !== '' && data.sessions.some((session) => session.id === id && session.archived);
}

export function newId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function useWorkspace(): WorkspaceData;
export function useWorkspace<T>(selector: (data: WorkspaceData) => T): T;
export function useWorkspace<T>(selector?: (data: WorkspaceData) => T): T | WorkspaceData {
  const pick: (data: WorkspaceData) => T | WorkspaceData = selector ?? ((data) => data);
  return useStore(live().store, pick);
}

export function useWorkspaceService(): WorkspaceService {
  return live().service;
}

export function useUi<T>(selector: (ui: UiState) => T): T {
  return useStore(live().ui, selector);
}

export function useLookOf(): (memberId: string) => MemberLook {
  return useMemberLook(live().service);
}

/** 审批插件装着时的待批卡（新来的在上）；没装就是空的。 */
export function usePendingCards(): readonly ApprovalCard[] {
  const approvals = useService(APPROVALS);
  const data = useStore(approvals?.store ?? EMPTY_APPROVALS_STORE);
  return useMemo(() => pendingCards(data), [data]);
}

/**
 * 换到别的群：中栏回到那个群里你最后打开的对话（还在、没归档才算），没有就是它最近的那条；
 * 上一个群里点开的、新建到一半的对话不带过去。
 */
export async function switchGroup(groupId: string): Promise<void> {
  const { store, command, lastOpened } = live();
  const data = store.getState();
  if (data.activeGroupId !== groupId) {
    const remembered = lastOpened.get(groupId) ?? '';
    const usable = data.sessions.some(
      (session) =>
        session.id === remembered &&
        session.groupId === groupId &&
        !session.archived &&
        // 删进「最近删除」的不再算「最后打开的」（真机复测第 8 条）。
        session.deletedAt === undefined,
    );
    store.setState({ activeSessionId: usable ? remembered : '', newSessionPending: false });
  }
  await command({ op: 'switchGroup', groupId });
}

export async function createGroup(name: string, members: readonly MemberOption[]): Promise<void> {
  const { command } = live();
  const id = newId('g');
  await command({
    op: 'createGroup',
    id,
    name: name.trim(),
    members: members.map((member) => ({ id: member.id, label: member.label })),
  });
  await switchGroup(id);
}

/**
 * 改小组名、移出成员、删小组：后端不回结果，办成看紧跟着推来的状态，被拒看 ui 里的 groupError。
 */
export async function manageGroup(
  payload:
    | { readonly op: 'updateGroup'; readonly groupId: string; readonly name: string }
    | { readonly op: 'removeMember'; readonly groupId: string; readonly memberId: string }
    | { readonly op: 'deleteGroup'; readonly groupId: string },
): Promise<void> {
  await live().command({ ...payload });
}

/** 最近一次被后端拒的群管理命令原因，没有就是 null。 */
export function lastGroupError(): GroupError | null {
  return live().ui.getState().groupError;
}

/** 删掉当前小组后调：中栏停着的对话已经跟着小组没了，放下它，回到后端挪好的当前小组最近的那条。 */
export function leaveDeletedGroup(): void {
  live().store.setState({ activeSessionId: '', newSessionPending: false });
}

export async function setRoles(groupId: string, roles: readonly string[]): Promise<void> {
  await live().command({ op: 'setRoles', groupId, roles: [...roles] });
}

/** 装上：建仓库、登记工作区服务和两个对话框命令、接群事件，再向后端要一次全量状态。 */
export function startGroups(host: PluginHost): Disposer {
  const store = createStore<WorkspaceData>(() => EMPTY_WORKSPACE);
  const ui = createStore<UiState>((set) => ({
    groupError: null,
    dialog: null,
    openDialog: (dialog) => set({ dialog }),
    sessionNotice: '',
    showSessionNotice: (sessionNotice) => set({ sessionNotice }),
    clearSessionNotice: () => set({ sessionNotice: '' }),
    staleAlerts: {},
    clearStaleAlert: (sessionId) =>
      set(({ staleAlerts }) => ({ staleAlerts: withoutStaleAlert(staleAlerts, sessionId) })),
  }));
  const command = (payload: Record<string, unknown>): Promise<unknown> =>
    host.backend.command(payload);
  /** 已经要过最近一页的对话，免得每来一条状态就再要一遍。 */
  const requested = new Set<string>();

  const patchTimeline = (sessionId: string, change: Partial<TimelineState>): void => {
    store.setState((data) => ({
      timelines: {
        ...data.timelines,
        [sessionId]: { ...(data.timelines[sessionId] ?? EMPTY_TIMELINE), ...change },
      },
    }));
  };

  /** 中栏正在看的那条还没要过消息页就要一次：切回某个群时回到的可能是它较早的对话。 */
  function ensureCurrentLoaded(): void {
    const data = store.getState();
    const sessionId = shownSessionId(data);
    if (
      sessionId === '' ||
      requested.has(sessionId) ||
      data.timelines[sessionId]?.loaded === true
    ) {
      return;
    }
    requested.add(sessionId);
    command({ op: 'pageMessages', sessionId }).catch(() => {
      requested.delete(sessionId);
    });
  }

  function refresh(): void {
    requested.clear();
    command({ op: 'state' }).catch(() => undefined);
  }

  const lastOpened = new Map<string, string>();

  /** 界面这边先记下草稿，输入框切走再切回来就是它；后端那份由 saveDraft 命令存。 */
  const keepDraft = (key: string, draft: ComposerDraft): void => {
    if (key === '') return;
    store.setState((data) => ({ drafts: { ...data.drafts, [key]: draft } }));
  };

  /** 临时新对话上先选好的档位、模式、工作区：建好会话后按序交给后端，空的不发。 */
  const applyPendingScope = async (
    sessionId: string,
    scope: PendingSessionScope,
  ): Promise<void> => {
    if (scope.permissionTier !== '') {
      await command({
        op: 'setSessionPermission',
        sessionId,
        permissionTier: scope.permissionTier,
      });
    }
    if (scope.workspaces.length > 0) {
      await command({ op: 'setSessionWorkspaces', sessionId, workspaces: [...scope.workspaces] });
    }
    if (scope.mode !== '' && scope.mode !== 'normal') {
      await command({
        op: 'setSessionMode',
        sessionId,
        mode: scope.mode,
        ...(scope.objective === '' ? {} : { objective: scope.objective }),
        ...(scope.maxRounds > 0 ? { maxRounds: scope.maxRounds } : {}),
      });
    }
  };
  const patchPending = (change: Partial<PendingSessionScope>): void => {
    store.setState((data) => ({ pendingScope: { ...data.pendingScope, ...change } }));
  };

  const service: WorkspaceService = {
    store,
    setPermissionTier: async (sessionId, tier) => {
      if (sessionId === '') {
        patchPending({ permissionTier: tier });
        return;
      }
      await command({ op: 'setSessionPermission', sessionId, permissionTier: tier });
    },
    setWorkspaces: async (sessionId, workspaces) => {
      if (sessionId === '') {
        patchPending({ workspaces: [...workspaces] });
        return;
      }
      await command({ op: 'setSessionWorkspaces', sessionId, workspaces: [...workspaces] });
    },
    setMode: async (sessionId, mode, goal) => {
      const objective = goal?.objective?.trim() ?? '';
      const maxRounds = goal?.maxRounds ?? 0;
      if (sessionId === '') {
        patchPending({ mode, objective, maxRounds });
        return;
      }
      await command({
        op: 'setSessionMode',
        sessionId,
        mode,
        ...(objective === '' ? {} : { objective }),
        ...(maxRounds > 0 ? { maxRounds } : {}),
      });
    },
    send: async (body) => {
      const data = store.getState();
      const groupId = data.activeGroupId;
      if (groupId === '' || body.trim() === '') {
        return false;
      }
      // 发进中栏正在看的那个对话；临时新对话、群里还没有对话时新开一个，发出去就停在它上面。
      const shown = shownSessionId(data);
      const sessionId = shown === '' ? newId('s') : shown;
      const draftKey = draftKeyOf(shown, groupId);
      store.setState({ sendError: '' });
      try {
        if (shown === '') {
          // G3：新对话先按设置里的默认成员建好，再把输入框旁先选的档位、模式、工作区交过去，最后发第一句。
          await command({ op: 'newSession', id: sessionId });
          // 建好了就停到它上面：后面哪一步没成，再发还是发进这个会话，不再多建一个空会话。
          lastOpened.set(groupId, sessionId);
          store.setState({
            activeSessionId: sessionId,
            newSessionPending: false,
            pendingScope: EMPTY_PENDING_SCOPE,
          });
          await applyPendingScope(sessionId, data.pendingScope);
        }
        await command({ op: 'send', groupId, sessionId, draftKey, text: body });
        keepDraft(draftKey, EMPTY_DRAFT);
        return true;
      } catch (error: unknown) {
        store.setState({
          sendError: sendFailureText('send', error),
        });
        return false;
      }
    },
    enqueue: async (body) => {
      const data = store.getState();
      const sessionId = shownSessionId(data);
      if (sessionId === '') {
        return service.send(body);
      }
      if (body.trim() === '') {
        return false;
      }
      store.setState({ sendError: '' });
      try {
        await command({
          op: 'enqueue',
          groupId: data.activeGroupId,
          sessionId,
          draftKey: sessionId,
          text: body,
        });
        keepDraft(sessionId, EMPTY_DRAFT);
        return true;
      } catch (error: unknown) {
        store.setState({
          sendError: sendFailureText('enqueue', error),
        });
        return false;
      }
    },
    saveDraft: (key, draft) => {
      if (key === '') return;
      keepDraft(key, draft);
      const data = store.getState();
      const sessionId = key.startsWith('new:') ? '' : key;
      const groupId = key.startsWith('new:') ? key.slice(4) : data.activeGroupId;
      command({ op: 'saveDraft', sessionId, groupId, draft }).catch((error: unknown) => {
        host.log.error('草稿没存上', error);
      });
    },
    sendQueued: async (sessionId, id) => {
      await command({ op: 'sendQueued', sessionId, id });
    },
    editQueued: async (sessionId, id, text) => {
      await command({ op: 'editQueued', sessionId, id, text });
    },
    removeQueued: async (sessionId, id) => {
      await command({ op: 'removeQueued', sessionId, id });
    },
    moveQueued: async (sessionId, id, to) => {
      await command({ op: 'moveQueued', sessionId, id, to });
    },
    clearSendError: () => store.setState({ sendError: '' }),
    stop: async (sessionId) => {
      if (sessionId !== '') {
        await command({ op: 'cancel', sessionId });
      }
    },
    pauseMember: async (memberId) => {
      if (memberId !== '') {
        await command({ op: 'pauseMember', memberId });
      }
    },
    resumeMember: async (memberId) => {
      if (memberId !== '') {
        await command({ op: 'resumeMember', memberId });
      }
    },
    fork: async (sessionId, fromMessageId) => {
      const id = newId('s');
      await command({ op: 'forkSession', id, sessionId, fromMessageId });
      // 后端分不成时回的状态里没有这个新对话：不跳过去，原因交给调用方说。
      if (!(await waitForSession(store, id, FORK_WAIT_MS))) throw new Error(FORK_FAILED);
      openSession(id);
      return id;
    },
    askAside: async (sessionId, question) => {
      const text = question.trim();
      const data = store.getState();
      if (text === '' || data.activeGroupId === '') return false;
      // 标题就是问题的第一行：左栏一眼看得出问的什么；从哪分出来的由对话头那行说。
      const first = text.split(/\r?\n/u)[0] ?? text;
      const title = first.length > 24 ? first.slice(0, 24) + '…' : first;
      const id = newId('s');
      // 旁问就是侧边会话（G8）：带原会话最近一条摘要和它之后的对话，共用工作区，能把话捎回原会话。
      await command({
        op: 'forkSession',
        id,
        sessionId,
        title,
        mode: 'side',
      });
      if (!(await waitForSession(store, id, FORK_WAIT_MS))) throw new Error(FORK_FAILED);
      // 先发问题再跳过去：没发出去就把刚分出的空对话彻底删掉，人留在原对话，问题留在旁问框里再试。
      try {
        await command({ op: 'send', groupId: data.activeGroupId, sessionId: id, text });
      } catch (failure: unknown) {
        await command({ op: 'purgeSession', sessionId: id }).catch(() => undefined);
        throw failure;
      }
      openSession(id);
      return true;
    },
    loadOlder: async (sessionId) => {
      const timeline = store.getState().timelines[sessionId];
      if (
        timeline === undefined ||
        !timeline.hasMore ||
        timeline.loadingOlder ||
        timeline.nextCursor === null
      ) {
        return;
      }
      patchTimeline(sessionId, { loadingOlder: true });
      try {
        await command({ op: 'pageMessages', sessionId, cursor: timeline.nextCursor });
      } catch (failure: unknown) {
        // 放开翻页状态，错误照样抛给时间线：它写「没能加载更早的消息：原因」。
        patchTimeline(sessionId, { loadingOlder: false });
        throw failure;
      }
    },
  };

  current = { store, ui, service, command, host, jumpToSession, lastOpened };
  host.services.provide(WORKSPACE, service);
  host.events.on('groups/state', (event) => {
    store.setState((data) => applyEvent(data, event));
    const failure = (event['state'] as Record<string, unknown> | undefined)?.['groupError'];
    if (typeof failure === 'string' && failure !== '') {
      ui.setState(({ groupError }) => ({
        groupError: { seq: (groupError?.seq ?? 0) + 1, text: failure },
      }));
    }
    ensureCurrentLoaded();
  });
  host.events.on('groups/timeline', (event) => {
    store.setState((data) => applyEvent(data, event));
    // 这条对话有了新事件：停滞提醒作废。
    const sessionId = event['sessionId'];
    if (typeof sessionId === 'string') ui.getState().clearStaleAlert(sessionId);
  });
  host.events.on(RUNNING_STALE_ALERT_EVENT, (event) => {
    const parsed = parseStaleAlert(event);
    if (parsed === null) return;
    const [sessionId, alert] = parsed;
    ui.setState(({ staleAlerts }) => ({
      staleAlerts: withStaleAlert(staleAlerts, sessionId, alert),
    }));
  });
  host.connection.on((connected) => {
    if (connected) {
      refresh();
    }
  });
  // 命令都带上界面上的名字：命令面板照它列，名字与菜单、按钮同名。
  host.commands.register('groups.newGroup', {
    label: '新建帮手小组',
    keywords: ['新建小组', '创建小组', '起个小组', '建群', '新建群'],
    run: () => ui.getState().openDialog('new'),
  });
  host.commands.register('groups.openSettings', {
    label: '小组设置',
    keywords: ['成员', '角色'],
    run: () => ui.getState().openDialog('settings'),
  });
  host.commands.register('groups.newSession', {
    label: '新对话',
    shortcut: 'Ctrl+N',
    keywords: ['新对话', '开一个对话'],
    run: () => startNewSession(),
  });
  // 「恢复正在看的已归档对话」只在正看着的对话确实已归档时登记，命令面板里才有这一项；恢复了就收回。
  const restoreCommand = {
    label: '恢复正在看的已归档对话',
    keywords: ['恢复', '取消归档', '归档'],
    run: () => {
      const id = shownSessionId(store.getState());
      if (id !== '') {
        void restoreSession(id);
      }
    },
  };
  let releaseRestore: Disposer | null = null;
  const syncRestore = (data: WorkspaceData): void => {
    const wanted = restoreAvailable(data);
    if (wanted && releaseRestore === null) {
      releaseRestore = host.commands.register('groups.restoreCurrent', restoreCommand);
    } else if (!wanted && releaseRestore !== null) {
      releaseRestore();
      releaseRestore = null;
    }
  };
  syncRestore(store.getState());
  const stopRestoreSync = store.subscribe(syncRestore);
  host.commands.register('groups.openInbox', {
    label: '通知',
    keywords: ['等你回复', '未读', '活动'],
    run: () => requestOpenInbox(),
  });
  host.navigation.handle('session', ({ sessionId }) => {
    void jumpToSession(sessionId);
  });
  refresh();
  return () => {
    stopRestoreSync();
    current = null;
  };
}

/* ---------------- S24：对话的打开、新建、改名、归档恢复、按标题搜 ---------------- */

/** 打开某个对话（含已归档的）：中栏跟过去，并向后端要这一条的消息页。 */
export function openSession(sessionId: string): void {
  const { store, command, lastOpened } = live();
  const groupId = store.getState().sessions.find((session) => session.id === sessionId)?.groupId;
  if (groupId !== undefined) lastOpened.set(groupId, sessionId);
  store.setState({
    activeSessionId: sessionId,
    newSessionPending: false,
    matches: [],
    messageMatches: [],
  });
  if (sessionId !== '') {
    void command({ op: 'pageMessages', sessionId }).catch(() => undefined);
  }
}

/** 跨群也先等切群完成，再打开目标对话；找不到时刷新快照并出提示条。 */
export async function jumpToSession(sessionId: string): Promise<boolean> {
  const { store, command, ui } = live();
  const data = store.getState();
  const session = data.sessions.find((item) => item.id === sessionId);
  if (session === undefined) {
    live().host.log.error('这个对话不在了', { sessionId });
    void command({ op: 'state' }).catch(() => undefined);
    ui.getState().showSessionNotice(
      '没能打开这个对话：找不到它，可能已经彻底删除。在左边列表里选别的对话',
    );
    return false;
  }
  if (session.groupId !== data.activeGroupId) {
    try {
      await command({ op: 'switchGroup', groupId: session.groupId });
    } catch (error: unknown) {
      live().host.log.error('跳到那个群没成', error);
      return false;
    }
  }
  openSession(sessionId);
  return true;
}

/** 新对话：中栏换空白，左栏临时出一行；发出第一句才真建，一句不发切走就没了。 */
export function startNewSession(): void {
  live().store.setState({
    activeSessionId: '',
    newSessionPending: true,
    pendingScope: EMPTY_PENDING_SCOPE,
    matches: [],
    messageMatches: [],
  });
}

export async function renameSession(sessionId: string, title: string): Promise<void> {
  await live().command({ op: 'renameSession', sessionId, title });
}

export async function restoreSession(sessionId: string): Promise<void> {
  await live().command({ op: 'restoreSession', sessionId });
}

/** 当前对话要被拿走时挑下一条：本群最近更新、没归档、不是它自己；一个不剩就进新对话。 */
function leaveSession(sessionId: string): () => void {
  return leaveSessions(new Set([sessionId]));
}

/** 这几条里有没有中栏正看着的那条：有回它的编号，没有回空串（撤销删除时据此跳回去）。 */
function shownAmong(sessionIds: ReadonlySet<string>): string {
  const shown = shownSessionId(live().store.getState());
  return sessionIds.has(shown) ? shown : '';
}

/**
 * 要删的几条里有当前对话：先挑同群里最近更新、没归档、没删、也不在这批里的那条换过去，
 * 一条不剩就进新对话。当前对话不在这批里就什么都不做。
 */
function leaveSessions(sessionIds: ReadonlySet<string>): () => void {
  const data = live().store.getState();
  const shown = shownSessionId(data);
  if (!sessionIds.has(shown)) return () => undefined;
  const session = data.sessions.find((item) => item.id === shown);
  const groupId = session?.groupId ?? data.activeGroupId;
  const next =
    data.sessions
      .filter(
        (item) =>
          item.groupId === groupId &&
          !item.archived &&
          item.deletedAt === undefined &&
          !sessionIds.has(item.id),
      )
      .sort((left, right) => right.updatedAt - left.updatedAt)[0]?.id ?? '';
  return () => (next !== '' ? openSession(next) : startNewSession());
}

/**
 * 一次删勾选的几条：一起进「最近删除」，7 天内能恢复；当前对话在里面就先换走。
 * 回删之前中栏正看着、被换走的那条（没有回空串），撤销时跳回它。
 */
export async function trashSessionsAndSwitch(sessionIds: readonly string[]): Promise<string> {
  if (sessionIds.length === 0) return '';
  const batch = new Set(sessionIds);
  const shown = shownAmong(batch);
  leaveSessions(batch)();
  await live().command({ op: 'trashSessions', sessionIds: [...sessionIds] });
  return shown;
}

/** 删对话：先进「最近删除」，7 天内能恢复。删的是当前对话就先换到下一条。 */
export async function trashSessionAndSwitch(sessionId: string): Promise<void> {
  const switchAway = leaveSession(sessionId);
  switchAway();
  await live().command({ op: 'trashSession', sessionId });
}

/** 从「最近删除」拿回来。 */
export async function untrashSession(sessionId: string): Promise<void> {
  await live().command({ op: 'untrashSession', sessionId });
}

/** 撤销删除：拿回来后中栏跳到这条，不停在删时换过去的那条或「新对话」。 */
export async function untrashSessionAndOpen(sessionId: string): Promise<void> {
  await untrashSession(sessionId);
  // 先切到它所在的小组再打开（复审 R18）：删完切去别的组再点撤销，中栏和左栏要对得上。
  await jumpToSession(sessionId);
}

/** 一次删的那批整批从「最近删除」拿回来；给了 reopenId（删时正看着的那条）就跳回它。 */
export async function untrashSessions(sessionIds: readonly string[], reopenId = ''): Promise<void> {
  if (sessionIds.length === 0) return;
  await live().command({ op: 'untrashSessions', sessionIds: [...sessionIds] });
  if (reopenId !== '') await jumpToSession(reopenId);
}

/** 在「最近删除」里彻底删掉一个，连消息一起删，找不回。 */
export async function purgeSession(sessionId: string): Promise<void> {
  await live().command({ op: 'purgeSession', sessionId });
}

/** 清空「最近删除」：给了群只清这个群的（界面按群列、按群数），不给清全部群的。 */
export async function emptyTrash(groupId?: string): Promise<void> {
  // 空串在后端当「不带小组」，清全部小组的。
  await live().command({ op: 'emptyTrash', groupId: groupId ?? '' });
}

/**
 * 归档一个对话。归档的是当前对话时，先按「本群最近更新、未归档」挑下一条；
 * 一个不剩就进新对话。挑下一条这件事只能在前端按 currentSessionId 的口径算，
 * 后端的 activeGroupId 是另一个口径（见调研卡 S24 第 9 条）。
 */
export async function archiveSessionAndSwitch(sessionId: string): Promise<void> {
  const { store, command } = live();
  const data = store.getState();
  const session = data.sessions.find((item) => item.id === sessionId);
  const groupId = session?.groupId ?? data.activeGroupId;
  const wasCurrent = shownSessionId(data) === sessionId;
  let next = '';
  if (wasCurrent) {
    const rest = data.sessions
      .filter((item) => item.groupId === groupId && !item.archived && item.id !== sessionId)
      .sort((left, right) => right.updatedAt - left.updatedAt);
    next = rest[0]?.id ?? '';
  }
  await command({ op: 'archiveSession', sessionId });
  if (wasCurrent) {
    if (next !== '') {
      openSession(next);
    } else {
      startNewSession();
    }
  }
}

export async function searchSessions(keyword: string): Promise<void> {
  const needle = keyword.trim();
  if (needle === '') {
    live().store.setState({ matches: [], messageMatches: [] });
    return;
  }
  await live().command({ op: 'searchSessions', keyword: needle });
}

export function clearSearch(): void {
  live().store.setState({ matches: [], messageMatches: [] });
}
