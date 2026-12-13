/** 体检报告的前端形状与宿主服务引用：字段跟后端 check.d.mts 对齐，不在界面另算。 */
import { serviceRef } from '../define';
import type { ReadonlyStore } from '../kit/store';

export type HealthStatusText = '正常' | '有问题' | '查不了';
export type HealthLevel = 'required' | 'suggested' | 'optional';
export type HealthCheckName = 'installed' | 'version' | 'login' | 'quota';

export interface HealthCheckItem {
  readonly name: HealthCheckName;
  readonly status: HealthStatusText;
  readonly detail: string;
  readonly fix: string | null;
  readonly executablePath: string | null;
  readonly version: string | null;
}

export interface HealthRowView {
  readonly id: string;
  readonly label: string;
  readonly level: HealthLevel;
  readonly status: HealthStatusText;
  readonly line: string;
  readonly fix: string | null;
  readonly checks: readonly HealthCheckItem[];
}

/** 后端每查完一行报一次：已查几项、共几项、这一行。 */
export interface HealthProgressView {
  readonly done: number;
  readonly total: number;
  readonly row: HealthRowView;
}

export interface HealthReportView {
  readonly checkedAt: number;
  /** 后端算好的用时（毫秒），界面不再计时。 */
  readonly durationMs: number;
  readonly rows: readonly HealthRowView[];
  readonly skipped: readonly { readonly id: string; readonly label: string }[];
}

/** 界面阶段：没查过 / 正在查 / 查好了 / 整张卡没跑成。 */
export type HealthPhase = 'idle' | 'checking' | 'ready' | 'failed';

export interface HealthUiState {
  readonly phase: HealthPhase;
  readonly report: HealthReportView | null;
  readonly progress: HealthProgressView | null;
  /** 整张卡没跑成的原因（只放人话，不放堆栈）。 */
  readonly error: string;
}

export interface HealthService {
  readonly store: ReadonlyStore<HealthUiState>;
  readonly run: () => Promise<void>;
}

export const HEALTH = serviceRef<HealthService>('health.report');
