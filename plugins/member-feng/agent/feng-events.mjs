/**
 * 风命令行打出的一行 JSON 事件 → 发给驱动的 ACP 会话更新。纯函数：不起进程、不碰文件。
 * 事件名照 apps/风/src/cli.ts 实际打出来的写：session、message_end、tool_execution_start、
 * tool_execution_end、ptc_subcall、error、mcp_warning；message_update 和 tool_execution_update 风本来就不打。
 * 风打日志前已经剥掉了正文里的思考（cleanReportText），这里不再洗一遍。
 */

/** 工具结果在时间线上最多露多少字：大文件、长输出点开看个开头就够。 */
const RESULT_PREVIEW = 4000;

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value) {
  return typeof value === 'string' ? value : '';
}

/** 一行写不下的命令只留第一行，太长截掉，免得执行条被撑开。 */
function short(value, max = 120) {
  const line = text(value).trim().split(/\r?\n/u, 1)[0] ?? '';
  return line.length > max ? `${line.slice(0, max)}…` : line;
}

function preview(output) {
  return output.length > RESULT_PREVIEW
    ? `${output.slice(0, RESULT_PREVIEW)}…（后面还有 ${output.length - RESULT_PREVIEW} 字）`
    : output;
}

/**
 * 一轮里要跨事件记的：说没说过话（下一段正文前空一行）、风报的最后一个错、风用的会话编号、
 * 模型的上下文窗口（风在 session 那行报，设置里没写就是 0，不报用量）、
 * 回包里写的模型名（换了才报一次给驱动，右栏「工作环境」的「模型」靠它）。
 */
export function createTurnState() {
  return { spoke: false, error: '', sessionId: '', size: 0, model: '' };
}

function count(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

/** 这条助手消息之后对话占了多少：读进去的（含缓存）加写出来的；知道窗口多大才报。 */
function usageUpdate(message, turn) {
  const usage = isRecord(message['usage']) ? message['usage'] : null;
  if (usage === null || turn.size <= 0) return [];
  const used =
    count(usage['input']) +
    count(usage['cacheRead']) +
    count(usage['cacheWrite']) +
    count(usage['output']);
  return used > 0 ? [{ sessionUpdate: 'usage_update', used, size: turn.size }] : [];
}

/** 风的工具 → ACP 的工具类别。 */
export function toolKind(name) {
  const tool = text(name);
  if (tool === 'read') return 'read';
  if (tool === 'edit' || tool === 'write') return 'edit';
  if (tool === 'ls') return 'search';
  if (tool === 'bash' || tool === 'powershell' || tool === 'run_code') return 'execute';
  return 'other';
}

/** 执行条上那一步：动词和驱动的一样开头。接进来的 MCP 工具名是「mcp_服务器_工具」，去掉前缀。 */
export function toolTitle(name, rawInput) {
  const tool = text(name);
  const input = isRecord(rawInput) ? rawInput : {};
  const path = text(input['path']);
  switch (tool) {
    case 'read':
      return `读取文件 ${path}`.trim();
    case 'edit':
    case 'write':
      return `修改文件 ${path}`.trim();
    case 'ls':
      return `查看目录 ${path}`.trim();
    case 'bash':
    case 'powershell':
      return `执行命令 ${short(input['command'])}`.trim();
    case 'run_code':
      return '运行一段程序';
    default:
      return `使用工具 ${tool.startsWith('mcp_') ? tool.slice(4) : tool}`.trim();
  }
}

export function toolLocations(rawInput) {
  const path = isRecord(rawInput) ? text(rawInput['path']) : '';
  return path === '' ? [] : [{ path }];
}

/** 工具结果里的文字块拼起来；图片这类不进时间线。 */
function resultText(result) {
  const content = isRecord(result) && Array.isArray(result['content']) ? result['content'] : [];
  return content
    .map((block) => (isRecord(block) && block['type'] === 'text' ? text(block['text']) : ''))
    .filter((part) => part !== '')
    .join('\n');
}

function textContent(body) {
  return [{ type: 'content', content: { type: 'text', text: preview(body) } }];
}

/** 一条助手消息：独立的思考块进「思考」，正文进回话；同一轮第二段起，前面空一行。 */
function assistantUpdates(message, turn) {
  const content = Array.isArray(message['content']) ? message['content'] : [];
  const updates = [];
  const thinking = content
    .filter((block) => isRecord(block) && block['type'] === 'thinking')
    .map((block) => text(block['thinking']).trim())
    .filter((part) => part !== '')
    .join('\n\n');
  if (thinking !== '') {
    updates.push({
      sessionUpdate: 'agent_thought_chunk',
      content: { type: 'text', text: thinking },
    });
  }
  const body = content
    .filter((block) => isRecord(block) && block['type'] === 'text')
    .map((block) => text(block['text']))
    .join('\n')
    .trim();
  if (body !== '') {
    updates.push({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: turn.spoke ? `\n\n${body}` : body },
    });
    turn.spoke = true;
  }
  return updates;
}

