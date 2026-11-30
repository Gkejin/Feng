/** M5 ACP 驱动事件与命令契约：手写类型守卫，沿用本包的既有写法。 */

export const ACP_COMMAND_EVENT = 'acp/command';
export const MEMBER_UPDATE_EVENT = 'member/update';
export const MEMBER_ATTENTION_EVENT = 'member/attention';
export const USAGE_UPDATED_EVENT = 'usage/updated';
export const CONTEXT_COMPACTED_EVENT = 'context/compacted';
export const CHECKPOINT_CREATED_EVENT = 'checkpoint/created';
export const CHECKPOINT_RESTORED_EVENT = 'checkpoint/restored';
export const ACP_STATE_EVENT = 'acp/state';
export const ACP_TRAFFIC_EVENT = 'acp/traffic';

export type MemberUpdateKind =
  'message' | 'thought' | 'tool_call' | 'plan' | 'config' | 'usage' | 'compaction';

export type MemberAttentionReason = 'completed' | 'waiting_approval' | 'waiting_answer' | 'aborted';

export type AcpSessionStatus = 'running' | 'closed';

export type CheckpointMode = 'code' | 'conversation' | 'both';

/**
 * conversationId 是应用里的群会话编号：群聊里一句话发给某个成员时，驱动按「会话 + 成员」开一条
 * ACP 会话，回来的事件都带上它，群服务据此把回复落回发话的那个会话。不经群聊发起的事件不带。
 */
export interface MemberUpdateEvent {
  readonly type: typeof MEMBER_UPDATE_EVENT;
  readonly pluginId: string;
  readonly memberId: string;
  readonly sessionId: string;
  readonly conversationId?: string;
  readonly round: number;
  readonly kind: MemberUpdateKind;
  readonly text: string;
}

export interface MemberAttentionEvent {
  readonly type: typeof MEMBER_ATTENTION_EVENT;
  readonly pluginId: string;
  readonly memberId: string;
  readonly sessionId: string;
  readonly conversationId?: string;
  readonly round: number;
  readonly reason: MemberAttentionReason;
  readonly title: string;
  readonly body: string;
  readonly taskComplete: boolean;
}

export interface UsageUpdatedEvent {
  readonly type: typeof USAGE_UPDATED_EVENT;
  readonly pluginId: string;
  readonly memberId: string;
  readonly sessionId: string;
  readonly conversationId?: string;
  readonly round: number;
  readonly size: number;
  readonly used: number;
  readonly cost: number | null;
}

export interface ContextCompactedEvent {
  readonly type: typeof CONTEXT_COMPACTED_EVENT;
  readonly pluginId: string;
  readonly memberId: string;
  readonly sessionId: string;
  readonly conversationId?: string;
  readonly round: number;
  readonly compactionId: string;
  readonly status: string;
  readonly summary: string;
}

export interface AcpMcpServerView {
  readonly name: string;
  readonly command: string;
  readonly args: readonly string[];
  readonly envKeys: readonly string[];
}

export interface AcpStateView {
  readonly sessionId: string;
  readonly round: number;
  readonly code: string;
  readonly conversation: readonly { readonly role: string; readonly text: string }[];
  /** 只暴露工具服务的名字与启动形状；环境变量的值不进事件、不进日志。 */
  readonly mcpServers?: readonly AcpMcpServerView[];
}

export interface CheckpointCreatedEvent {
  readonly type: typeof CHECKPOINT_CREATED_EVENT;
  readonly pluginId: string;
  readonly memberId: string;
  readonly sessionId: string;
  readonly id: string;
  readonly round: number;
  readonly state: AcpStateView;
}

export interface CheckpointRestoredEvent {
  readonly type: typeof CHECKPOINT_RESTORED_EVENT;
  readonly pluginId: string;
  readonly memberId: string;
  readonly sessionId: string;
  readonly id: string;
  readonly round: number;
  readonly mode: CheckpointMode;
  readonly state: AcpStateView;
}

export interface AcpStateEvent {
  readonly type: typeof ACP_STATE_EVENT;
  readonly pluginId: string;
  readonly memberId: string;
  readonly sessionId: string;
  readonly conversationId?: string;
  readonly status?: AcpSessionStatus;
  readonly state: AcpStateView;
}

export type AcpTrafficDirection = '发出' | '收到';

export type AcpTrafficKind = '请求' | '通知' | '响应' | '错误响应' | '无效';

export interface AcpTrafficFrame {
  readonly seq: number;
  readonly sessionId: string;
  readonly memberId: string;
  readonly direction: AcpTrafficDirection;
  readonly time: string;
  readonly kind: AcpTrafficKind;
  readonly id: string | number | null;
  readonly method: string | null;
  readonly bytes: number;
  readonly raw: string;
  readonly pairedWith: number | null;
  readonly errorCode?: number;
  readonly reason?: string;
}

