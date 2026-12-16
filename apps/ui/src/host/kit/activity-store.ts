/**
 * S25 活动通知与卡片的数据层：只从已有事件读字段，不自己编数字。
 * 线上只有 groups/state：通知三类、群后端记下的用量（报没报 token、估算、币种）和压缩次数都在里面。
 * usage/updated、context/compacted 只从测试事件进来，跟群状态落同一段。已读是本地快照，标看过不删条目。
 */
import { createContext, useContext, useMemo } from 'react';
import type { PluginHost } from '../define';
import { formatUsageCost } from '../../../../../packages/usage/src/index.mjs';
import { asDict, count, list, text } from './read';
import { tallyCompactions, type CompactionRecord, type CompactionTally } from './compaction-tally';
import { createStore, useStore, type StoreApi } from './store';

export type InboxKind = 'waiting_reply' | 'new_reply' | 'progress';

export interface ActivityItem {
  readonly id: string;
  readonly sessionId: string;
  readonly groupId: string;
  readonly memberId: string;
  readonly kind: InboxKind;
  readonly reason: string;
  readonly message: string;
  readonly at: number;
  readonly groupName: string;
  readonly memberName: string;
  readonly read: boolean;
}

export interface UsageRow {
  readonly used: number;
  readonly size: number;
  readonly cost: number | null;
  readonly currency: string;
  readonly estimated: boolean;
  readonly at: number;
  readonly reported: boolean;
}

/** 成员会话当前的环境：群后端把 acp-driver 的 session/env 转进 groups/state 的 env，按成员记最新一份。 */
export interface MemberEnv {
  readonly sessionId: string;
  readonly cwd: string;
  readonly model: string;
  readonly permissionMode: string;
  readonly at: number;
}

/** 一档额度的界面视图；剩余比例拿不到记 null，耗尽按当前时刻算。 */
interface QuotaWindowRow {
  readonly resetAt: number;
  readonly source: 'auto_error' | 'auto_status' | 'manual';
  readonly observedAt: number;
  readonly remainingPercent: number | null;
  readonly exhausted: boolean;
}

/** 按账号摊平的一行额度；current 说这是不是成员此刻在用的账号。 */
interface QuotaRow {
  readonly memberId: string;
  readonly account: string;
  readonly display: string | null;
  readonly current: boolean;
  readonly suspectSwitched: boolean;
  readonly five_hour?: QuotaWindowRow;
  readonly weekly?: QuotaWindowRow;
}

/** 外壳从额度窗口文件和当前账号算出来的原始数据；手填时带一条 manual。 */
interface QuotaRaw {
  readonly view?: Readonly<Record<string, unknown>>;
  readonly current?: Readonly<Record<string, string | null>>;
  readonly manual?: {
    readonly memberId: string;
    readonly account: string;
    readonly window: 'five_hour' | 'weekly';
    readonly resetAt: number;
    readonly now?: number;
  };
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** 一档额度照原样带出：拿不到的剩余比例是 null，不再是自动算出来的百分比。 */
function quotaWindowRow(value: unknown): QuotaWindowRow | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  const resetAt = numberOrNull(raw['resetAt']);
  const source = raw['source'];
  if (
    resetAt === null ||
    (source !== 'auto_error' && source !== 'auto_status' && source !== 'manual')
  )
    return undefined;
  return {
    resetAt,
    source,
    observedAt: numberOrNull(raw['observedAt']) ?? 0,
    remainingPercent: numberOrNull(raw['remainingPercent']),
    exhausted: raw['exhausted'] === true,
  };
}

