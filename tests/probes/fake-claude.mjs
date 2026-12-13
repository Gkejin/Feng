/* global process, fetch, setTimeout */
/**
 * 测试用的假 claude：只学官方 claude 无界面模式（-p，一行一个 JSON）的收发，不连任何模型。
 * 每轮按用户那句话做事：
 *   - 含「改文件」：要改 a.txt，先经 --permission-prompt-tool 指的审批工具问一声，按答复改或不改；
 *   - 含「跑很久」：一直不回，等着被停；
 *   - 含「出错」：报用量到上限；
 *   - 含「提问」：用提问工具（AskUserQuestion）问一题，拿到答案原样回出来；
 *   - 别的：回「收到：原话」。
 * FAKE_CLAUDE_ARGS_FILE：每次启动把参数追加一行进去，测试据此核对。
 * FAKE_CLAUDE_MISSING_SESSION：用 --resume 接这段对话时当它不存在，直接报错退出。
 */
import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const args = process.argv.slice(2);
const valueOf = (flag) => {
  const index = args.indexOf(flag);
  return index >= 0 ? args[index + 1] : undefined;
};

if (process.env['FAKE_CLAUDE_ARGS_FILE']) {
  appendFileSync(process.env['FAKE_CLAUDE_ARGS_FILE'], `${JSON.stringify(args)}\n`);
}

const resumed = valueOf('--resume');
if (resumed !== undefined && resumed === process.env['FAKE_CLAUDE_MISSING_SESSION']) {
  process.stderr.write(`No conversation found with session ID: ${resumed}\n`);
  process.exit(1);
}
const sessionId = resumed ?? valueOf('--session-id') ?? 'no-session';
const permissionTool = valueOf('--permission-prompt-tool') ?? '';
const mcpConfig = JSON.parse(valueOf('--mcp-config') ?? '{"mcpServers":{}}');

function emit(event) {
  process.stdout.write(`${JSON.stringify({ ...event, session_id: sessionId })}\n`);
}

let rpcId = 0;
async function rpc(url, method, params) {
  rpcId += 1;
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: rpcId, method, params }),
  });
  return (await response.json()).result;
}

/** 照官方的做法问审批工具：工具名 mcp__<服务>__<工具>，回的是一段 JSON 文字。 */
async function askPermission(toolName, input, toolUseId) {
  const [, server, tool] = permissionTool.split('__');
  const url = mcpConfig.mcpServers?.[server]?.url;
  if (typeof url !== 'string') return { behavior: 'deny', message: '没有审批工具' };
  await rpc(url, 'initialize', { protocolVersion: '2025-06-18', capabilities: {} });
  const result = await rpc(url, 'tools/call', {
    name: tool,
    arguments: { tool_name: toolName, input, tool_use_id: toolUseId },
  });
  return JSON.parse(result.content[0].text);
}

let turns = 0;
let initialized = false;

async function handle(line) {
  const message = JSON.parse(line);
  const said = message.message.content.map((block) => block.text ?? '').join('');
  turns += 1;
  if (!initialized) {
    initialized = true;
    emit({
      type: 'system',
      subtype: 'init',
      model: valueOf('--model') ?? 'fake-model',
      permissionMode: valueOf('--permission-mode'),
      tools: [],
    });
  }
  const usage = { input_tokens: 100, cache_read_input_tokens: 20, output_tokens: 5 };
  if (said.includes('跑很久')) {
    emit({
      type: 'assistant',
      parent_tool_use_id: null,
      message: { content: [{ type: 'text', text: '开始跑了' }], usage },
    });
    // 兜底：最多 60 秒自己退出，免得没人收拾时永远留在后台。
    setTimeout(() => process.exit(0), 60_000).unref?.();
    return;
  }
  if (said.includes('出错')) {
    emit({
      type: 'assistant',
      parent_tool_use_id: null,
      error: 'rate_limit',
      message: { content: [{ type: 'text', text: 'API Error: rate limit' }], usage },
    });
    emit({
      type: 'result',
      subtype: 'success',
      is_error: true,
      result: 'API Error: rate limit',
      total_cost_usd: 0,
      modelUsage: {},
    });
    return;
  }
  if (said.includes('提问')) {
    const input = {
      questions: [
        {
          question: '用哪个库？',
          header: '库',
          multiSelect: false,
          options: [
            { label: 'dayjs', description: '小' },
            { label: 'luxon', description: '全' },
          ],
        },
      ],
    };
    const toolUseId = `toolu_${turns}`;
    emit({
      type: 'assistant',
      parent_tool_use_id: null,
      message: {
        content: [{ type: 'tool_use', id: toolUseId, name: 'AskUserQuestion', input }],
        usage,
      },
    });
    const decision = await askPermission('AskUserQuestion', input, toolUseId);
    emit({
      type: 'user',
      parent_tool_use_id: null,
      message: {
        role: 'user',
        content: [
          decision.behavior === 'allow'
            ? {
                type: 'tool_result',
                tool_use_id: toolUseId,
                content: JSON.stringify(decision.updatedInput.answers),
              }
            : {
                type: 'tool_result',
                tool_use_id: toolUseId,
                content: decision.message,
                is_error: true,
              },
        ],
      },
    });
  } else if (said.includes('改文件')) {
    const input = { file_path: 'a.txt', old_string: '甲', new_string: '乙' };
    const toolUseId = `toolu_${turns}`;
    emit({
      type: 'assistant',
      parent_tool_use_id: null,
      message: { content: [{ type: 'tool_use', id: toolUseId, name: 'Edit', input }], usage },
    });
    const decision = await askPermission('Edit', input, toolUseId);
    emit({
      type: 'user',
      parent_tool_use_id: null,
      message: {
        role: 'user',
        content: [
          decision.behavior === 'allow'
            ? { type: 'tool_result', tool_use_id: toolUseId, content: '已改好' }
            : {
                type: 'tool_result',
                tool_use_id: toolUseId,
                content: decision.message,
                is_error: true,
              },
        ],
      },
    });
  } else {
    emit({
      type: 'assistant',
      parent_tool_use_id: null,
      message: { content: [{ type: 'text', text: `收到：${said}` }], usage },
    });
  }
  emit({
    type: 'result',
    subtype: 'success',
    is_error: false,
    stop_reason: 'end_turn',
    result: 'ok',
    total_cost_usd: 0.01 * turns,
    modelUsage: { 'fake-model': { contextWindow: 200000, costUSD: 0.01 * turns } },
  });
}

let queue = Promise.resolve();
createInterface({ input: process.stdin }).on('line', (line) => {
  if (line.trim() === '') return;
  queue = queue.then(() => handle(line));
});
process.stdin.on('end', () => {
  void queue.then(() => process.exit(0));
});
