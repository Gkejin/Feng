/**
 * 派活起成员会话的契约：起会话那一拍发一条，供会话清理插件把帮手会话记进清理清单。
 * 插件之间只经事件联动，不直接读派活自己的登记表。
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

/** 帮手会话开了：群会话号没有时是空串（比如从任务中心派的活）。 */
export const DISPATCH_SESSION_RECORD_EVENT = 'dispatch/session-record';

export interface DispatchSessionRecordEvent {
  readonly type: typeof DISPATCH_SESSION_RECORD_EVENT;
  readonly pluginId: string;
  /** 干活的成员编号。 */
  readonly memberId: string;
  /** 成员自己的会话编号（ACP 那一条）。 */
  readonly sessionId: string;
  /** 从哪个群会话派出这件活；拿不到写空串。 */
  readonly groupSessionId: string;
  /** 这件活的编号。 */
  readonly taskId: string;
  /** 这条会话的工作目录。 */
  readonly cwd: string;
  /** 开会话的时刻（毫秒时间戳）。 */
  readonly at: number;
}

export function parseDispatchSessionRecordEvent(value: unknown): DispatchSessionRecordEvent | null {
  if (
    !isRecord(value) ||
    value['type'] !== DISPATCH_SESSION_RECORD_EVENT ||
    !isNonEmptyString(value['pluginId']) ||
    !isNonEmptyString(value['memberId']) ||
    !isNonEmptyString(value['sessionId']) ||
    typeof value['groupSessionId'] !== 'string' ||
    typeof value['taskId'] !== 'string' ||
    typeof value['cwd'] !== 'string' ||
    typeof value['at'] !== 'number' ||
    !Number.isFinite(value['at'])
  ) {
    return null;
  }
  return {
    type: DISPATCH_SESSION_RECORD_EVENT,
    pluginId: value['pluginId'],
    memberId: value['memberId'],
    sessionId: value['sessionId'],
    groupSessionId: value['groupSessionId'],
    taskId: value['taskId'],
    cwd: value['cwd'],
    at: value['at'],
  };
}