/** 额度窗口按成员、账号摊平成行；当前账号排在前面并标出来，别的字段一律照原样带出。 */
function quotaRowsFromRaw(raw: unknown): readonly QuotaRow[] {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return [];
  const source = raw as QuotaRaw;
  if (source.view === undefined) return [];
  const rows: QuotaRow[] = [];
  for (const [memberId, accounts] of Object.entries(source.view)) {
    if (typeof accounts !== 'object' || accounts === null || Array.isArray(accounts)) continue;
    const memberRows: QuotaRow[] = [];
    for (const [account, value] of Object.entries(accounts)) {
      if (typeof value !== 'object' || value === null || Array.isArray(value)) continue;
      const entry = value as Record<string, unknown>;
      const display = typeof entry['display'] === 'string' ? entry['display'] : null;
      const fiveHour = quotaWindowRow(entry['five_hour']);
      const weekly = quotaWindowRow(entry['weekly']);
      memberRows.push({
        memberId,
        account,
        display,
        current: (source.current?.[memberId] ?? null) === account,
        suspectSwitched: entry['suspectSwitched'] === true,
        ...(fiveHour === undefined ? {} : { five_hour: fiveHour }),
        ...(weekly === undefined ? {} : { weekly }),
      });
    }
    memberRows.sort((a, b) => Number(b.current) - Number(a.current));
    rows.push(...memberRows);
  }
  const manual = source.manual;
  if (manual === undefined) return rows;
  const now = manual.now ?? Date.now();
  const index = rows.findIndex(
    (row) => row.memberId === manual.memberId && row.account === manual.account,
  );
  const base: QuotaRow =
    index < 0
      ? {
          memberId: manual.memberId,
          account: manual.account,
          display: null,
          current: (source.current?.[manual.memberId] ?? null) === manual.account,
          suspectSwitched: false,
        }
      : rows[index]!;
  const previous = base[manual.window];
  const filled: QuotaWindowRow = {
    resetAt: manual.resetAt,
    source: 'manual',
    observedAt: now,
    remainingPercent: previous?.remainingPercent ?? null,
    exhausted: manual.resetAt > now && (previous?.exhausted ?? false),
  };
  const next = { ...base, [manual.window]: filled };
  const result = [...rows];
  if (index < 0) result.push(next);
  else result[index] = next;
  return result;
}

export interface ActivityState {
  readonly items: readonly ActivityItem[];
  /**
   * 指向「最近删除」里对话的通知：先收在这里不显示，撤销删除后连已读没读一起放回 items；
   * 彻底删掉对话或删掉小组才丢（复审第四节：以前一删就丢，撤销后按未读又冒出来或再也没了）。
   */
  readonly parked: readonly ActivityItem[];
  readonly usage: Readonly<Record<string, UsageRow>>;
  readonly compacts: Readonly<Record<string, number>>;
  readonly lastCompactAt: Readonly<Record<string, number>>;
  /** 已经算进压缩次数的「成员|记录编号」，群状态重推同一批时不再加。 */
  readonly compactSeen: ReadonlySet<string>;
  readonly noUsage: ReadonlySet<string>;
  readonly env: Readonly<Record<string, MemberEnv>>;
  /** 右栏「对话概览」按对话取：成员编号 → 成员会话号（群对话~成员）→ 那一段的环境、用量。 */
  readonly envBySession: Readonly<Record<string, Readonly<Record<string, MemberEnv>>>>;
  readonly usageBySession: Readonly<Record<string, Readonly<Record<string, UsageRow>>>>;
  /** 报过用量却没报 token 数的成员会话号。 */
  readonly noUsageSessions: ReadonlySet<string>;
  /** 成员会话号 → 压缩次数；群状态每次推全部记录，照全量重数。 */
  readonly compactsBySession: Readonly<Record<string, number>>;
  /** 按账号的额度行：外壳把额度窗口和当前账号并进群状态，界面直接读这一份。 */
  readonly quotaRows: readonly QuotaRow[];
  readonly undo: readonly string[];
  readonly names: Readonly<Record<string, string>>;
  readonly groupNames: Readonly<Record<string, string>>;
  /** 有人从命令面板点了「通知」：加一次，浮层看见就开；关掉不再改这个数。 */
  readonly openRequest: number;
}

const EMPTY: ActivityState = {
  items: [],
  parked: [],
  usage: {},
  env: {},
  envBySession: {},
  usageBySession: {},
  noUsageSessions: new Set<string>(),
  compactsBySession: {},
  quotaRows: [],
  compacts: {},
  lastCompactAt: {},
  compactSeen: new Set<string>(),
  noUsage: new Set<string>(),
  undo: [],
  names: {},
  groupNames: {},
  openRequest: 0,
};

const store: StoreApi<ActivityState> = createStore<ActivityState>(() => EMPTY);

/**
 * 一个成员的一条用量：报了 token 数就记数、移出「没报」；没报就记进「没报」，只报了钱也把钱留下。
 * 群状态里后端记下的用量和测试事件都走这一段，e2e 摆出来的样子线上也真会出现。
 */
function compactTally(): CompactionTally {
  const state = store.getState();
  return {
    compacts: state.compacts,
    lastCompactAt: state.lastCompactAt,
    seen: state.compactSeen,
  };
}

