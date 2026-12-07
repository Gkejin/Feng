/**
 * S25 活动通知与卡片的数据层：只从已有事件读字段，不自己编数字。
 * 线上只有 groups/state：通知三类、群后端记下的用量（报没报 token、估算、币种）和压缩次数都在里面。
 * usage/updated、context/compacted 只从测试事件进来，跟群状态落同一段。已读是本地快照，标看过不删条目。
 */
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
  readonly usage: Readonly<Record<string, UsageRow>>;
  readonly compacts: Readonly<Record<string, number>>;
  readonly lastCompactAt: Readonly<Record<string, number>>;
  /** 已经算进压缩次数的「成员|记录编号」，群状态重推同一批时不再加。 */
  readonly compactSeen: ReadonlySet<string>;
  readonly noUsage: ReadonlySet<string>;
  readonly env: Readonly<Record<string, MemberEnv>>;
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
  usage: {},
  env: {},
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
    const items = [...store.getState().items];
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
      if (index >= 0) items[index] = { ...item, read: items[index]?.read ?? false };
      else items.push(item);
    }
    const usage = { ...store.getState().usage };
    const noUsage = new Set(store.getState().noUsage);
    const view = asDict(state['usage']);
    for (const [memberId, raw] of Object.entries(asDict(view['byMember']))) {
      applyUsage(memberId, asDict(raw), usage, noUsage);
    }
    const tally = tallyCompactions(
      compactTally(),
      list(view['context']).map((raw) => compactionRecord(asDict(raw))),
    );
    const env: Record<string, MemberEnv> = {};
    for (const [memberId, raw] of Object.entries(asDict(state['env']))) {
      const record = asDict(raw);
      env[memberId] = {
        sessionId: text(record['sessionId']),
        cwd: text(record['cwd']),
        model: text(record['model']),
        permissionMode: text(record['permissionMode']),
        at: count(record['at'], 0),
      };
    }
    const quotaRows =
      state['quota'] === undefined ? store.getState().quotaRows : quotaRowsFromRaw(state['quota']);
    store.setState({
      items,
      usage,
      env,
      noUsage,
      names,
      groupNames,
      compacts: tally.compacts,
      lastCompactAt: tally.lastCompactAt,
      compactSeen: tally.seen,
      quotaRows,
    });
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

/** 只在插件装上时调一次；卸下时退订，避免热重载重复接事件。 */
export function startActivity(host: PluginHost): () => void {
  const onState = (event: Record<string, unknown>): void =>
    applyActivityEvent('groups/state', event);
  // 插件只能收自己后端的事件；用量和压缩由群后端记进 groups/state 的 usage 里转发过来。
  const offs = [host.events.on('groups/state', onState)];
  const onTest = (event: Event): void => {
    const detail = (event as CustomEvent<{ type: string; payload: Record<string, unknown> }>)
      .detail;
    if (detail !== undefined && typeof detail.type === 'string')
      applyActivityEvent(detail.type, detail.payload);
  };
  if (typeof window !== 'undefined') window.addEventListener('s25-test-event', onTest);
  return () => {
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

export function useUsageRow(memberId: string): UsageRow | undefined {
  return useStore(store, (state) => state.usage[memberId]);
}

export function useNoUsage(memberId: string): boolean {
  return useStore(store, (state) => state.noUsage.has(memberId));
}

export function useCompactCount(memberId: string): number {
  return useStore(store, (state) => state.compacts[memberId] ?? 0);
}

export function useUsageByMember(): ActivityState['usage'] {
  return useStore(store, (state) => state.usage);
}

export function useMemberEnv(): ActivityState['env'] {
  return useStore(store, (state) => state.env);
}

export function useNoUsageMembers(): ActivityState['noUsage'] {
  return useStore(store, (state) => state.noUsage);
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

/** 只写本地 read 快照，同时记住这一批 id 给撤销条。 */
export function markRead(ids: readonly string[]): void {
  if (ids.length === 0) return;
  const items = store
    .getState()
    .items.map((item) => (ids.includes(item.id) ? { ...item, read: true } : item));
  store.setState({ items, undo: [...ids] });
}

export function undoRead(): void {
  const ids = store.getState().undo;
  const items = store
    .getState()
    .items.map((item) => (ids.includes(item.id) ? { ...item, read: false } : item));
  store.setState({ items, undo: [] });
}

export function discardUndo(): void {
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
