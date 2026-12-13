/* global process, Buffer, setTimeout */
// 只给测试用的假「风」命令行：参数照 apps/风/src/cli.ts 认，话从标准输入读，按话里的字演几种情形。
// 每次起来都往 FAKE_FENG_RECORD 追加一行：收到的参数、话、环境里的 MCP 清单和模型，测试拿它核对。
//   话里有「出错」：打一行 error 事件，退出码 1。
//   话里有「崩」：只往报错输出写几行（含 Node 的提醒），退出码 3，不打 error 事件。
//   话里有「慢」：说一句就一直等，等着被停。
//   别的：一整轮正常的事件，最后一段正文是「做完了：<话>」。
import { appendFileSync } from 'node:fs';

const argv = process.argv.slice(2);
const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const task = Buffer.concat(chunks).toString('utf8');

const recordFile = process.env['FAKE_FENG_RECORD'];
if (recordFile) {
  appendFileSync(
    recordFile,
    `${JSON.stringify({
      args: argv,
      task,
      cwd: process.cwd(),
      mcp: process.env['FENG_MCP_SERVERS'] ?? null,
      model: process.env['FENG_MODEL_ID'] ?? null,
    })}\n`,
  );
}

const sessionId = argv[argv.indexOf('--session-id') + 1] ?? 'no-id';
const say = (event) => process.stdout.write(`${JSON.stringify(event)}\n`);
const assistant = (content) =>
  say({ type: 'message_end', message: { role: 'assistant', content } });

process.stdout.write('外壳交来了模型设置，这一行不是 JSON\n');
say({ type: 'session', id: sessionId, cwd: process.cwd() });
say({ type: 'message_end', message: { role: 'user', content: [{ type: 'text', text: task }] } });

if (task.includes('出错')) {
  say({ type: 'error', message: '模型接口报错：额度用完了' });
  process.exit(1);
}
if (task.includes('崩')) {
  process.stderr.write('(node:1) ExperimentalWarning: Type Stripping is an experimental feature\n');
  process.stderr.write('Error: 风的设置.json 读不了\n');
  process.exit(3);
}
if (task.includes('慢')) {
  assistant([{ type: 'text', text: '我慢慢做' }]);
  // 最多活 30 秒自动退出，免得卡住后永远空转。
  setTimeout(() => process.exit(0), 30_000);
} else {
  say({ type: 'mcp_warning', message: 'MCP web 连接失败：连不上' });
  assistant([
    { type: 'thinking', thinking: '先看看文件' },
    { type: 'text', text: '我先看看' },
    { type: 'toolCall', id: 't1', name: 'read', arguments: { path: 'a.txt' } },
  ]);
  say({
    type: 'tool_execution_start',
    toolCallId: 't1',
    toolName: 'read',
    args: { path: 'a.txt' },
  });
  say({
    type: 'tool_execution_end',
    toolCallId: 't1',
    toolName: 'read',
    result: { content: [{ type: 'text', text: '文件内容' }] },
    isError: false,
  });
  say({
    type: 'ptc_subcall',
    parentToolCallId: 't2',
    index: 0,
    tool: 'bash',
    argsSummary: { command: 'string' },
    durationMs: 3,
    resultBytes: 0,
    ok: false,
    error: '命令失败',
    timestamp: 1,
  });
  assistant([{ type: 'text', text: `做完了：${task}` }]);
  say({ type: 'agent_end', messages: [] });
}