export interface AcpTrafficEvent {
  readonly type: typeof ACP_TRAFFIC_EVENT;
  readonly pluginId: string;
  readonly memberId: string;
  readonly sessionId: string;
  readonly frame: AcpTrafficFrame;
}

export type AcpEvent =
  | MemberUpdateEvent
  | MemberAttentionEvent
  | UsageUpdatedEvent
  | ContextCompactedEvent
  | CheckpointCreatedEvent
  | CheckpointRestoredEvent
  | AcpStateEvent
  | AcpTrafficEvent;

export const ACP_EVENT_NAMES: readonly string[] = [
  MEMBER_UPDATE_EVENT,
  MEMBER_ATTENTION_EVENT,
  USAGE_UPDATED_EVENT,
  CONTEXT_COMPACTED_EVENT,
  CHECKPOINT_CREATED_EVENT,
  CHECKPOINT_RESTORED_EVENT,
  ACP_STATE_EVENT,
  ACP_TRAFFIC_EVENT,
];

export interface AcpPluginCommand {
  readonly type: 'acp:command';
  readonly pluginId: string;
  readonly requestId: string;
  readonly payload: Record<string, unknown>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

function isStringArray(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((item: unknown) => typeof item === 'string');
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function isMcpServerView(value: unknown): value is AcpMcpServerView {
  return (
    isRecord(value) &&
    isNonEmptyString(value['name']) &&
    isNonEmptyString(value['command']) &&
    isStringArray(value['args']) &&
    isStringArray(value['envKeys'])
  );
}

function isState(value: unknown): value is AcpStateView {
  if (!isRecord(value)) {
    return false;
  }
  return (
    isNonEmptyString(value['sessionId']) &&
    isNonNegativeInteger(value['round']) &&
    isNonEmptyString(value['code']) &&
    Array.isArray(value['conversation']) &&
    value['conversation'].every(
      (item: unknown) =>
        isRecord(item) && isNonEmptyString(item['role']) && typeof item['text'] === 'string',
    ) &&
    (value['mcpServers'] === undefined ||
      (Array.isArray(value['mcpServers']) && value['mcpServers'].every(isMcpServerView)))
  );
}

function baseFields(value: Record<string, unknown>): boolean {
  return (
    isNonEmptyString(value['pluginId']) &&
    isNonEmptyString(value['memberId']) &&
    isNonEmptyString(value['sessionId'])
  );
}

export function parseAcpEvent(value: unknown): AcpEvent | null {
  if (!isRecord(value) || !baseFields(value)) {
    return null;
  }
  const pluginId = value['pluginId'] as string;
  const memberId = value['memberId'] as string;
  const sessionId = value['sessionId'] as string;
  const type = value['type'];
  const common = { pluginId, memberId, sessionId };
  const conversation = isNonEmptyString(value['conversationId'])
    ? { conversationId: value['conversationId'] }
    : {};

  if (type === MEMBER_UPDATE_EVENT) {
    const kind = value['kind'];
    const roles: readonly MemberUpdateKind[] = [
      'message',
      'thought',
      'tool_call',
      'plan',
      'config',
      'usage',
      'compaction',
    ];
    if (
      !roles.includes(kind as MemberUpdateKind) ||
      !isNonNegativeInteger(value['round']) ||
      typeof value['text'] !== 'string'
    ) {
      return null;
    }
    return {
      type: MEMBER_UPDATE_EVENT,
      ...common,
      ...conversation,
      round: value['round'],
      kind: kind as MemberUpdateKind,
      text: value['text'],
    };
  }
  if (type === MEMBER_ATTENTION_EVENT) {
    const reasons: readonly MemberAttentionReason[] = [
      'completed',
      'waiting_approval',
      'waiting_answer',
      'aborted',
    ];
    if (
      !reasons.includes(value['reason'] as MemberAttentionReason) ||
      !isNonNegativeInteger(value['round']) ||
      !isNonEmptyString(value['title']) ||
      typeof value['body'] !== 'string' ||
      typeof value['taskComplete'] !== 'boolean'
    ) {
      return null;
    }
    return {
      type: MEMBER_ATTENTION_EVENT,
      ...common,
      ...conversation,
      round: value['round'],
      reason: value['reason'] as MemberAttentionReason,
      title: value['title'],
      body: value['body'],
      taskComplete: value['taskComplete'],
    };
  }
  if (type === USAGE_UPDATED_EVENT) {
    const cost = value['cost'];
    if (
      !isNonNegativeInteger(value['round']) ||
      !isNonNegativeInteger(value['size']) ||
      !isNonNegativeInteger(value['used']) ||
      !(cost === null || (typeof cost === 'number' && Number.isFinite(cost)))
    ) {
      return null;
    }
    return {
      type: USAGE_UPDATED_EVENT,
      ...common,
      ...conversation,
      round: value['round'],
      size: value['size'],
      used: value['used'],
      cost,
    };
  }
  if (type === CONTEXT_COMPACTED_EVENT) {
    if (
      !isNonNegativeInteger(value['round']) ||
      !isNonEmptyString(value['compactionId']) ||
      !isNonEmptyString(value['status']) ||
      typeof value['summary'] !== 'string'
    ) {
      return null;
    }
    return {
      type: CONTEXT_COMPACTED_EVENT,
      ...common,
      ...conversation,
      round: value['round'],
      compactionId: value['compactionId'],
      status: value['status'],
      summary: value['summary'],
    };
  }
  const modes: readonly CheckpointMode[] = ['code', 'conversation', 'both'];
  if (type === CHECKPOINT_CREATED_EVENT || type === CHECKPOINT_RESTORED_EVENT) {
    if (
      !isNonEmptyString(value['id']) ||
      !isNonNegativeInteger(value['round']) ||
      !isState(value['state'])
    ) {
      return null;
    }
    const shared = {
      ...common,
      id: value['id'],
      round: value['round'],
      state: value['state'],
    };
    if (type === CHECKPOINT_CREATED_EVENT) {
      return { type: CHECKPOINT_CREATED_EVENT, ...shared };
    }
    if (!modes.includes(value['mode'] as CheckpointMode)) {
      return null;
    }
    return { type: CHECKPOINT_RESTORED_EVENT, ...shared, mode: value['mode'] as CheckpointMode };
  }
  if (type === ACP_STATE_EVENT) {
    if (!isState(value['state'])) {
      return null;
    }
    const status = value['status'];
    return {
      type: ACP_STATE_EVENT,
      ...common,
      ...conversation,
      ...(status === 'running' || status === 'closed' ? { status } : {}),
      state: value['state'],
    };
  }
  if (type === ACP_TRAFFIC_EVENT) {
    const frame = value['frame'];
    if (!isRecord(frame)) {
      return null;
    }
    const directions: readonly string[] = ['发出', '收到'];
    const kinds: readonly string[] = ['请求', '通知', '响应', '错误响应', '无效'];
    const seq = frame['seq'];
    const sessionId = frame['sessionId'];
    const memberId = frame['memberId'];
    const direction = frame['direction'];
    const kind = frame['kind'];
    const frameId = frame['id'];
    const frameMethod = frame['method'];
    const bytes = frame['bytes'];
    const time = frame['time'];
    const raw = frame['raw'];
    const pairedWith = frame['pairedWith'];
    const errorCode = frame['errorCode'];
    const reason = frame['reason'];
    if (
      !isNonNegativeInteger(seq) ||
      !isNonEmptyString(sessionId) ||
      !isNonEmptyString(memberId) ||
      !directions.includes(String(direction)) ||
      !kinds.includes(String(kind)) ||
      !(frameId === null || typeof frameId === 'string' || typeof frameId === 'number') ||
      !(frameMethod === null || typeof frameMethod === 'string') ||
      !isNonNegativeInteger(bytes) ||
      typeof time !== 'string' ||
      typeof raw !== 'string' ||
      !(pairedWith === null || isNonNegativeInteger(pairedWith)) ||
      !(errorCode === undefined || (typeof errorCode === 'number' && Number.isFinite(errorCode))) ||
      !(reason === undefined || typeof reason === 'string')
    ) {
      return null;
    }
    return {
      type: ACP_TRAFFIC_EVENT,
      ...common,
      frame: {
        seq,
        sessionId,
        memberId,
        direction: direction as AcpTrafficFrame['direction'],
        kind: kind as AcpTrafficFrame['kind'],
        id: frameId,
        method: frameMethod,
        bytes,
        time,
        raw,
        pairedWith: pairedWith ?? null,
        ...(errorCode === undefined ? {} : { errorCode }),
        ...(reason === undefined ? {} : { reason }),
      },
    };
  }
  return null;
}

export function parseAcpCommand(value: unknown): AcpPluginCommand | null {
  if (
    !isRecord(value) ||
    value['type'] !== 'acp:command' ||
    !isNonEmptyString(value['pluginId']) ||
    !isNonEmptyString(value['requestId']) ||
    !isRecord(value['payload'])
  ) {
    return null;
  }
  return {
    type: 'acp:command',
    pluginId: value['pluginId'],
    requestId: value['requestId'],
    payload: value['payload'],
  };
}
