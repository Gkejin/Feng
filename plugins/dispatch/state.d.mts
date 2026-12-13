export declare function createDispatchState(options?: Record<string, unknown>): any;
export declare function viewState(state: any): Record<string, unknown>;
export declare function setToneScript(state: any, scriptPath: unknown): string;
export declare function setRunningSessions(state: any, sessions: readonly unknown[]): void;
export declare function setQueuedTasks(state: any, tasks: readonly unknown[]): void;
export declare function setMemberCooldown(
  state: any,
  memberId: unknown,
  reason: unknown,
  until: unknown,
  now?: number,
): { reason: string; until?: number; at: number } | null;
export declare function memberCooldownOf(
  state: any,
  memberId: unknown,
  now?: number,
): { reason: string; until?: number } | null;
/** 当前还在额度冷却里的成员编号；到点的条目顺手清掉。 */
export declare function memberCooldownIds(state: any, now?: number): string[];
/** 插件数据目录里存成员冷却的文件名：风重启后照它读回，过恢复时刻的丢掉。 */
export declare const MEMBER_COOLDOWNS_FILE: string;
/** 冷却写盘用的正文：过恢复时刻的条目当场丢掉。 */
export declare function serializeMemberCooldowns(state: any, now?: number): string;
/** 读回冷却：过恢复时刻的、缺原因的条目丢掉；坏文件按没有冷却处理。 */
export declare function parseMemberCooldowns(
  text: unknown,
  now?: number,
): Record<string, { reason: string; until?: number; at: number }>;
export declare function beginPause(
  state: any,
  now?: number,
): { alreadyPaused: boolean; durationMs: number; message: string };
export declare function recordPauseKill(state: any, sessionId: string): void;
export declare function endPause(
  state: any,
  now?: number,
  options?: { stoppedMembers?: readonly string[]; details?: readonly string[] },
): { durationMs: number; message: string; details: string[] };
export declare function setReadOnly(state: any, value: unknown): boolean;
export declare function recordOperation(state: any, payload: unknown): any;
export declare function recordDecisionRejection(state: any, message: unknown): string;
export declare function setMcpServers(state: any, servers: unknown): readonly unknown[];
/** 会话退出时从状态事件取原因和最后几行输出；acp/state 的 state.reason 有就用它。 */
export declare function sessionExitInfo(
  payload: unknown,
  fallbackReason?: string,
): { reason: string; tail: string };