function memberEnvOf(record: Record<string, unknown>): MemberEnv {
  return {
    sessionId: text(record['sessionId']),
    cwd: text(record['cwd']),
    model: text(record['model']),
    permissionMode: text(record['permissionMode']),
    at: count(record['at'], 0),
  };
}

/** 群后端给每个成员在每段对话里开一条会话，会话号写成「群对话号~成员编号」（groups/timeline.mjs memberSessionKey）。 */
export function memberSessionKey(conversationId: string, memberId: string): string {
  return `${conversationId}~${memberId}`;
}

/** 一段对话里各成员的那一份：成员编号 → 这段对话的值；没有对话号（临时新对话）时一份都没有。 */
export function ofConversation<T>(
  bySession: Readonly<Record<string, Readonly<Record<string, T>>>>,
  conversationId: string,
): Readonly<Record<string, T>> {
  const result: Record<string, T> = {};
  if (conversationId === '') return result;
  for (const [memberId, sessions] of Object.entries(bySession)) {
    const value = sessions[memberSessionKey(conversationId, memberId)];
    if (value !== undefined) result[memberId] = value;
  }
  return result;
}

/** 群状态里的压缩记录编号在 id，单独推来的压缩事件可能写在 compactionId。 */
function compactionRecord(record: Record<string, unknown>): CompactionRecord {
  return {
    memberId: text(record['memberId']),
    id: text(record['id'], text(record['compactionId'])),
    at: count(record['at'], Date.now()),
  };
}

function applyUsage(
  memberId: string,
  record: Record<string, unknown>,
  usage: Record<string, UsageRow>,
  noUsage: Set<string>,
): void {
  const used = count(record['used'], -1);
  const size = count(record['size'], -1);
  const rawCost = record['cost'];
  const costObject = asDict(rawCost);
  const cost =
    typeof rawCost === 'number'
      ? rawCost
      : costObject['amount'] !== undefined
        ? count(costObject['amount'], -1)
        : null;
  const currency = text(record['currency'], text(costObject['currency']));
  const hasTokens = record['tokenReported'] !== false && used >= 0 && size > 0;
  if (hasTokens) noUsage.delete(memberId);
  else noUsage.add(memberId);
  const hasCost = cost !== null && cost >= 0;
  if (!hasTokens && !hasCost) return;
  usage[memberId] = {
    used: hasTokens ? used : 0,
    size: hasTokens ? size : 0,
    cost: hasCost ? cost : null,
    currency,
    estimated: record['estimated'] === true,
    at: count(record['at'], Date.now()),
    reported: hasTokens,
  };
}

/** 整状态里还在的小组和（没删的）对话；状态里没带这两份（不是整份推送）回 null，不按它筛。 */
function liveTargetsOf(state: Record<string, unknown>): {
  readonly groups: ReadonlySet<string>;
  readonly sessions: ReadonlySet<string>;
  readonly trashed: ReadonlySet<string>;
} | null {
  if (!Array.isArray(state['groups']) || !Array.isArray(state['sessions'])) return null;
  const groups = new Set(list(state['groups']).map((raw) => text(asDict(raw)['id'])));
  const records = list(state['sessions']).map((raw) => asDict(raw));
  const sessions = new Set(
    records
      .filter((record) => typeof record['deletedAt'] !== 'number')
      .map((record) => text(record['id'])),
  );
  const trashed = new Set(
    records
      .filter((record) => typeof record['deletedAt'] === 'number')
      .map((record) => text(record['id'])),
  );
  return { groups, sessions, trashed };
}

/**
 * 按整状态把通知分成三份：还指向在的 → 显示；指向「最近删除」里的对话（小组还在）→ 暂存；别的丢掉。
 * 暂存里的对话撤销回来了，就带着原来的已读没读放回显示。没带整状态（live 为 null）时照旧全显示。
 */
export function sortByLiveTargets(
  items: readonly ActivityItem[],
  parked: readonly ActivityItem[],
  live: {
    readonly groups: ReadonlySet<string>;
    readonly sessions: ReadonlySet<string>;
    readonly trashed: ReadonlySet<string>;
  } | null,
): { readonly shown: ActivityItem[]; readonly parked: ActivityItem[] } {
  if (live === null) return { shown: [...items], parked: [...parked] };
  const shown: ActivityItem[] = [];
  const nextParked: ActivityItem[] = [];
  const seen = new Set<string>();
  for (const item of [...items, ...parked]) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    if (pointsToLive(item, live.groups, live.sessions)) shown.push(item);
    else if (
      live.trashed.has(item.sessionId) &&
      (item.groupId === '' || live.groups.has(item.groupId))
    ) {
      nextParked.push(item);
    }
  }
  return { shown, parked: nextParked };
}

