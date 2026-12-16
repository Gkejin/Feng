import { useSyncExternalStore } from 'react';
import type {
  HostStatus,
  SkippedPlugin,
  StartMode,
  StartupFailure,
  StartModeSwitch,
  StoreRecovery,
} from '@feng/contracts';

/** 横幅要说的事：退到了更小的插件组、这次开库从备份恢复过，或者后台连着重启都没起来、停下了。 */
export type RecoveryKind = StartMode | 'db-restored' | 'stopped';

export interface RecoveryView {
  readonly kind: RecoveryKind;
  readonly title: string;
  readonly reason: string;
  readonly lastGoodAtText: string;
  readonly skipped: readonly SkippedPlugin[];
  readonly switched: StartModeSwitch | null;
  readonly switchText: string;
  readonly startupFailure: StartupFailure | null;
  /** 备份恢复发生的时刻（毫秒）；不是备份恢复时为 0。 */
  readonly restoredAt: number;
}

const MODE_NAMES: Readonly<Record<StartMode, string>> = {
  normal: '正常档',
  'last-good': '上次可用配置',
  safe: '安全模式',
};

/** epoch 毫秒 → 'MM-DD HH:mm'（本地时区，两位补零）；非法值不制造假时间。 */
export function formatSwitchTime(at: number): string {
  if (!Number.isFinite(at)) return '';
  return formatLocalTime(new Date(at));
}

/** ISO 字符串 → 'MM-DD HH:mm'；非法或空串返回 ''。 */
export function formatConfigTime(iso: string): string {
  if (iso === '') return '';
  const at = Date.parse(iso);
  return Number.isFinite(at) ? formatLocalTime(new Date(at)) : '';
}

function formatLocalTime(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  const hour = String(date.getHours()).padStart(2, '0');
  const minute = String(date.getMinutes()).padStart(2, '0');
  return `${month}-${day} ${hour}:${minute}`;
}

/** 右栏汇总句：0 条 → '插件都启动了'；n 条 → '{n} 个，清单在下面'。 */
export function skippedSummary(count: number): string {
  return count === 0 ? '插件都启动了' : `${count} 个，清单在下面`;
}

/** 安全模式才出安全三栏；上次可用配置档保留正常三栏，只多一条横幅。 */
/** 打开出错的文件没成时那句：叫人再点的按钮名照眼前那个按钮写（停下页和详情里叫法不同）。 */
export function openFileFailureText(buttonLabel: string, reason: string): string {
  return `没能打开这个文件：${reason}。再点一次「${buttonLabel}」试试`;
}

export function isSafeModeLayout(view: RecoveryView | null): boolean {
  return view !== null && view.kind === 'safe';
}

/** 设置里记「备份恢复横幅点过『知道了』的那次恢复时刻」的键；设置页不显示它。 */
const DISMISSED_RESTORE_KEY = 'recovery.dismissedRestoreAt';
/** 启动时读设置最多等多久：到点还没回就按没点过算，照常出横幅。 */
const DISMISSED_LOAD_TIMEOUT_MS = 1500;

/**
 * 点过「知道了」的那次恢复不再出横幅；下次真的又恢复过（时刻不同）还会再出。
 * thisRun 是这次窗口里刚点的（写设置没成也算数），saved 是设置里记着的（重开风也算数，0 表示没点过）；
 * loading 为真时设置还没读回来，备份恢复那条先不出，免得重开风先闪一下再收起。
 */
export interface RestoreDismissal {
  readonly thisRun: number | null;
  readonly saved: number;
  readonly loading: boolean;
}

