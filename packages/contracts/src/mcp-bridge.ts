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

/**
 * 命令校验给出「原因码 + 提示」，网关据此回具体文案，调用方也能按 reason 自查。
 * 布尔版 isTaskMcpCommand 保留给现有调用方兼容。
 */
export type TaskMcpCommandRejection =
  | 'bad-shape'
  | 'missing-payload'
  | 'unknown-command'
  | 'bad-op'
  | 'bad-action'
  | 'bad-actor'
  | 'unknown-role'
  | 'role-action-not-allowed';

export type TaskMcpCommandCheck =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: TaskMcpCommandRejection; readonly hint: string };

const TASK_BOARD_ACTIONS = new Map<string, readonly string[]>([
  ['executor', ['current', 'stuck', 'renew', 'watchAlert', 'heartbeat']],
  ['member', ['propose']],
  [
    'scheduler',
    [
      'publish',
      'edit',
      'cancel',
      'accept',
      'reject',
      'reassign',
      'state',
      'startBySelf',
      'pause',
      'resume',
      'propose',
      'approveProposal',
      'prepareWorkspace',
      'watchDecision',
    ],
  ],
  [
    'dispatcher',
    [
      'publish',
      'edit',
      'cancel',
      'accept',
      'reject',
      'reassign',
      'state',
      'startBySelf',
      'pause',
      'resume',
      'propose',
      'approveProposal',
      'heartbeat',
      'submit',
      'stuck',
      'requeue',
      'renew',
      'current',
      'watchAlert',
      'watchDecision',
    ],
  ],
]);

function rejectCommand(reason: TaskMcpCommandRejection, hint: string): TaskMcpCommandCheck {
  return { ok: false, reason, hint };
}

/** 主助手插件（butler）自己认的六个指令：ask 问它、confirm/cancel 处理确认卡、tool 跑那六个工具、state 取状态。 */
const BUTLER_COMMAND_OPS = ['ask', 'confirm', 'cancel', 'tool', 'state', 'summary'];

