import type { HostStatus, StartupFailure, StartModeSwitch } from '@feng/contracts';
import type { DaemonState } from './daemon';

export const HOST_STATUS_CHANNEL = 'host:get-status';
export const DAEMON_STATUS_CHANNEL = 'host:daemon-status';

export interface HostStatusExtras {
  readonly startModeReason?: string;
  readonly lastGoodAt?: string;
  readonly startModeSwitch?: StartModeSwitch | null;
  readonly startupFailure?: StartupFailure | null;
}

export function buildHostStatus(
  state: DaemonState,
  connected: boolean,
  extras: HostStatusExtras = {},
): HostStatus {
  // 只有监管状态确为运行中且已拿到真实基座 pid 与握手后，才算对外已连上；
  // 重启窗口或停止态里残留的布尔连接值不应当作可用连接。
  const effectiveConnected =
    connected && state.status === 'running' && state.pid !== null && state.handshake !== null;
  return {
    pid: state.pid ?? 0,
    version: state.handshake?.version ?? '',
    connected: effectiveConnected,
    status: state.status,
    // 档位与跳过清单都跟着基座的握手来：没握手就是还没起来，界面按正常档显示。
    startMode: state.handshake?.startMode ?? 'normal',
    skippedPlugins: state.handshake?.skippedPlugins ?? [],
    startModeReason: extras.startModeReason ?? '',
    lastGoodAt: extras.lastGoodAt ?? '',
    startModeSwitch: extras.startModeSwitch ?? null,
    startupFailure: extras.startupFailure ?? null,
    // 备份恢复的事实跟着基座握手来：老基座不带这项时按 null，界面不出横幅。
    storeRecovery: state.handshake?.storeRecovery ?? null,
  };
}