/** 设置值里取「点过知道了的那次恢复时刻」；没有、不是正的有限数都算没点过，回 0。 */
export function readDismissedRestoreAt(values: Readonly<Record<string, unknown>>): number {
  const value = values[DISMISSED_RESTORE_KEY];
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

/** 这次恢复要不要出横幅：设置还没读回来先不出；这次窗口里点过、或设置里记着同一个时刻，都不出。 */
export function shouldShowDbRestore(restoredAt: number, state: RestoreDismissal): boolean {
  if (state.loading) return false;
  if (state.thisRun !== null && Object.is(restoredAt, state.thisRun)) return false;
  return !(state.saved > 0 && restoredAt === state.saved);
}

let dismissal: RestoreDismissal = { thisRun: null, saved: 0, loading: false };
/** 每改一次 dismissal 加一，给 useRecoveryViews 当快照：点了、读回来了都要重算横幅。 */
let dismissalVersion = 0;

/** 数据库从备份恢复的视图：原数据坏了、已经自动换回备份，只剩一件事要用户知道。 */
function dbRestoreView(recovery: StoreRecovery): RecoveryView {
  const atText = formatSwitchTime(recovery.at);
  return {
    kind: 'db-restored',
    title: '已从备份恢复',
    reason:
      atText === ''
        ? '原数据损坏，已自动换回最新备份；损坏的库已留档，没有删除'
        : `原数据损坏，已自动换回 ${atText} 那份备份；损坏的库已留档，没有删除`,
    lastGoodAtText: '',
    skipped: [],
    switched: null,
    switchText: '',
    startupFailure: null,
    restoredAt: recovery.at,
  };
}

/**
 * 后台停下的视图：正常档下壳连着重拉都没起来、不再拉了。原因用壳停下前读出的失败记录，
 * 没有记录时不编原因，只说没留下。
 */
function stoppedView(failure: StartupFailure | null): RecoveryView {
  return {
    kind: 'stopped',
    title: '风的后台停了',
    reason:
      failure === null
        ? '连着重启了几次都没起来，这次没留下出错原因'
        : `连着重启了几次都没起来，停在「${failure.stage}」这一步：${failure.message}`,
    lastGoodAtText: '',
    skipped: [],
    switched: null,
    switchText: '',
    startupFailure: failure,
    restoredAt: 0,
  };
}

/** 这次开库从备份恢复过、还没点「知道了」时给备份恢复那条；和退档各算各的，两件同时发生两条都出。 */
export function toDbRestoreView(status: HostStatus | null): RecoveryView | null {
  const recovery = status?.storeRecovery ?? null;
  return recovery !== null && shouldShowDbRestore(recovery.at, dismissal)
    ? dbRestoreView(recovery)
    : null;
}

/** 主界面要出的恢复横幅，从上到下：备份恢复、退档或后台停下；都没有时是空数组。 */
export function toRecoveryViews(status: HostStatus | null): readonly RecoveryView[] {
  return [toDbRestoreView(status), toRecoveryView(status)].filter(
    (view): view is RecoveryView => view !== null,
  );
}

/**
 * 退档（上次可用配置、安全模式）或后台停下的那条；正常档在跑时返回 null。
 * 不管备份恢复：那条由 toDbRestoreView 另算，免得把安全模式和它的「回到正常启动」一起吞掉。
 */
export function toRecoveryView(status: HostStatus | null): RecoveryView | null {
  if (status === null) return null;
  if (status.startMode === 'normal') {
    return status.status === 'stopped' ? stoppedView(status.startupFailure) : null;
  }
  const lastGoodAtText = formatConfigTime(status.lastGoodAt);
  const fallback = status.startMode === 'safe' ? '按安全模式启动' : '按上次可用配置启动';
  const reason = status.startModeReason.trim() === '' ? fallback : status.startModeReason;
  const baseReason =
    status.startMode === 'safe'
      ? `只开了主会话、体检和设置，别的插件这次没加载。原因：${reason}`
      : lastGoodAtText === ''
        ? `这次用的是上次可用配置；原因：${reason}`
        : `这次用的是 ${lastGoodAtText} 那份能用的配置`;
  const detailReason =
    status.startMode === 'last-good' && status.startModeReason.trim() !== ''
      ? `；原因：${status.startModeReason}`
      : '';
  const switched = status.startModeSwitch;
  return {
    kind: status.startMode,
    title: status.startMode === 'safe' ? '安全模式' : '上次没启动起来',
    reason: baseReason + detailReason,
    lastGoodAtText,
    skipped: status.skippedPlugins,
    switched,
    switchText:
      switched === null
        ? ''
        : `从${MODE_NAMES[switched.from]}降到${MODE_NAMES[switched.to]}，连败 ${switched.failures} 次`,
    startupFailure: status.startupFailure,
    restoredAt: 0,
  };
}

// 一台窗口只拉一次状态、只挂一个恢复监听；多个组件订阅同一份快照。
let recoveryView: RecoveryView | null = null;
let started = false;
const listeners = new Set<() => void>();

/** 三栏和状态栏只认退档：后台停下的横幅由主界面按实时状态出，这里不算，状态栏也不标「已退回」。 */
function layoutViewOf(status: HostStatus | null): RecoveryView | null {
  const view = toRecoveryView(status);
  return view?.kind === 'stopped' ? null : view;
}

function notify(): void {
  for (const listener of listeners) listener();
}

function publish(status: HostStatus): void {
  recoveryView = layoutViewOf(status);
  notify();
}

function setDismissal(next: RestoreDismissal): void {
  dismissal = next;
  dismissalVersion += 1;
  notify();
}

function applySavedDismissal(values: Readonly<Record<string, unknown>>): void {
  const saved = readDismissedRestoreAt(values);
  if (saved !== dismissal.saved || dismissal.loading) {
    setDismissal({ ...dismissal, saved, loading: false });
  }
}

/** 存设置的口子：传进来而不是直接摸 window，单测好换成会失败的那种。 */
type PatchSettings = (values: Record<string, unknown>) => Promise<unknown>;

/**
 * 「知道了」写进设置，重开风也记得。写成回 true；没有口子、被拒、抛错都回 false，
 * 不往外抛、不提示：横幅这次已经收起，写不进去只是下次重开还会再说一遍。
 */
export async function saveDismissedRestore(
  at: number,
  patch: PatchSettings | undefined,
): Promise<boolean> {
  if (patch === undefined || !Number.isFinite(at) || at <= 0) return false;
  try {
    const result: unknown = await patch({ [DISMISSED_RESTORE_KEY]: at });
    if (typeof result !== 'object' || result === null) return false;
    const applied = (result as { readonly applied?: unknown }).applied;
    return Array.isArray(applied) && applied.includes(DISMISSED_RESTORE_KEY);
  } catch {
    return false;
  }
}

/** 读设置的口子：启动时拉一次，之后跟着设置变化走（别处恢复默认、这边写成了都会推过来）。 */
export interface DismissalSettingsApi {
  getSettings(): Promise<{ readonly values: Readonly<Record<string, unknown>> }>;
  onSettingsChange?(
    callback: (view: { readonly values: Readonly<Record<string, unknown>> }) => void,
  ): () => void;
}

/**
 * 启动时从设置里读「点过知道了的那次恢复」：读回来之前备份恢复那条先不出；
 * 读不出或过了 timeoutMs 还没回，都按没点过算照常出，不报错。晚到的结果照样记上。
 */
export async function loadDismissedRestore(
  api: DismissalSettingsApi,
  timeoutMs: number = DISMISSED_LOAD_TIMEOUT_MS,
): Promise<void> {
  setDismissal({ ...dismissal, loading: true });
  api.onSettingsChange?.((view) => applySavedDismissal(view.values));
  const stopWaiting = (): void => {
    if (dismissal.loading) setDismissal({ ...dismissal, loading: false });
  };
  const timer = setTimeout(stopWaiting, timeoutMs);
  try {
    applySavedDismissal((await api.getSettings()).values);
  } catch {
    // 基座还没连上之类：按没点过算，横幅照出；之后设置推过来再按推来的算。
  } finally {
    clearTimeout(timer);
    stopWaiting();
  }
}

/** 「知道了」：把这一次恢复记成已看过，横幅当场收起；同时写进设置，重开风同一次恢复不再弹。 */
export function dismissDbRestore(at: number): void {
  setDismissal({ ...dismissal, thisRun: at });
  if (typeof window === 'undefined') return;
  const api = window.fengApp;
  void saveDismissedRestore(at, (values) => api.patchSettings(values));
}

function startRecoveryStore(): void {
  if (started || typeof window === 'undefined') return;
  started = true;
  const api = window.fengApp;
  void api
    .getHostStatus()
    .then(publish)
    .catch(() => {
      // 初始态继续当 null；下一次档位推送会带来真实状态。
    });
  api.onHostStartModeChange(publish);
  void loadDismissedRestore(api);
}

function subscribe(listener: () => void): () => void {
  startRecoveryStore();
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * 主界面的恢复横幅：按传进来的宿主状态算，另外订住「知道了」——点了、设置读回来了都重算，
 * 备份恢复那条当场收起或放出。退档的视图在「知道了」前后不变，只订 useRecoveryView 不会让主界面重画。
 */
export function useRecoveryViews(status: HostStatus | null): readonly RecoveryView[] {
  useSyncExternalStore(
    subscribe,
    () => dismissalVersion,
    () => 0,
  );
  return toRecoveryViews(status);
}

/** 窗口内所有 recovery 组件共用一份状态；初始未拉到或正常档都返回 null。 */
export function useRecoveryView(): RecoveryView | null {
  return useSyncExternalStore(
    subscribe,
    () => recoveryView,
    () => null,
  );
}