/** 这条通知指的小组、对话还在不在；没写小组或对话（idle）的不算指向谁，留着。 */
export function pointsToLive(
  item: Pick<ActivityItem, 'groupId' | 'sessionId'>,
  groups: ReadonlySet<string>,
  sessions: ReadonlySet<string>,
): boolean {
  if (item.groupId !== '' && !groups.has(item.groupId)) return false;
  if (item.sessionId !== '' && item.sessionId !== 'idle' && !sessions.has(item.sessionId)) {
    return false;
  }
  return true;
}

/** 事件落地：真事件和测试事件走同一条路，保证 e2e 造出来的状态和线上一致。 */
export function applyActivityEvent(type: string, event: Record<string, unknown>): void {
  if (type === 'groups/state') {
    const state = asDict(event['state']);
    if (Object.keys(state).length === 0) return;
    const names: Record<string, string> = {};
    for (const member of list(state['availableMembers'])) {
      const record = asDict(member);
      const id = text(record['id']);
      if (id !== '') names[id] = text(record['label'], id);
    }
    const groupNames: Record<string, string> = {};
    for (const group of list(state['groups'])) {
      const record = asDict(group);
      const id = text(record['id']);
      if (id !== '') groupNames[id] = text(record['name'], id);
    }
    // 暂存的通知也参与合并：服务端重推同一条时认得出来，留着原来的已读没读。
    const parkedNow = store.getState().parked;
    const items = [...store.getState().items, ...parkedNow];
    for (const raw of list(state['inbox'])) {
      const record = asDict(raw);
      const id = text(record['id']);
      if (id === '') continue;
      const item: ActivityItem = {
        id,
        sessionId: text(record['sessionId'], 'idle'),
        groupId: text(record['groupId']),
        memberId: text(record['memberId'], 'fake-member'),
        kind: kindOf(text(record['kind'])),
        reason: text(record['reason']),
        message: text(record['message']),
        at: count(record['at'], Date.now()),
        groupName: groupNames[text(record['groupId'])] ?? '',
        memberName: names[text(record['memberId'])] ?? '',
        read: false,
      };
      const index = items.findIndex((entry) => entry.id === id);
      const before = index >= 0 ? items[index] : undefined;
      // 群后端同一成员同一对话的条目复用编号、来了新消息就把时刻往后挪：时刻变新了算又一条没看过的。
      if (before !== undefined)
        items[index] = { ...item, read: before.read && item.at <= before.at };
      else items.push(item);
    }
    // 删了小组、彻底删了或删进「最近删除」的对话：指向它们的通知点了只会说「没能打开这个对话」，
    // 照这份整状态里还在的小组和对话把它们去掉（2026-12-14 真机走查：删小组后「新回复」里还留着）。
    const live = liveTargetsOf(state);
    const parkedIds = new Set(parkedNow.map((item) => item.id));
    const sorted =
      live === null
        ? {
            shown: items.filter((item) => !parkedIds.has(item.id)),
            parked: items.filter((item) => parkedIds.has(item.id)),
          }
        : sortByLiveTargets(items, [], live);
    const shown = sorted.shown;
    const usage = { ...store.getState().usage };
    const noUsage = new Set(store.getState().noUsage);
    const view = asDict(state['usage']);
    for (const [memberId, raw] of Object.entries(asDict(view['byMember']))) {
      applyUsage(memberId, asDict(raw), usage, noUsage);
    }
    const compactions = list(view['context']).map((raw) => asDict(raw));
    const tally = tallyCompactions(compactTally(), compactions.map(compactionRecord));
    const env: Record<string, MemberEnv> = {};
    for (const [memberId, raw] of Object.entries(asDict(state['env']))) {
      env[memberId] = memberEnvOf(asDict(raw));
    }
    // 按对话的几份每次都是全量，照这次推来的重建，不和上一份合并。
    const envBySession: Record<string, Record<string, MemberEnv>> = {};
    for (const [memberId, sessions] of Object.entries(asDict(state['envBySession']))) {
      const rows: Record<string, MemberEnv> = {};
      for (const [sessionKey, raw] of Object.entries(asDict(sessions))) {
        rows[sessionKey] = memberEnvOf(asDict(raw));
      }
      envBySession[memberId] = rows;
    }
    const usageBySession: Record<string, Record<string, UsageRow>> = {};
    const noUsageSessions = new Set<string>();
    for (const [memberId, sessions] of Object.entries(asDict(view['bySession']))) {
      const rows: Record<string, UsageRow> = {};
      for (const [sessionKey, raw] of Object.entries(asDict(sessions))) {
        applyUsage(sessionKey, asDict(raw), rows, noUsageSessions);
      }
      usageBySession[memberId] = rows;
    }
    // 按会话的压缩次数照这次推来的全部记录重数：把成员会话号当「成员」交给同一个按编号去重的计数。
    const sessionTally = tallyCompactions(
      { compacts: {}, lastCompactAt: {}, seen: new Set<string>() },
      compactions.map((record) => ({
        ...compactionRecord(record),
        memberId: text(record['sessionId']),
      })),
    );
    const quotaRows =
      state['quota'] === undefined ? store.getState().quotaRows : quotaRowsFromRaw(state['quota']);
    store.setState({
      items: shown,
      parked: sorted.parked,
      usage,
      env,
      envBySession,
      usageBySession,
      noUsageSessions,
      compactsBySession: sessionTally.compacts,
      noUsage,
      names,
      groupNames,
      compacts: tally.compacts,
      lastCompactAt: tally.lastCompactAt,
      compactSeen: tally.seen,
      quotaRows,
    });
    // 正看着的对话里刚到的新回复和进展，用户眼前就是，不再进通知。
    if (viewingSession !== '' && pageInView()) markSeen(seenIn(shown, viewingSession));
    return;
  }
  if (type === 'usage/updated') {
    const memberId = text(event['memberId']);
    if (memberId === '') return;
    if (event['noUsage'] === true || text(event['reason']) === 'no-usage') {
      const noUsage = new Set(store.getState().noUsage);
      noUsage.add(memberId);
      store.setState({ noUsage });
      return;
    }
    const usage = { ...store.getState().usage };
    const noUsage = new Set(store.getState().noUsage);
    applyUsage(memberId, event, usage, noUsage);
    store.setState({ usage, noUsage });
    return;
  }
  if (type === 'context/compacted') {
    const tally = tallyCompactions(compactTally(), [compactionRecord(event)]);
    store.setState({
      compacts: tally.compacts,
      lastCompactAt: tally.lastCompactAt,
      compactSeen: tally.seen,
    });
  }
}

