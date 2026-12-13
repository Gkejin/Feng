import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildSessionMeta } from '../../plugins/member-claude/launch.mjs';

const AGENT = join(process.cwd(), 'plugins/member-claude/agent/acp-agent.mjs');
const FAKE_CLAUDE = join(process.cwd(), 'tests/probes/fake-claude.mjs');

type Message = Record<string, unknown>;

const roots: string[] = [];
const agents: ChildProcessWithoutNullStreams[] = [];
afterEach(async () => {
  for (const agent of agents.splice(0)) {
    if (agent.exitCode === null) {
      agent.stdin.end();
      const exited = await new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => resolve(false), 3000);
        agent.once('exit', () => {
          clearTimeout(timer);
          resolve(true);
        });
      });
      // 3 秒还没退出就按进程树强杀，免得卡住的假成员永远留在后台。
      if (!exited && agent.pid !== undefined) {
        spawnSync('taskkill', ['/PID', String(agent.pid), '/T', '/F'], { stdio: 'ignore' });
      }
    }
  }
  // 测试自己建的临时目录当场永久删。
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/**
 * 扮演风的驱动：按 ACP 跟 Claude 成员的 ACP 端说话。
 * onPermission 决定审批请求怎么答；所有收到的会话更新记在 updates 里。
 */
function startAgent(
  env: Record<string, string>,
  onPermission: (params: Message) => string = () => 'allow',
  onQuestion: (params: Message) => Message = () => ({ action: 'decline' }),
) {
  const dir = mkdtempSync(join(tmpdir(), 'feng-claude-acp-'));
  roots.push(dir);
  const argsFile = join(dir, 'args.jsonl');
  const agent = spawn(process.execPath, [AGENT], {
    env: {
      ...process.env,
      FENG_CLAUDE_EXECUTABLE: FAKE_CLAUDE,
      FAKE_CLAUDE_ARGS_FILE: argsFile,
      ...env,
    },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  agents.push(agent);
  const updates: Message[] = [];
  const permissions: Message[] = [];
  const questions: Message[] = [];
  const pending = new Map<number, (message: Message) => void>();
  let nextId = 1;
  let buffer = '';
  agent.stdout.setEncoding('utf8');
  agent.stdout.on('data', (chunk: string) => {
    buffer += chunk;
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      if (line.trim() === '') continue;
      const message = JSON.parse(line) as Message;
      if (message['method'] === 'session/update') {
        updates.push((message['params'] as Message)['update'] as Message);
      } else if (message['method'] === 'elicitation/create') {
        const params = message['params'] as Message;
        questions.push(params);
        agent.stdin.write(
          `${JSON.stringify({ jsonrpc: '2.0', id: message['id'], result: onQuestion(params) })}\n`,
        );
      } else if (message['method'] === 'session/request_permission') {
        const params = message['params'] as Message;
        permissions.push(params);
        const choice = onPermission(params);
        agent.stdin.write(
          `${JSON.stringify({
            jsonrpc: '2.0',
            id: message['id'],
            result:
              choice === 'cancelled'
                ? { outcome: { outcome: 'cancelled' } }
                : { outcome: { outcome: 'selected', optionId: choice } },
          })}\n`,
        );
      } else if (typeof message['id'] === 'number' && message['method'] === undefined) {
        pending.get(message['id'])?.(message);
        pending.delete(message['id']);
      }
    }
  });
  function request(method: string, params: Message = {}): Promise<Message> {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`${method} 等太久`)), 10_000);
      pending.set(id, (message) => {
        clearTimeout(timer);
        resolve(message);
      });
      agent.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  }
  function notify(method: string, params: Message) {
    agent.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
  }
  async function newSession(extra: Message = {}): Promise<string> {
    await request('initialize', { protocolVersion: 1, clientCapabilities: {} });
    const created = await request('session/new', {
      cwd: dir,
      mcpServers: [
        { name: 'feng-tasks', command: 'node', args: ['tasks.mjs'], env: { ROLE: 'x' } },
      ],
      _meta: buildSessionMeta(),
      ...extra,
    });
    return String((created['result'] as Message)['sessionId']);
  }
  const prompt = (sessionId: string, text: string) =>
    request('session/prompt', { sessionId, prompt: [{ type: 'text', text }] });
  const launches = () =>
    readFileSync(argsFile, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as string[]);
  return {
    agent,
    dir,
    updates,
    permissions,
    questions,
    request,
    notify,
    newSession,
    prompt,
    launches,
  };
}

function valueAfter(args: readonly string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  return index >= 0 ? args[index + 1] : undefined;
}

function texts(updates: readonly Message[]): string[] {
  return updates
    .filter((item) => item['sessionUpdate'] === 'agent_message_chunk')
    .map((item) => String((item['content'] as Message)['text']));
}

