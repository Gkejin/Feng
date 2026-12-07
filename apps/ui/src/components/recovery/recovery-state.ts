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

/**
 * 点过「知道了」的那次恢复不再出横幅；下次真的又恢复过（时刻不同）还会再出。
 * 只活在这次窗口里，不落盘：重启后重新握手，该说的还是要说。
 */
let dismissedRestoreAt: number | null = null;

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
  return recovery !== null && recovery.at !== dismissedRestoreAt ? dbRestoreView(recovery) : null;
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
      ? `只开了管家、体检和设置，别的插件这次没加载。原因：${reason}`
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
let lastStatus: HostStatus | null = null;
let started = false;
const listeners = new Set<() => void>();

/** 三栏和状态栏只认退档：后台停下的横幅由主界面按实时状态出，这里不算，状态栏也不标「已退回」。 */
function layoutViewOf(status: HostStatus | null): RecoveryView | null {
  const view = toRecoveryView(status);
  return view?.kind === 'stopped' ? null : view;
}

function publish(status: HostStatus): void {
  lastStatus = status;
  recoveryView = layoutViewOf(status);
  for (const listener of listeners) listener();
}

/** 「知道了」：把这一次恢复记成已看过，横幅收起；同一次恢复不再弹。 */
export function dismissDbRestore(at: number): void {
  dismissedRestoreAt = at;
  recoveryView = layoutViewOf(lastStatus);
  for (const listener of listeners) listener();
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
}

function subscribe(listener: () => void): () => void {
  startRecoveryStore();
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * 主界面的恢复横幅：按传进来的宿主状态算，另外订住「知道了」——点了就重算，备份恢复那条当场收起。
 * 退档的视图在「知道了」前后不变，只订 useRecoveryView 不会让主界面重画。
 */
export function useRecoveryViews(status: HostStatus | null): readonly RecoveryView[] {
  useSyncExternalStore(
    subscribe,
    () => dismissedRestoreAt,
    () => null,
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
