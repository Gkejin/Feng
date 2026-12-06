/**
 * 官方 claude 程序的无界面模式（-p，输入输出都是一行一个 JSON）和 ACP 之间的翻译：纯函数，不起进程、不读文件。
 *
 * 输出消息的字段照官方开发包的类型定义核对（@anthropic-ai/claude-agent-sdk 0.3.326 的 sdk.d.ts：
 * SDKAssistantMessage、SDKUserMessage、SDKResultMessage、SDKSystemMessage、ModelUsage、PermissionResult），
 * 启动参数照官方命令行说明：https://code.claude.com/docs/en/cli-reference
 */
import { isAbsolute, relative, resolve } from 'node:path';

/** 风自己提供给 claude 的审批工具：claude 要动手前经它问风，风再问用户。 */
export const PERMISSION_SERVER = 'feng_permission';
export const PERMISSION_TOOL = 'approve';
export const PERMISSION_TOOL_NAME = `mcp__${PERMISSION_SERVER}__${PERMISSION_TOOL}`;

/**
 * 三种模式，不给跳过确认：
 * - ask：每次改动、跑命令都问（claude 的 default）；
 * - acceptEdits：工作目录里的改文件自动放行，跑命令还问（由风的审批工具放行，切过去立刻生效）；
 * - plan：只出方案不动手（claude 的 plan，换模式要重开 claude，下一轮生效）。
 */
export const MODES = Object.freeze([
  { id: 'ask', name: '每次改动都问' },
  { id: 'acceptEdits', name: '自动改文件，跑命令还问' },
  { id: 'plan', name: '只出方案，不动手' },
]);
export const DEFAULT_MODE = 'ask';

export const MODEL_CHOICES = Object.freeze([
  { value: 'default', name: '照 Claude 自己的默认' },
  { value: 'opus', name: 'Opus' },
  { value: 'sonnet', name: 'Sonnet' },
  { value: 'haiku', name: 'Haiku' },
]);
export const EFFORT_CHOICES = Object.freeze([
  { value: 'default', name: '照 Claude 自己的默认' },
  { value: 'low', name: 'low' },
  { value: 'medium', name: 'medium' },
  { value: 'high', name: 'high' },
  { value: 'xhigh', name: 'xhigh' },
  { value: 'max', name: 'max' },
]);

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value) {
  return typeof value === 'string' ? value : '';
}

/** 一行写不下的命令、问题只留第一行，太长截掉，免得执行条和审批卡被撑开。 */
function short(value, max = 120) {
  const line = text(value).trim().split(/\r?\n/u, 1)[0] ?? '';
  return line.length > max ? `${line.slice(0, max)}…` : line;
}

/** 启动官方 claude 的参数：只读项目和本机的设置，不读用户级全局设置，也不读用户自己配的 MCP。 */
export function buildCliArgs(options = {}) {
  const args = [
    '--print',
    '--input-format',
    'stream-json',
    '--output-format',
    'stream-json',
    '--verbose',
    // 用户级设置里可能写着跳过确认，只读项目和本机的设置。
    '--setting-sources',
    'project,local',
    '--permission-mode',
    options.mode === 'plan' ? 'plan' : 'default',
    '--permission-prompt-tool',
    PERMISSION_TOOL_NAME,
    // 会话中途也切不到跳过确认（claude 的设置项 permissions.disableBypassPermissionsMode）。
    '--settings',
    JSON.stringify({ permissions: { disableBypassPermissionsMode: 'disable' } }),
  ];
  if (typeof options.mcpConfig === 'string' && options.mcpConfig !== '') {
    args.push('--mcp-config', options.mcpConfig, '--strict-mcp-config');
  }
  if (typeof options.sessionId === 'string' && options.sessionId !== '') {
    args.push(options.resume === true ? '--resume' : '--session-id', options.sessionId);
  }
  if (typeof options.model === 'string' && options.model !== '' && options.model !== 'default') {
    args.push('--model', options.model);
  }
  if (typeof options.effort === 'string' && options.effort !== '' && options.effort !== 'default') {
    args.push('--effort', options.effort);
  }
  if (Array.isArray(options.disallowedTools) && options.disallowedTools.length > 0) {
    args.push('--disallowedTools', options.disallowedTools.join(','));
  }
  return args;
}

