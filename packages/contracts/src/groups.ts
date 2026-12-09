/** M8 群与头像契约：手写类型守卫，沿用本包既有写法。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

export const GROUPS_COMMAND_EVENT = 'groups/command';
export const GROUPS_STATE_EVENT = 'groups/state';
export const GROUPS_PREVIEW_EVENT = 'groups/preview';
export const GROUPS_TIMELINE_EVENT = 'groups/timeline';
/** 一个会话被彻底删除（不是进「最近删除」）：别的插件据此清自己那份文件和登记。 */
export const GROUPS_SESSION_DELETED_EVENT = 'groups/session-deleted';
/** 会话在回话却几分钟没有新事件：只提醒、不中止，界面在消息流末尾出窄条。 */
export const GROUPS_RUNNING_STALE_ALERT_EVENT = 'groups/running-stale-alert';
export const AVATAR_UPDATED_EVENT = 'avatar/updated';
export const AVATAR_UPLOAD_CHANNEL = 'avatar:upload';
export const AVATAR_GET_CHANNEL = 'avatar:get';

export interface GroupsStateEvent {
  readonly type: typeof GROUPS_STATE_EVENT;
  readonly pluginId: string;
  readonly state: Record<string, unknown>;
  /** 回应 `pageMessages` 时带上要的那一页（按游标往前翻）；界面靠它补更早的消息，别的命令不带。 */
  readonly page?: Record<string, unknown>;
}

/**
 * 群会话时间线的增量：成员边生成边推，界面按条目 id 覆盖本地那一条，
 * 不必每来一个字就重拉整份群状态。running 是这个会话里还在回话的成员编号。
 */
export interface GroupsTimelineEvent {
  readonly type: typeof GROUPS_TIMELINE_EVENT;
  readonly pluginId: string;
  readonly sessionId: string;
  readonly items: readonly Record<string, unknown>[];
  readonly running: readonly string[];
}

export interface GroupsPreviewEvent {
  readonly type: typeof GROUPS_PREVIEW_EVENT;
  readonly pluginId: string;
  readonly instanceId?: string;
  readonly opens?: number;
  readonly sources?: readonly Record<string, unknown>[];
}

/**
 * 会话被彻底删掉了：sessionId 是被删的那个会话，memberIds 是在这个会话里说过话的成员编号，
 * 别的插件按这两样清自己的文件与登记，插件之间不直接碰对方数据。
 */
export interface GroupsSessionDeletedEvent {
  readonly type: typeof GROUPS_SESSION_DELETED_EVENT;
  readonly pluginId: string;
  readonly sessionId: string;
  readonly memberIds: readonly string[];
}

export interface AvatarUpdatedEvent {
  readonly type: typeof AVATAR_UPDATED_EVENT;
  readonly pluginId: string;
  readonly avatar?: Record<string, unknown>;
  readonly view?: Record<string, unknown>;
  readonly error?: string;
}

export interface AvatarUploadRequest {
  readonly kind: string;
  readonly id: string;
  readonly name: string;
  readonly mimeType: string;
  /** base64，避免 IPC 传原始字节。 */
  readonly bytes: string;
}

export interface AvatarView {
  readonly kind: string;
  readonly id: string;
  readonly source: 'uploaded' | 'default';
  readonly icon?: string;
  readonly avatar?: Record<string, unknown>;
}

export function parseGroupsPreviewEvent(value: unknown): GroupsPreviewEvent | null {
  if (
    !isRecord(value) ||
    value['type'] !== GROUPS_PREVIEW_EVENT ||
    !isNonEmptyString(value['pluginId'])
  ) {
    return null;
  }
  const sources = value['sources'];
  if (
    (value['instanceId'] !== undefined && typeof value['instanceId'] !== 'string') ||
    (value['opens'] !== undefined && typeof value['opens'] !== 'number') ||
    (sources !== undefined && !Array.isArray(sources))
  ) {
    return null;
  }
  return {
    type: GROUPS_PREVIEW_EVENT,
    pluginId: value['pluginId'],
    ...(typeof value['instanceId'] === 'string' ? { instanceId: value['instanceId'] } : {}),
    ...(typeof value['opens'] === 'number' ? { opens: value['opens'] } : {}),
    ...(Array.isArray(sources) ? { sources } : {}),
  };
}

export function parseGroupsSessionDeletedEvent(value: unknown): GroupsSessionDeletedEvent | null {
  if (
    !isRecord(value) ||
    value['type'] !== GROUPS_SESSION_DELETED_EVENT ||
    !isNonEmptyString(value['pluginId']) ||
    !isNonEmptyString(value['sessionId'])
  ) {
    return null;
  }
  const memberIds = value['memberIds'];
  if (!Array.isArray(memberIds) || !memberIds.every((id: unknown) => typeof id === 'string')) {
    return null;
  }
  return {
    type: GROUPS_SESSION_DELETED_EVENT,
    pluginId: value['pluginId'],
    sessionId: value['sessionId'],
    memberIds,
  };
}

export function parseGroupsTimelineEvent(value: unknown): GroupsTimelineEvent | null {
  if (
    !isRecord(value) ||
    value['type'] !== GROUPS_TIMELINE_EVENT ||
    !isNonEmptyString(value['pluginId']) ||
    !isNonEmptyString(value['sessionId'])
  ) {
    return null;
  }
  const items = value['items'];
  const running = value['running'];
  if (
    !Array.isArray(items) ||
    !items.every((item: unknown) => isRecord(item) && isNonEmptyString(item['id'])) ||
    !Array.isArray(running) ||
    !running.every((id: unknown) => typeof id === 'string')
  ) {
    return null;
  }
  return {
    type: GROUPS_TIMELINE_EVENT,
    pluginId: value['pluginId'],
    sessionId: value['sessionId'],
    items: items as readonly Record<string, unknown>[],
    running,
  };
}

export function parseAvatarUpdatedEvent(value: unknown): AvatarUpdatedEvent | null {
  if (
    !isRecord(value) ||
    value['type'] !== AVATAR_UPDATED_EVENT ||
    !isNonEmptyString(value['pluginId'])
  ) {
    return null;
  }
  const pluginId = value['pluginId'];
  const avatar = value['avatar'];
  const view = value['view'];
  const error = value['error'];
  if (
    (avatar !== undefined && !isRecord(avatar)) ||
    (view !== undefined && !isRecord(view)) ||
    (error !== undefined && typeof error !== 'string')
  ) {
    return null;
  }
  return {
    type: AVATAR_UPDATED_EVENT,
    pluginId,
    ...(isRecord(avatar) ? { avatar } : {}),
    ...(isRecord(view) ? { view } : {}),
    ...(typeof error === 'string' ? { error } : {}),
  };
}