/**
 * 看过的告诉群后端（op inboxRead），它只把没看过的存盘，重开风就不再冒出来。
 * 没装群插件或还没订阅时为空：只改本地。
 */
let readSink: ((ids: readonly string[]) => void) | null = null;
/** 群插件报来的、正打开着的对话；空串是没开对话。 */
let viewingSession = '';
/** 对话区真摆在眼前：设置页、插件整页盖着时为 false（App 报来）。 */
let conversationInView = true;

/** 只在插件装上时调一次；卸下时退订，避免热重载重复接事件。 */
export function startActivity(host: PluginHost): () => void {
  const onState = (event: Record<string, unknown>): void =>
    applyActivityEvent('groups/state', event);
  // 插件只能收自己后端的事件；用量和压缩由群后端记进 groups/state 的 usage 里转发过来。
  const offs = [host.events.on('groups/state', onState)];
  readSink = (ids) => {
    // 交不上只是下次重开还冒出来，本地已经标好，不打断用户。
    void host.backend.command({ op: 'inboxRead', ids: [...ids] }).catch(() => undefined);
  };
  const onTest = (event: Event): void => {
    const detail = (event as CustomEvent<{ type: string; payload: Record<string, unknown> }>)
      .detail;
    if (detail !== undefined && typeof detail.type === 'string')
      applyActivityEvent(detail.type, detail.payload);
  };
  if (typeof window !== 'undefined') window.addEventListener('s25-test-event', onTest);
  // 窗口从最小化回来：正开着的对话这段时间到的新回复补清一遍。
  const onVisible = (): void => setViewingSession(viewingSession);
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible);
  return () => {
    if (typeof document !== 'undefined')
      document.removeEventListener('visibilitychange', onVisible);
    discardUndo();
    readSink = null;
    offs.forEach((off) => off());
    if (typeof window !== 'undefined') window.removeEventListener('s25-test-event', onTest);
  };
}