/** ACP 的 env 可能是对象，也可能是 [{ name, value }]；统一成对象。 */
function envObject(env) {
  if (Array.isArray(env)) {
    return Object.fromEntries(
      env
        .filter((item) => isRecord(item) && typeof item['name'] === 'string')
        .map((item) => [item['name'], text(item['value'])]),
    );
  }
  return isRecord(env)
    ? Object.fromEntries(Object.entries(env).map(([key, value]) => [key, String(value ?? '')]))
    : {};
}

/** 等用户批的那一步可能隔很久才回来：审批工具一次调用的时限放到一天（官方 MCP 配置的 timeout，单位毫秒）。 */
export const PERMISSION_TIMEOUT_MS = 24 * 60 * 60 * 1000;

/** ACP 会话给的 MCP 服务器，加上风的审批工具，拼成 claude --mcp-config 认的那份。 */
export function buildMcpConfig(servers, permissionUrl) {
  const mcpServers = {
    [PERMISSION_SERVER]: { type: 'http', url: permissionUrl, timeout: PERMISSION_TIMEOUT_MS },
  };
  for (const server of Array.isArray(servers) ? servers : []) {
    if (!isRecord(server) || text(server['name']) === '') continue;
    const name = text(server['name']);
    if (name === PERMISSION_SERVER) continue;
    if (text(server['type']) === 'http' || text(server['type']) === 'sse') {
      mcpServers[name] = {
        type: text(server['type']),
        url: text(server['url']),
        headers: envObject(server['headers']),
      };
      continue;
    }
    if (text(server['command']) === '') continue;
    mcpServers[name] = {
      command: text(server['command']),
      args: Array.isArray(server['args']) ? server['args'].map(String) : [],
      env: envObject(server['env']),
    };
  }
  return JSON.stringify({ mcpServers });
}

/** ACP 发来的一轮话（一串内容块）→ claude 输入里的一条用户消息。 */
export function userMessageLine(prompt, sessionId) {
  const blocks = (Array.isArray(prompt) ? prompt : []).flatMap((block) => {
    const record = isRecord(block) ? block : {};
    if (record['type'] === 'text') return [{ type: 'text', text: text(record['text']) }];
    if (record['type'] === 'resource_link') {
      return [{ type: 'text', text: `参考：${text(record['uri'])}` }];
    }
    if (record['type'] === 'resource' && isRecord(record['resource'])) {
      const resource = record['resource'];
      return [{ type: 'text', text: `${text(resource['uri'])}\n${text(resource['text'])}` }];
    }
    return [];
  });
  return `${JSON.stringify({
    type: 'user',
    message: { role: 'user', content: blocks.length > 0 ? blocks : [{ type: 'text', text: '' }] },
    parent_tool_use_id: null,
    session_id: sessionId,
  })}\n`;
}

/** claude 的工具名 → ACP 的工具类型；驱动按类型挑动词、判只读。 */
export function toolKind(name) {
  const tool = text(name);
  if (['Read', 'NotebookRead'].includes(tool)) return 'read';
  if (['Edit', 'MultiEdit', 'Write', 'NotebookEdit'].includes(tool)) return 'edit';
  if (['Glob', 'Grep', 'LS', 'ToolSearch'].includes(tool)) return 'search';
  if (['Bash', 'BashOutput', 'KillBash', 'KillShell', 'PowerShell'].includes(tool))
    return 'execute';
  if (['WebFetch', 'WebSearch'].includes(tool)) return 'fetch';
  if (['Task', 'Agent', 'TodoWrite'].includes(tool)) return 'think';
  if (tool === 'ExitPlanMode') return 'switch_mode';
  return 'other';
}

