export const TASK_MCP_PROTOCOL = 'feng-task-mcp/1';

/** 管道名按 Windows 用户和主机隔离；名字不是凭据，不能单靠它授权。 */
export function taskMcpPipeName(identity: string): string {
  let hash = 2166136261;
  for (const char of identity) {
    hash ^= char.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 16777619);
  }
  return `\\\\.\\pipe\\feng-task-mcp-${(hash >>> 0).toString(16)}`;
}

export function isTaskMcpCommand(value: unknown): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const command = value as Record<string, unknown>;
  const pluginId = command['pluginId'];
  const event = command['event'];
  const payload = command['payload'] as Record<string, unknown>;
  if (
    command['type'] !== 'plugin:event' ||
    typeof payload !== 'object' ||
    payload === null ||
    Array.isArray(payload)
  ) {
    return false;
  }
  if (pluginId === 'task-board' && event === 'task-board/command') {
    if (payload['op'] === 'state') return true;
    if (payload['op'] !== 'center' || typeof payload['action'] !== 'string') return false;
    const actor = payload['actor'];
    if (typeof actor !== 'object' || actor === null || Array.isArray(actor)) return false;
    const role = (actor as Record<string, unknown>)['role'];
    const action = payload['action'];
    if (role === 'executor') return ['current', 'stuck', 'renew'].includes(action);
    if (role === 'scheduler' || role === 'dispatcher') {
      return ['publish', 'edit', 'cancel', 'accept', 'reject', 'reassign', 'state'].includes(
        action,
      );
    }
    return false;
  }
  if (pluginId === 'dispatch' && event === 'dispatch/command') {
    return payload['op'] === 'dispatch';
  }
  return pluginId === 'groups' && event === 'groups/command' && payload['op'] === 'message';
}

/** 搜索笔记一次最多给几段。 */
export const KNOWLEDGE_SEARCH_MAX = 10;

/**
 * 搜索笔记、读原文：外壳自己答，不转给插件；只读设置里选的知识目录。
 * 知识目录、按意思找的索引都在外壳里，所以这两样只走本机管道。
 */
export type TaskMcpKnowledgeCommand =
  | {
      readonly type: 'knowledge';
      readonly op: 'search';
      readonly question: string;
      readonly limit?: number;
    }
  | {
      readonly type: 'knowledge';
      readonly op: 'read';
      readonly file: string;
      readonly startLine?: number;
      readonly endLine?: number;
    };

function positiveLine(value: unknown): boolean {
  return value === undefined || (Number.isInteger(value) && (value as number) >= 1);
}

export function isTaskMcpKnowledgeCommand(value: unknown): value is TaskMcpKnowledgeCommand {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const command = value as Record<string, unknown>;
  if (command['type'] !== 'knowledge') return false;
  if (command['op'] === 'search') {
    const limit = command['limit'];
    return (
      typeof command['question'] === 'string' &&
      command['question'].trim() !== '' &&
      (limit === undefined ||
        (Number.isInteger(limit) &&
          (limit as number) >= 1 &&
          (limit as number) <= KNOWLEDGE_SEARCH_MAX))
    );
  }
  if (command['op'] === 'read') {
    return (
      typeof command['file'] === 'string' &&
      command['file'].trim() !== '' &&
      positiveLine(command['startLine']) &&
      positiveLine(command['endLine'])
    );
  }
  return false;
}
