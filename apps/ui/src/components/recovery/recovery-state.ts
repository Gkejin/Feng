import { useSyncExternalStore } from 'react';
import type {
  HostStatus,
  SkippedPlugin,
  StartMode,
  StartupFailure,
  StartModeSwitch,
} from '@feng/contracts';

export interface RecoveryView {
  readonly kind: StartMode;
  readonly title: string;
  readonly reason: string;
  readonly lastGoodAtText: string;
  readonly skipped: readonly SkippedPlugin[];
  readonly switched: StartModeSwitch | null;
  readonly switchText: string;
  readonly startupFailure: StartupFailure | null;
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
export function isSafeModeLayout(view: RecoveryView | null): boolean {
  return view !== null && view.kind === 'safe';
}

/** 正常档返回 null：所有恢复组件只用这一处判断是否出现。 */
export function toRecoveryView(status: HostStatus | null): RecoveryView | null {
  if (status === null || status.startMode === 'normal') return null;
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
  };
}

// 一台窗口只拉一次状态、只挂一个恢复监听；多个组件订阅同一份快照。
let recoveryView: RecoveryView | null = null;
let started = false;
const listeners = new Set<() => void>();

function publish(status: HostStatus): void {
  recoveryView = toRecoveryView(status);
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

/** 窗口内所有 recovery 组件共用一份状态；初始未拉到或正常档都返回 null。 */
export function useRecoveryView(): RecoveryView | null {
  return useSyncExternalStore(
    subscribe,
    () => recoveryView,
    () => null,
  );
}