function pathOf(input) {
  return text(input['file_path']) || text(input['notebook_path']) || text(input['path']);
}

/** 执行条和审批卡上的那一步：动词和驱动的一样开头，审批卡不会写成「要执行命令：执行命令…」。 */
export function toolTitle(name, rawInput) {
  const tool = text(name);
  const input = isRecord(rawInput) ? rawInput : {};
  switch (toolKind(tool)) {
    case 'read':
      return `读取文件 ${pathOf(input)}`.trim();
    case 'edit':
      return `修改文件 ${pathOf(input)}`.trim();
    case 'search':
      return `搜索 ${short(input['pattern'] ?? input['query'] ?? input['path'])}`.trim();
    case 'execute':
      return `执行命令 ${short(input['command'] ?? input['bash_id'] ?? input['shell_id'])}`.trim();
    case 'fetch':
      return `联网读取 ${short(input['url'] ?? input['query'])}`.trim();
    case 'think':
      if (tool === 'TodoWrite') return '思考 更新待办';
      return `思考 开子会话：${short(input['description'] ?? input['prompt'])}`;
    case 'switch_mode':
      return '切换工作模式 交出方案，开始动手';
    default: {
      const parts = tool.split('__');
      return parts.length >= 3 && parts[0] === 'mcp'
        ? `使用工具 ${parts[1]} 的 ${parts.slice(2).join('__')}`
        : `使用工具 ${tool}`;
    }
  }
}

/** 这一步碰哪些文件：审批卡的「路径」一栏和自动改文件的范围判断都用它。 */
export function toolLocations(rawInput) {
  const input = isRecord(rawInput) ? rawInput : {};
  const path = pathOf(input);
  return path === '' ? [] : [{ path }];
}

/** 自动改文件模式放不放行：只放工作目录里的改文件，别的一律问。 */
export function autoAllowEdit(mode, name, rawInput, cwd) {
  if (mode !== 'acceptEdits' || toolKind(name) !== 'edit') return false;
  const input = isRecord(rawInput) ? rawInput : {};
  const path = pathOf(input);
  if (path === '' || typeof cwd !== 'string' || cwd === '') return false;
  const target = resolve(cwd, path);
  const inside = relative(resolve(cwd), target);
  return inside !== '' && !inside.startsWith('..') && !isAbsolute(inside);
}

/** claude 自己报的错误种类 → 给人的话。 */
const ERROR_TEXT = Object.freeze({
  authentication_failed: 'Claude 没登录或登录过期了：打开官方 claude 程序重新登录你自己的账号',
  oauth_org_not_allowed: '这个 Claude 账号所在的组织不允许这样用',
  account_on_hold: 'Claude 账号被暂停了，去 Claude 官网看看',
  verification_required: 'Claude 要你先在官方 claude 程序里完成验证',
  billing_error: 'Claude 账号的付费有问题，去 Claude 官网看看',
  rate_limit: 'Claude 的用量到上限了，等额度恢复再派',
  overloaded: 'Claude 那边太忙，稍后再试',
  invalid_request: 'Claude 不接受这次请求',
  model_not_found: '选的模型 Claude 没有，换一个模型',
  server_error: 'Claude 服务出错了，稍后再试',
  max_output_tokens: '回复长度到了上限',
  cloud_credential_error: 'Claude 的云端凭据有问题',
  unknown: 'Claude 出错了',
});

export function errorText(kind) {
  return ERROR_TEXT[text(kind)] ?? ERROR_TEXT.unknown;
}

function blockText(content) {
  if (typeof content === 'string') return content;
  return (Array.isArray(content) ? content : [])
    .map((block) => (isRecord(block) && block['type'] === 'text' ? text(block['text']) : ''))
    .filter((part) => part !== '')
    .join('\n');
}

const RESULT_PREVIEW = 4000;