export function explainTaskMcpCommand(value: unknown): TaskMcpCommandCheck {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return rejectCommand('bad-shape', '命令要是一个 JSON 对象');
  }
  const command = value as Record<string, unknown>;
  if (command['type'] !== 'plugin:event') {
    return rejectCommand('bad-shape', '命令的 type 要写成 plugin:event');
  }
  const payload = command['payload'];
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    return rejectCommand('missing-payload', '命令缺 payload（要是对象）');
  }
  const pluginId = command['pluginId'];
  const event = command['event'];
  const body = payload as Record<string, unknown>;

  if (pluginId === 'task-board' && event === 'task-board/command') {
    if (body['op'] === 'state') return { ok: true };
    if (body['op'] !== 'center') {
      return rejectCommand(
        'bad-op',
        '任务中心命令的 op 要写成 center 或 state，收到的是 ' + JSON.stringify(body['op']),
      );
    }
    if (typeof body['action'] !== 'string') {
      return rejectCommand('bad-action', '任务中心命令缺字符串 action');
    }
    const actor = body['actor'];
    if (typeof actor !== 'object' || actor === null || Array.isArray(actor)) {
      return rejectCommand('bad-actor', '任务中心命令缺 actor（含 role 的对象）');
    }
    const role = (actor as Record<string, unknown>)['role'];
    const action = body['action'];
    const allowed = TASK_BOARD_ACTIONS.get(typeof role === 'string' ? role : '');
    if (allowed === undefined) {
      return rejectCommand(
        'unknown-role',
        '不认识的角色 ' +
          JSON.stringify(role) +
          '；可用角色：' +
          [...TASK_BOARD_ACTIONS.keys()].join('、'),
      );
    }
    if (!allowed.includes(action)) {
      return rejectCommand(
        'role-action-not-allowed',
        String(role) + ' 不能做 ' + String(action) + '，可用：' + allowed.join('/'),
      );
    }
    return { ok: true };
  }

  if (pluginId === 'dispatch' && event === 'dispatch/command') {
    if (body['op'] !== 'dispatch' && body['op'] !== 'prepareWorkspace') {
      return rejectCommand(
        'bad-op',
        '派活命令的 op 要写成 dispatch 或 prepareWorkspace，收到的是 ' + JSON.stringify(body['op']),
      );
    }
    if (body['op'] === 'prepareWorkspace') {
      // 备副本只认调度身份，且要带任务编号；服务端再核「是不是自己领着的那件」。
      const actor = body['actor'];
      if (
        typeof actor !== 'object' ||
        actor === null ||
        Array.isArray(actor) ||
        (actor as Record<string, unknown>)['role'] !== 'scheduler'
      ) {
        return rejectCommand('bad-actor', '备工作副本只认 scheduler 角色');
      }
      const input = body['input'];
      if (
        typeof input !== 'object' ||
        input === null ||
        Array.isArray(input) ||
        typeof (input as Record<string, unknown>)['taskId'] !== 'string' ||
        (input as Record<string, unknown>)['taskId'] === ''
      ) {
        return rejectCommand('bad-action', '备工作副本要带任务编号 taskId');
      }
    }
    return { ok: true };
  }

  if (pluginId === 'groups' && event === 'groups/command') {
    if (body['op'] !== 'message') {
      return rejectCommand(
        'bad-op',
        '群消息命令的 op 要写成 message，收到的是 ' + JSON.stringify(body['op']),
      );
    }
    return { ok: true };
  }

  // 主助手的六个只读/确认类工具（读日志、体检、看成员收发、读设置、改设置、开关插件）都经
  // butler/command 转给主助手插件（butler）；不放行这里，MCP 一侧一律被拒成「不认识的命令」（2026-12-12 实测）。
  if (pluginId === 'butler' && event === 'butler/command') {
    const op = body['op'];
    if (typeof op !== 'string' || !BUTLER_COMMAND_OPS.includes(op)) {
      return rejectCommand(
        'bad-op',
        '主助手命令的 op 要写成 ' +
          BUTLER_COMMAND_OPS.join('/') +
          '，收到的是 ' +
          JSON.stringify(op),
      );
    }
    return { ok: true };
  }

  return rejectCommand(
    'unknown-command',
    '不认识的命令：pluginId=' + JSON.stringify(pluginId) + '，event=' + JSON.stringify(event),
  );
}

export function isTaskMcpCommand(value: unknown): boolean {
  return explainTaskMcpCommand(value).ok;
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

/** 交给 Gemini 网页版的提示词最长几个字；再长的拆开问。 */
export const GEMINI_PROMPT_MAX = 20_000;

/**
 * 交给 Gemini 网页版：外壳在自己的 Gemini 窗口里替用户填提示词、点发送、等写完再取回答。
 * 一问要几分钟到几十分钟（深度研究），所以分两步：ask 立刻给编号，result 按编号取结果。
 */
export type TaskMcpGeminiCommand =
  | {
      readonly type: 'gemini';
      readonly op: 'ask';
      readonly prompt: string;
      readonly deepResearch?: boolean;
    }
  | { readonly type: 'gemini'; readonly op: 'result'; readonly id: string };

export function isTaskMcpGeminiCommand(value: unknown): value is TaskMcpGeminiCommand {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const command = value as Record<string, unknown>;
  if (command['type'] !== 'gemini') return false;
  if (command['op'] === 'ask') {
    const prompt = command['prompt'];
    const deep = command['deepResearch'];
    return (
      typeof prompt === 'string' &&
      prompt.trim() !== '' &&
      prompt.length <= GEMINI_PROMPT_MAX &&
      (deep === undefined || typeof deep === 'boolean')
    );
  }
  if (command['op'] === 'result') {
    return typeof command['id'] === 'string' && command['id'] !== '';
  }
  return false;
}

/**
 * 风没开时主助手经任务中心 MCP 记下的改动，放在数据文件夹「设置」下这份文件里，一行一条；
 * 风下次打开时外壳按顺序补写进任务中心，补成的行删掉。
 */
export const TASK_CENTER_JOURNAL_FILE = '任务中心待写.jsonl';