export function kindOf(value: string): InboxKind {
  if (value === 'waiting_reply' || value === 'waiting_approval' || value === 'waiting_answer')
    return 'waiting_reply';
  if (value === 'progress' || value === 'completed' || value === 'stopped') return 'progress';
  return 'new_reply';
}

export function useActivityItems(): readonly ActivityItem[] {
  return useStore(store, (state) => state.items);
}

export function useActivityUndo(): readonly string[] {
  return useStore(store, (state) => state.undo);
}

export function useActivityOpenRequest(): number {
  return useStore(store, (state) => state.openRequest);
}

/**
 * 用量卡取数的范围：右栏「对话容量」包一层、传当前对话号，卡里的用量、没报、压缩次数就只算这段对话；
 * 没包的地方（状态栏「用量」浮层）是 null，照旧看成员全部的。
 */
export const UsageScope = createContext<string | null>(null);

/** 一个成员的用量：范围是 null 看它全部的，给了对话号只看这段对话的。 */
export function usageRowIn(
  state: ActivityState,
  memberId: string,
  scope: string | null,
): UsageRow | undefined {
  return scope === null
    ? state.usage[memberId]
    : state.usageBySession[memberId]?.[memberSessionKey(scope, memberId)];
}

/** 这个成员报过用量却没报 token 数没有，范围同上。 */
export function noUsageIn(state: ActivityState, memberId: string, scope: string | null): boolean {
  return scope === null
    ? state.noUsage.has(memberId)
    : state.noUsageSessions.has(memberSessionKey(scope, memberId));
}

/** 这个成员压缩过几次，范围同上。 */
export function compactCountIn(
  state: ActivityState,
  memberId: string,
  scope: string | null,
): number {
  return scope === null
    ? (state.compacts[memberId] ?? 0)
    : (state.compactsBySession[memberSessionKey(scope, memberId)] ?? 0);
}

export function useUsageRow(memberId: string): UsageRow | undefined {
  const scope = useContext(UsageScope);
  return useStore(store, (state) => usageRowIn(state, memberId, scope));
}

export function useNoUsage(memberId: string): boolean {
  const scope = useContext(UsageScope);
  return useStore(store, (state) => noUsageIn(state, memberId, scope));
}

export function useCompactCount(memberId: string): number {
  const scope = useContext(UsageScope);
  return useStore(store, (state) => compactCountIn(state, memberId, scope));
}

/** 全部成员的用量，状态栏「用量」浮层用；右栏用 useConversationUsage。 */
export function useUsageByMember(): ActivityState['usage'] {
  return useStore(store, (state) => state.usage);
}

/** 这段对话里各成员的用量。 */
export function useConversationUsage(conversationId: string): Readonly<Record<string, UsageRow>> {
  const bySession = useStore(store, (state) => state.usageBySession);
  return useMemo(() => ofConversation(bySession, conversationId), [bySession, conversationId]);
}

/** 每个成员最新的环境，状态栏用；右栏用 useConversationEnv。 */
export function useMemberEnv(): ActivityState['env'] {
  return useStore(store, (state) => state.env);
}

/** 这段对话里各成员的环境。 */
export function useConversationEnv(conversationId: string): Readonly<Record<string, MemberEnv>> {
  const bySession = useStore(store, (state) => state.envBySession);
  return useMemo(() => ofConversation(bySession, conversationId), [bySession, conversationId]);
}

/** 全部成员里报过用量却没报 token 数的，状态栏用；右栏用 useConversationNoUsage。 */
export function useNoUsageMembers(): ActivityState['noUsage'] {
  return useStore(store, (state) => state.noUsage);
}

/** 这段对话里报过用量却没报 token 数的成员。 */
export function useConversationNoUsage(conversationId: string): readonly string[] {
  const sessions = useStore(store, (state) => state.noUsageSessions);
  return useMemo(() => noUsageMembersOf(sessions, conversationId), [sessions, conversationId]);
}

/** 没报 token 数的成员会话号里，挑出这段对话的，还原成成员编号。 */
export function noUsageMembersOf(sessions: ReadonlySet<string>, conversationId: string): string[] {
  if (conversationId === '') return [];
  const prefix = memberSessionKey(conversationId, '');
  return [...sessions]
    .filter((key) => key.startsWith(prefix) && key.length > prefix.length)
    .map((key) => key.slice(prefix.length));
}