/** 一轮里要跨消息记的东西：最后一次的上下文用量、claude 报的错。 */
export function createTurnState() {
  return { used: null, error: '', initSessionId: '' };
}

/** 额度重置时刻：claude 给的是秒，换成毫秒；缺了、写坏了给 null。 */
function quotaResetAt(value) {
  const seconds =
    typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : Number.NaN;
  return Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds * 1000) : null;
}

/** rateLimitType 的五小时、一周两档各对应哪个额度窗口；认不出给 null。 */
function quotaWindowOf(kind) {
  return kind === 'five_hour' ? 'five_hour' : kind === 'seven_day' ? 'weekly' : null;
}

function quotaEventOf(window, resetAt) {
  const mapped = quotaWindowOf(window);
  if (mapped === null || resetAt === null) return null;
  return { type: 'quota', window: mapped, resetAt, source: 'auto_error' };
}

/** rate_limit_info 对象里直接带的两个字段。 */
function quotaFromInfo(info) {
  if (!isRecord(info)) return null;
  return quotaEventOf(text(info['rateLimitType']), quotaResetAt(info['resetsAt']));
}

/** 报错原文里带的 rate_limit_info；两个字段都在才认。 */
function quotaFromText(raw) {
  if (!raw.includes('rate_limit_info')) return null;
  const reset = /["']?resetsAt["']?\s*:\s*(\d+(?:\.\d+)?)/iu.exec(raw);
  const kind = /["']?rateLimitType["']?\s*:\s*["']?([a-z_]+)/iu.exec(raw);
  return quotaEventOf(text(kind?.[1]), quotaResetAt(reset?.[1]));
}

/** 事件本身或错误结果（含字符串、嵌套对象）里的 rate_limit_info；找到了就转成一条额度事件。 */
function quotaEventFrom(value, depth = 0) {
  if (depth > 4 || value === null || value === undefined) return null;
  if (typeof value === 'string') return quotaFromText(value);
  if (!isRecord(value)) return null;
  const direct = quotaFromInfo(value['rate_limit_info']);
  if (direct !== null) return direct;
  for (const item of Object.values(value)) {
    const found = quotaEventFrom(item, depth + 1);
    if (found !== null) return found;
  }
  return null;
}

/**
 * claude 输出的一行 → 要发给驱动的 ACP 更新；result 那行另给 done（这一轮怎么结束）和 usage。
 * 子会话（parent_tool_use_id 不为空）的内部消息不摊开：执行条上那一步就是开子会话的工具调用。
 */
export function translateEvent(event, turn) {
  const record = isRecord(event) ? event : {};
  const updates = [];
  const type = text(record['type']);
  const quota = quotaEventFrom(record);
  if (quota !== null) updates.push(quota);
  if (type === 'system' && record['subtype'] === 'init') {
    turn.initSessionId = text(record['session_id']);
    return { updates };
  }
  if (type === 'system' && record['subtype'] === 'compact_boundary') {
    updates.push({
      sessionUpdate: 'compaction_update',
      compactionId: text(record['uuid']) || `compact-${Date.now()}`,
      status: 'completed',
    });
    return { updates };
  }
  if (record['parent_tool_use_id'] !== null && record['parent_tool_use_id'] !== undefined) {
    return { updates };
  }
  if (type === 'assistant') {
    const message = isRecord(record['message']) ? record['message'] : {};
    if (typeof record['error'] === 'string') turn.error = errorText(record['error']);
    const usage = isRecord(message['usage']) ? message['usage'] : null;
    if (usage !== null) {
      turn.used =
        Number(usage['input_tokens'] ?? 0) +
        Number(usage['cache_creation_input_tokens'] ?? 0) +
        Number(usage['cache_read_input_tokens'] ?? 0) +
        Number(usage['output_tokens'] ?? 0);
    }
    for (const block of Array.isArray(message['content']) ? message['content'] : []) {
      if (!isRecord(block)) continue;
      if (block['type'] === 'text' && text(block['text']) !== '') {
        updates.push({
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: text(block['text']) },
        });
      } else if (block['type'] === 'thinking' && text(block['thinking']) !== '') {
        updates.push({
          sessionUpdate: 'agent_thought_chunk',
          content: { type: 'text', text: text(block['thinking']) },
        });
      } else if (block['type'] === 'tool_use') {
        const input = isRecord(block['input']) ? block['input'] : {};
        updates.push({
          sessionUpdate: 'tool_call',
          toolCallId: text(block['id']),
          title: toolTitle(block['name'], input),
          kind: toolKind(block['name']),
          status: 'pending',
          rawInput: input,
          locations: toolLocations(input),
        });
      }
    }
    return { updates };
  }
  if (type === 'user') {
    const message = isRecord(record['message']) ? record['message'] : {};
    for (const block of Array.isArray(message['content']) ? message['content'] : []) {
      if (!isRecord(block) || block['type'] !== 'tool_result') continue;
      const output = blockText(block['content']);
      updates.push({
        sessionUpdate: 'tool_call_update',
        toolCallId: text(block['tool_use_id']),
        status: block['is_error'] === true ? 'failed' : 'completed',
        ...(output === ''
          ? {}
          : {
              content: [
                {
                  type: 'content',
                  content: {
                    type: 'text',
                    text:
                      output.length > RESULT_PREVIEW
                        ? `${output.slice(0, RESULT_PREVIEW)}…（后面还有 ${output.length - RESULT_PREVIEW} 字）`
                        : output,
                  },
                },
              ],
            }),
      });
    }
    return { updates };
  }
  if (type === 'result') {
    const sizes = Object.values(isRecord(record['modelUsage']) ? record['modelUsage'] : {})
      .map((usage) => (isRecord(usage) ? Number(usage['contextWindow'] ?? 0) : 0))
      .filter((size) => Number.isFinite(size) && size > 0);
    const cost = Number(record['total_cost_usd']);
    const usage = {
      used: turn.used,
      size: sizes.length > 0 ? Math.max(...sizes) : null,
      costUsd: Number.isFinite(cost) ? cost : null,
    };
    const subtype = text(record['subtype']);
    if (record['is_error'] === true || (subtype !== 'success' && subtype !== 'error_max_turns')) {
      const errors = Array.isArray(record['errors']) ? record['errors'].map(String) : [];
      const reason =
        turn.error ||
        errors.find((item) => item.trim() !== '') ||
        short(record['result'], 300) ||
        'Claude 这一轮没做完，原因它没说';
      return { updates, usage, done: { error: reason } };
    }
    const stop = text(record['stop_reason']);
    const stopReason =
      subtype === 'error_max_turns'
        ? 'max_turn_requests'
        : stop === 'refusal'
          ? 'refusal'
          : stop === 'max_tokens'
            ? 'max_tokens'
            : 'end_turn';
    return { updates, usage, done: { stopReason } };
  }
  return { updates };
}

/** 配置项：模式（驱动只读时切到 ask）、模型、思考强度；当前值随会话变。 */
export function configOptions(session) {
  return [
    {
      id: 'mode',
      name: '审批模式',
      category: 'mode',
      type: 'select',
      currentValue: session.mode,
      options: MODES.map((mode) => ({ id: mode.id, value: mode.id, name: mode.name })),
    },
    {
      id: 'model',
      name: '模型',
      category: 'model',
      type: 'select',
      currentValue: session.model === '' ? 'default' : session.model,
      options: MODEL_CHOICES.map((choice) => ({ ...choice })),
    },
    {
      id: 'effort',
      name: '思考强度',
      category: 'thought_level',
      type: 'select',
      currentValue: session.effort === '' ? 'default' : session.effort,
      options: EFFORT_CHOICES.map((choice) => ({ ...choice })),
    },
  ];
}
