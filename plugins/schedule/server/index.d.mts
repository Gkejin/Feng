/**
 * 定时任务插件后端（index.mjs）的类型声明：命令从 schedule/command 进来，
 * 结果经 schedule/state 按 requestId 回给调用方。运行时的行为只在 index.mjs 里。
 * 建、暂停、恢复、删除、改补跑档位（schedule-set-catchup）等命令的回执都走下面同一规则。
 */
export interface SchedulePluginContext {
  on(event: string, listener: (payload: Record<string, unknown>) => void): unknown;
  emit(event: string, payload: Record<string, unknown>): void;
  effect(callback: () => (() => void) | void, label?: string): unknown;
  [key: string]: unknown;
}

/**
 * 命令回执：这次没成时 state 上多出 ok:false 和 error（原因）；
 * 办成了照旧只有 schedules，不带这两个字段。
 */
export interface ScheduleCommandReply {
  readonly requestId?: string;
  readonly schedules?: readonly unknown[];
  readonly ok?: boolean;
  readonly error?: string;
}

export default function apply(
  ctx: SchedulePluginContext,
  resources?: Record<string, unknown>,
): Promise<unknown> | unknown;