describe('Claude 成员直接拉起官方 claude', () => {
  it('一轮话：照官方无界面模式起 claude，回的话、用量都转成 ACP', async () => {
    const run = startAgent({});
    const sessionId = await run.newSession();
    const reply = await run.prompt(sessionId, '你好');
    expect(reply['result']).toEqual({ stopReason: 'end_turn' });
    expect(texts(run.updates)).toEqual(['收到：你好']);
    expect(run.updates).toContainEqual(
      expect.objectContaining({
        sessionUpdate: 'usage_update',
        used: 125,
        size: 200000,
        cost: { amount: '0.010000', currency: 'USD' },
        estimated: true,
      }),
    );

    const [args] = run.launches();
    expect(args).toEqual(expect.arrayContaining(['--print', '--verbose', '--strict-mcp-config']));
    expect(valueAfter(args!, '--input-format')).toBe('stream-json');
    expect(valueAfter(args!, '--output-format')).toBe('stream-json');
    expect(valueAfter(args!, '--setting-sources')).toBe('project,local');
    expect(valueAfter(args!, '--permission-mode')).toBe('default');
    expect(valueAfter(args!, '--permission-prompt-tool')).toBe('mcp__feng_permission__approve');
    expect(valueAfter(args!, '--session-id')).toBe(sessionId);
    expect(valueAfter(args!, '--disallowedTools')).toBe('Task,Agent');
    expect(JSON.parse(valueAfter(args!, '--settings')!)).toEqual({
      permissions: { disableBypassPermissionsMode: 'disable' },
    });
    const mcp = JSON.parse(valueAfter(args!, '--mcp-config')!) as {
      mcpServers: Record<string, Record<string, unknown>>;
    };
    expect(mcp.mcpServers['feng_permission']).toMatchObject({ type: 'http' });
    expect(String(mcp.mcpServers['feng_permission']!['url'])).toMatch(
      /^http:\/\/127\.0\.0\.1:\d+\/mcp\//,
    );
    expect(mcp.mcpServers['feng-tasks']).toEqual({
      command: 'node',
      args: ['tasks.mjs'],
      env: { ROLE: 'x' },
    });

    // 第二轮接着用同一个 claude 进程，花费按整段会话累计。
    await run.prompt(sessionId, '第二句');
    expect(run.launches()).toHaveLength(1);
    expect(
      run.updates.filter((item) => item['sessionUpdate'] === 'usage_update').at(-1),
    ).toMatchObject({
      cost: { amount: '0.020000', currency: 'USD' },
    });
  });

  it('要改文件先经风问用户：批了才改，不批就不改；自动改文件模式当场放行', async () => {
    let answer = 'allow';
    const run = startAgent({}, () => answer);
    const sessionId = await run.newSession();
    await run.prompt(sessionId, '改文件');
    expect(run.permissions).toHaveLength(1);
    expect(run.permissions[0]).toMatchObject({
      sessionId,
      toolCall: {
        toolCallId: 'toolu_1',
        title: '修改文件 a.txt',
        kind: 'edit',
        locations: [{ path: 'a.txt' }],
      },
    });
    expect(run.updates).toContainEqual(
      expect.objectContaining({ sessionUpdate: 'tool_call', toolCallId: 'toolu_1', kind: 'edit' }),
    );
    expect(run.updates).toContainEqual(
      expect.objectContaining({
        sessionUpdate: 'tool_call_update',
        toolCallId: 'toolu_1',
        status: 'completed',
      }),
    );

    answer = 'reject';
    await run.prompt(sessionId, '改文件');
    expect(run.updates).toContainEqual(
      expect.objectContaining({
        sessionUpdate: 'tool_call_update',
        toolCallId: 'toolu_2',
        status: 'failed',
      }),
    );

    const set = await run.request('session/set_config_option', {
      sessionId,
      configId: 'mode',
      value: 'acceptEdits',
    });
    expect(JSON.stringify(set['result'])).toContain('"currentValue":"acceptEdits"');
    await run.prompt(sessionId, '改文件');
    expect(run.permissions).toHaveLength(2);
    expect(run.updates).toContainEqual(
      expect.objectContaining({
        sessionUpdate: 'tool_call_update',
        toolCallId: 'toolu_3',
        status: 'completed',
      }),
    );
    // 切自动改文件不用重开 claude。
    expect(run.launches()).toHaveLength(1);
  });

  it('claude 的提问工具转成签条上的选择题，你选的照官方参数填进 answers 交回', async () => {
    let reply: Message = { action: 'accept', content: { q1: 'luxon' } };
    const run = startAgent(
      {},
      () => 'allow',
      () => reply,
    );
    const sessionId = await run.newSession();
    await run.prompt(sessionId, '提问');
    expect(run.permissions).toHaveLength(0);
    expect(run.questions[0]).toMatchObject({
      sessionId,
      message: '用哪个库？',
      requestedSchema: {
        properties: {
          q1: {
            type: 'string',
            title: '库',
            enum: ['dayjs', 'luxon'],
            'x-feng-descriptions': ['小', '全'],
            'x-feng-other': true,
          },
        },
        required: ['q1'],
      },
    });
    const done = run.updates.find(
      (item) => item['sessionUpdate'] === 'tool_call_update' && item['status'] === 'completed',
    );
    expect(JSON.stringify(done)).toContain('{\\"用哪个库？\\":\\"luxon\\"}');

    reply = { action: 'decline' };
    await run.prompt(sessionId, '再提问');
    expect(run.updates).toContainEqual(
      expect.objectContaining({
        sessionUpdate: 'tool_call_update',
        toolCallId: 'toolu_2',
        status: 'failed',
      }),
    );
  });

  it('换模型下一轮重开 claude，用 --resume 接上同一段对话；只出方案模式照 claude 自己的 plan 起', async () => {
    const run = startAgent({});
    const sessionId = await run.newSession();
    await run.prompt(sessionId, '一');
    await run.request('session/set_config_option', { sessionId, configId: 'model', value: 'opus' });
    await run.request('session/set_config_option', { sessionId, configId: 'mode', value: 'plan' });
    await run.prompt(sessionId, '二');
    const launches = run.launches();
    expect(launches).toHaveLength(2);
    expect(valueAfter(launches[1]!, '--resume')).toBe(sessionId);
    expect(valueAfter(launches[1]!, '--model')).toBe('opus');
    expect(valueAfter(launches[1]!, '--permission-mode')).toBe('plan');
    const bad = await run.request('session/set_config_option', {
      sessionId,
      configId: 'mode',
      value: 'bypassPermissions',
    });
    expect(JSON.stringify(bad['error'])).toContain('没有这个模式');
  });

  it('停下这一轮立刻结束 claude，回 cancelled；下一轮接着原来的对话再起', async () => {
    const run = startAgent({});
    const sessionId = await run.newSession();
    const running = run.prompt(sessionId, '跑很久');
    await expect.poll(() => texts(run.updates)).toContain('开始跑了');
    run.notify('session/cancel', { sessionId });
    expect((await running)['result']).toEqual({ stopReason: 'cancelled' });
    expect((await run.prompt(sessionId, '还在吗'))['result']).toEqual({ stopReason: 'end_turn' });
    expect(valueAfter(run.launches()[1]!, '--resume')).toBe(sessionId);
  });

  it('claude 报错就让这一轮失败，原因说成人话', async () => {
    const run = startAgent({});
    const sessionId = await run.newSession();
    const reply = await run.prompt(sessionId, '出错');
    expect((reply['error'] as Message)['message']).toBe('Claude 的用量到上限了，等额度恢复再派');
  });

  it('接不上原来的对话就开一段新的接着做，并说一声', async () => {
    const missing = randomUUID();
    const run = startAgent({ FAKE_CLAUDE_MISSING_SESSION: missing });
    await run.request('initialize', { protocolVersion: 1, clientCapabilities: {} });
    const loaded = await run.request('session/load', {
      sessionId: missing,
      cwd: run.dir,
      mcpServers: [],
    });
    expect((loaded['result'] as Message)['sessionId']).toBe(missing);
    const reply = await run.prompt(missing, '接着做');
    expect(reply['result']).toEqual({ stopReason: 'end_turn' });
    expect(texts(run.updates)[0]).toContain('接不上原来的 Claude 对话');
    const launches = run.launches();
    expect(valueAfter(launches[0]!, '--resume')).toBe(missing);
    const fresh = valueAfter(launches[1]!, '--session-id');
    expect(fresh).toMatch(/^[0-9a-f-]{36}$/);
    expect(fresh).not.toBe(missing);
  });

  it('电脑上没装 claude：说清要先装好、登录自己的账号', async () => {
    const run = startAgent({
      FENG_CLAUDE_EXECUTABLE: join(tmpdir(), `没有这个-${Date.now()}`, 'claude.exe'),
    });
    const sessionId = await run.newSession();
    const reply = await run.prompt(sessionId, '你好');
    expect((reply['error'] as Message)['message']).toContain('找不到官方 claude 程序');
  });

  it('驱动关掉输入后收拾干净再退出', async () => {
    const run = startAgent({});
    const sessionId = await run.newSession();
    await run.prompt(sessionId, '你好');
    run.agent.stdin.end();
    const code = await new Promise<number | null>((resolve) => run.agent.once('exit', resolve));
    expect(code).toBe(0);
  });
});