/** 按账号的额度行：状态栏「用量」浮层的「订阅额度」一节读它。 */
export function useQuotaRows(): ActivityState['quotaRows'] {
  return useStore(store, (state) => state.quotaRows);
}

export function useGroupNames(): ActivityState['groupNames'] {
  return useStore(store, (state) => state.groupNames);
}

export function activityState(): ActivityState {
  return store.getState();
}

function commitRead(ids: readonly string[]): void {
  if (ids.length > 0) readSink?.(ids);
}

/**
 * 标看过：先改本地，记住这一批给「撤回」；上一批撤不回了，这时才告诉后端。
 * 后端没有「改回没看过」的口子，所以还能撤回的这一批留到撤回窗口过了（浮层关上、换下一批）再交。
 */
export function markRead(ids: readonly string[]): void {
  if (ids.length === 0) return;
  commitRead(store.getState().undo);
  const items = store
    .getState()
    .items.map((item) => (ids.includes(item.id) ? { ...item, read: true } : item));
  store.setState({ items, undo: [...ids] });
}

/** 窗口没被最小化、对话区没被别的页盖着：这时正打开的对话才算「看着」。 */
function pageInView(): boolean {
  return (
    conversationInView && (typeof document === 'undefined' || document.visibilityState !== 'hidden')
  );
}

/** App 报对话区是不是摆在眼前；从设置页、整页回到对话时，把正开着的对话补清一遍。 */
export function setConversationInView(shown: boolean): void {
  conversationInView = shown;
  if (shown) setViewingSession(viewingSession);
}

/**
 * 群插件告诉这里正打开哪个对话；打开时把那个对话的新回复和进展清掉，之后再来的也随到随清。
 * 传空串表示没开对话。
 */
export function setViewingSession(sessionId: string): void {
  viewingSession = sessionId;
  if (sessionId !== '' && pageInView()) markSeen(seenIn(store.getState().items, sessionId));
}

/** 自动清：正看着的对话里的新回复和进展算看过，直接交后端，不进撤回。 */
export function markSeen(ids: readonly string[]): void {
  const fresh = store
    .getState()
    .items.filter((item) => ids.includes(item.id) && !item.read)
    .map((item) => item.id);
  if (fresh.length === 0) return;
  const items = store
    .getState()
    .items.map((item) => (fresh.includes(item.id) ? { ...item, read: true } : item));
  store.setState({ items });
  commitRead(fresh);
}

/**
 * 正看着这个对话时，哪些条目算看过：新回复和进展；「等你回复」要你答了才算完，不自动清。
 */
export function seenIn(items: readonly ActivityItem[], sessionId: string): string[] {
  if (sessionId === '') return [];
  return items
    .filter((item) => !item.read && item.sessionId === sessionId && item.kind !== 'waiting_reply')
    .map((item) => item.id);
}

export function undoRead(): void {
  const ids = store.getState().undo;
  const items = store
    .getState()
    .items.map((item) => (ids.includes(item.id) ? { ...item, read: false } : item));
  store.setState({ items, undo: [] });
}

/** 撤回窗口过了：这一批交给后端存成看过。 */
export function discardUndo(): void {
  commitRead(store.getState().undo);
  store.setState({ undo: [] });
}

/** 命令面板的「通知」：浮层自己订阅这个数，看见涨了就打开。 */
export function requestOpenInbox(): void {
  store.setState((state) => ({ openRequest: state.openRequest + 1 }));
}

/** 一万以上写「12.4 万」，末尾 .0 去掉，跟规格和时间线同一套写法。 */
export function formatCount(value: number): string {
  if (!Number.isFinite(value)) return '';
  if (value < 10000) return String(Math.round(value));
  const rounded = Math.round((value / 10000) * 10) / 10;
  return (Number.isInteger(rounded) ? rounded.toFixed(0) : rounded.toFixed(1)) + ' 万';
}

export function percent(row: UsageRow | undefined): number | null {
  if (row === undefined || !row.reported || row.size <= 0) return null;
  return Math.max(0, Math.min(100, Math.floor((row.used / row.size) * 100)));
}

/** 金额只在成员真报时出现：前面写明是花费；没报币种就说清，不让人对着一个数字猜。 */
export function formatCost(row: UsageRow | undefined): string {
  if (row === undefined || row.cost === null || !Number.isFinite(row.cost) || row.cost < 0)
    return '';
  return formatUsageCost(row.cost, row.currency);
}