/**
 * 风的一行事件 → { updates }；会话编号、报的错记进 turn，这一轮结束时由调用方读。
 * 程序模式（ptc）里模型只调 run_code，真正读了哪个文件、跑了什么在子调用里：子调用跑完才报，直接画成做完的一步。
 */
export function translateFengEvent(event, turn) {
  const record = isRecord(event) ? event : {};
  const type = text(record['type']);
  if (type === 'session') {
    turn.sessionId = text(record['id']);
    turn.size = count(record['contextWindow']);
    return { updates: [] };
  }
  if (type === 'error') {
    turn.error = text(record['message']).trim() || '风报了错，没说原因';
    return { updates: [] };
  }
  if (type === 'mcp_warning') {
    const message = text(record['message']).trim();
    return {
      updates:
        message === ''
          ? []
          : [{ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: message } }],
    };
  }
  if (type === 'model') {
    // 风回话途中拿到上游实际答话的模型：先报给右栏，不等这条回完。
    const model = text(record['model']).trim();
    if (model === '' || model === turn.model) return { updates: [] };
    turn.model = model;
    return { updates: [{ sessionUpdate: 'config_option_update', model }] };
  }
  if (type === 'message_end') {
    const message = isRecord(record['message']) ? record['message'] : {};
    if (message['role'] !== 'assistant') return { updates: [] };
    // 报实际答话的模型（responseModel）；经路由时 model 只是设置里写的路由组名。
    const model = text(message['responseModel']).trim() || text(message['model']).trim();
    const modelChanged = model !== '' && model !== turn.model;
    if (modelChanged) turn.model = model;
    return {
      updates: [
        ...assistantUpdates(message, turn),
        ...usageUpdate(message, turn),
        ...(modelChanged ? [{ sessionUpdate: 'config_option_update', model }] : []),
      ],
    };
  }
  if (type === 'tool_execution_start') {
    const input = isRecord(record['args']) ? record['args'] : {};
    return {
      updates: [
        {
          sessionUpdate: 'tool_call',
          toolCallId: text(record['toolCallId']),
          title: toolTitle(record['toolName'], input),
          kind: toolKind(record['toolName']),
          status: 'in_progress',
          rawInput: input,
          locations: toolLocations(input),
        },
      ],
    };
  }
  if (type === 'tool_execution_end') {
    const output = resultText(record['result']);
    return {
      updates: [
        {
          sessionUpdate: 'tool_call_update',
          toolCallId: text(record['toolCallId']),
          status: record['isError'] === true ? 'failed' : 'completed',
          ...(output === '' ? {} : { content: textContent(output) }),
        },
      ],
    };
  }
  if (type === 'ptc_subcall') {
    const paths = Array.isArray(record['paths']) ? record['paths'].map(String) : [];
    const input = paths.length > 0 ? { path: paths[0] } : {};
    const failed = record['ok'] !== true;
    const reason = text(record['error']).trim();
    // 子调用跑完才报：首尾是同一刻，执行条只能靠它自己量的耗时标时间（走查第 3 条）。
    const durationMs = count(record['durationMs']);
    return {
      updates: [
        {
          sessionUpdate: 'tool_call',
          toolCallId: `${text(record['parentToolCallId'])}#${String(record['index'] ?? '')}`,
          title: toolTitle(record['tool'], input),
          kind: toolKind(record['tool']),
          status: failed ? 'failed' : 'completed',
          rawInput: input,
          locations: toolLocations(input),
          ...(failed && reason !== '' ? { content: textContent(reason) } : {}),
          ...(durationMs > 0 ? { _meta: { durationMs } } : {}),
        },
      ],
    };
  }
  return { updates: [] };
}
