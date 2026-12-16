import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import {
  fengSessionIdOf,
  readUserMcpDir,
  runFengAcpAgent,
} from '../../plugins/member-feng/agent/acp-agent.mjs';
import {
  toolTitle,
  translateFengEvent,
  createTurnState,
} from '../../plugins/member-feng/agent/feng-events.mjs';

const FAKE_FENG = join(process.cwd(), 'tests/probes/fake-feng.mjs');

type Message = Record<string, unknown>;

const roots: string[] = [];
const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
  // 测试自己建的临时目录当场永久删。
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** 扮演风的驱动：按 ACP 跟风成员的 ACP 端说话，收到的会话更新记在 updates 里。 */
async function startAgent(env: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'feng-acp-'));
  roots.push(dir);
  const record = join(dir, 'record.jsonl');
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const { done } = await runFengAcpAgent({
    stdin,
    stdout,
    env: { ...process.env, FAKE_FENG_RECORD: record, ...env },
    cliPath: FAKE_FENG,
  });
  stops.push(async () => {
    stdin.end();
    await done;
  });
  const updates: Message[] = [];
  const pending = new Map<number, (message: Message) => void>();
  let nextId = 1;
  let buffer = '';
  stdout.setEncoding('utf8');
  stdout.on('data', (chunk: string) => {
    buffer += chunk;
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      if (line.trim() === '') continue;
      const message = JSON.parse(line) as Message;
      if (message['method'] === 'session/update') {
        updates.push((message['params'] as Message)['update'] as Message);
      } else if (typeof message['id'] === 'number') {
        pending.get(message['id'])?.(message);
        pending.delete(message['id']);
      }
    }
  });
  function request(method: string, params: Message = {}): Promise<Message> {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`${method} 等太久`)), 15_000);
      pending.set(id, (message) => {
        clearTimeout(timer);
        resolve(message);
      });
      stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  }
  function notify(method: string, params: Message) {
    stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
  }
  const prompt = (sessionId: string, text: string) =>
    request('session/prompt', { sessionId, prompt: [{ type: 'text', text }] });
  const launches = (): Message[] =>
    existsSync(record)
      ? readFileSync(record, 'utf8')
          .split('\n')
          .filter((line) => line.trim() !== '')
          .map((line) => JSON.parse(line) as Message)
      : [];
  return { dir, request, notify, prompt, launches, updates };
}

describe('风成员的 ACP 端', () => {
  it('握手后开会话；一轮话从标准输入交给风，事件翻成会话更新，正常退出算说完', async () => {
    const agent = await startAgent({ FENG_MODEL_ID: 'group/group' });
    const init = await agent.request('initialize', { protocolVersion: 1, clientCapabilities: {} });
    expect(init['result']).toMatchObject({ protocolVersion: 1, agentInfo: { name: 'feng' } });
    const servers = [
      { name: 'feng-tasks', command: 'node', args: ['server.mjs'], env: { FENG_BASE_TOKEN: 't' } },
    ];
    const created = await agent.request('session/new', { cwd: agent.dir, mcpServers: servers });
    const sessionId = String((created['result'] as Message)['sessionId']);

    const reply = await agent.prompt(sessionId, '把 a.txt 读一下');
    expect(reply['result']).toEqual({ stopReason: 'end_turn' });

    const [launch] = agent.launches();
    expect(launch?.['args']).toEqual(['--session-id', sessionId, '--cwd', agent.dir, '-']);
    expect(launch?.['task']).toBe('把 a.txt 读一下');
    expect(launch?.['cwd']).toBe(agent.dir);
    expect(JSON.parse(String(launch?.['mcp']))).toEqual(servers);
    expect(launch?.['model']).toBe('group/group');

    expect(agent.updates.map((item) => item['sessionUpdate'])).toEqual([
      'agent_thought_chunk',
      'agent_thought_chunk',
      'agent_message_chunk',
      'tool_call',
      'tool_call_update',
      'tool_call',
      'agent_message_chunk',
    ]);
    expect(agent.updates[0]).toMatchObject({ content: { text: 'MCP web 连接失败：连不上' } });
    expect(agent.updates[2]).toMatchObject({ content: { text: '我先看看' } });
    expect(agent.updates[3]).toMatchObject({
      toolCallId: 't1',
      title: '读取文件 a.txt',
      kind: 'read',
      status: 'in_progress',
      locations: [{ path: 'a.txt' }],
    });
    expect(agent.updates[4]).toMatchObject({
      toolCallId: 't1',
      status: 'completed',
      content: [{ type: 'content', content: { type: 'text', text: '文件内容' } }],
    });
    expect(agent.updates[5]).toMatchObject({
      toolCallId: 't2#0',
      title: '执行命令',
      status: 'failed',
      content: [{ content: { text: '命令失败' } }],
      // 子调用自己量的耗时随 _meta 带给执行条（走查第 3 条）
      _meta: { durationMs: 3 },
    });
    // 同一轮第二段正文前空一行，时间线上不会和上一段粘在一起。
    expect(agent.updates[6]).toMatchObject({
      content: { text: '\n\n做完了：把 a.txt 读一下' },
    });
  });

  it('同一个会话的第二轮用同一个编号接着做；驱动重启后按群会话编号接上', async () => {
    const agent = await startAgent();
    await agent.request('initialize', { protocolVersion: 1 });
    const loaded = await agent.request('session/load', { sessionId: 'gs-42', mcpServers: [] });
    expect(loaded['result']).toMatchObject({ sessionId: 'gs-42' });
    await agent.prompt('gs-42', '第一轮');
    await agent.prompt('gs-42', '第二轮');
    expect(agent.launches().map((item) => (item['args'] as string[])[1])).toEqual([
      'gs-42',
      'gs-42',
    ]);
    // 没给 MCP 服务器就不带那个环境变量。
    expect(agent.launches()[0]?.['mcp']).toBeNull();
  });

  it('会话编号里有不能做文件名的字：换成同一个摘要，下次还对得上', () => {
    const odd = 'c:\\群/会话 1';
    expect(fengSessionIdOf(odd)).toMatch(/^h-[0-9a-f]{40}$/u);
    expect(fengSessionIdOf(odd)).toBe(fengSessionIdOf(odd));
    expect(fengSessionIdOf('s-abc_1')).toBe('s-abc_1');
  });

  it('风报了错：这一轮按风说的原因失败；只写了报错输出就取最后几行，Node 的提醒不算', async () => {
    const agent = await startAgent();
    await agent.request('initialize', { protocolVersion: 1 });
    const created = await agent.request('session/new', { cwd: agent.dir });
    const sessionId = String((created['result'] as Message)['sessionId']);
    const failed = await agent.prompt(sessionId, '这次会出错');
    expect(failed['error']).toMatchObject({ message: '模型接口报错：额度用完了' });
    const crashed = await agent.prompt(sessionId, '这次会崩');
    expect(crashed['error']).toMatchObject({ message: 'Error: 风的设置.json 读不了' });
  });

  it('停下这一轮：连子进程一起结束，回「已停下」；下一轮照常起', async () => {
    const agent = await startAgent();
    await agent.request('initialize', { protocolVersion: 1 });
    const created = await agent.request('session/new', { cwd: agent.dir });
    const sessionId = String((created['result'] as Message)['sessionId']);
    const slow = agent.prompt(sessionId, '慢慢做');
    await expect.poll(() => agent.updates.length).toBeGreaterThan(0);
    agent.notify('session/cancel', { sessionId });
    expect((await slow)['result']).toEqual({ stopReason: 'cancelled' });
    expect((await agent.prompt(sessionId, '再来'))['result']).toEqual({ stopReason: 'end_turn' });
  });

  it('驱动切只读：只给风读文件和看目录', async () => {
    const agent = await startAgent();
    await agent.request('initialize', { protocolVersion: 1 });
    const created = await agent.request('session/new', { cwd: agent.dir });
    const result = created['result'] as Message;
    const sessionId = String(result['sessionId']);
    expect(result['configOptions']).toEqual([
      expect.objectContaining({
        id: 'mode',
        currentValue: 'work',
        options: [
          expect.objectContaining({ value: 'work' }),
          expect.objectContaining({ value: 'ask' }),
        ],
      }),
    ]);
    const set = await agent.request('session/set_config_option', {
      sessionId,
      configId: 'mode',
      value: 'ask',
    });
    expect(set['result']).toMatchObject({ configOptions: [{ currentValue: 'ask' }] });
    await agent.prompt(sessionId, '只看看');
    expect(agent.launches()[0]?.['args']).toEqual([
      '--session-id',
      sessionId,
      '--cwd',
      agent.dir,
      '--tools',
      'read,ls',
      '-',
    ]);
  });

  it('用户接入的 MCP：打开着、写对了的接在派活给的后面，重名、关着、写错的不接；每轮现读', async () => {
    const mcpDir = mkdtempSync(join(tmpdir(), 'feng-user-mcp-'));
    roots.push(mcpDir);
    const write = (name: string, value: unknown): void =>
      writeFileSync(join(mcpDir, name), JSON.stringify(value), 'utf8');
    write('网页搜索.json', { name: 'web-search', url: 'https://example.com/mcp' });
    write('关着.json', { name: 'off', command: 'npx', enabled: false });
    write('撞名.json', { name: 'feng-tasks', url: 'https://example.com/other' });
    write('带密钥.json', { name: 'bad', url: 'https://example.com/mcp', token: 't' });
    writeFileSync(join(mcpDir, '说明.md'), '# MCP', 'utf8');
    const agent = await startAgent({ FENG_USER_MCP_DIR: mcpDir });
    await agent.request('initialize', { protocolVersion: 1 });
    const dispatched = [{ name: 'feng-tasks', command: 'node', args: ['server.mjs'], env: {} }];
    const created = await agent.request('session/new', { cwd: agent.dir, mcpServers: dispatched });
    const sessionId = String((created['result'] as Message)['sessionId']);
    await agent.prompt(sessionId, '查一下');
    expect(JSON.parse(String(agent.launches()[0]?.['mcp']))).toEqual([
      ...dispatched,
      { name: 'web-search', url: 'https://example.com/mcp' },
    ]);
    // 用户把关着的那份打开：下一轮就接上。
    write('关着.json', { name: 'off', command: 'npx', args: ['-y', 'x'] });
    await agent.prompt(sessionId, '再查一下');
    expect(JSON.parse(String(agent.launches()[1]?.['mcp']))).toEqual([
      ...dispatched,
      { name: 'off', command: 'npx', args: ['-y', 'x'], env: {} },
      { name: 'web-search', url: 'https://example.com/mcp' },
    ]);
    expect(readUserMcpDir(join(mcpDir, '没有这个文件夹'))).toEqual([]);
    expect(readUserMcpDir(mcpDir).find((entry) => entry.file === '带密钥.json')?.problem).toMatch(
      /^不能写密钥（「token」）/u,
    );
  });
});

describe('风的事件翻成会话更新', () => {
  it('回包写了模型名：第一次和换了模型时各报一次 config_option_update，同一个不重报（真机复测第 3 条）', () => {
    const turn = createTurnState();
    const reply = (model: string) => ({
      type: 'message_end',
      message: { role: 'assistant', model, content: [{ type: 'text', text: '好' }] },
    });
    const modelUpdates = (model: string) =>
      translateFengEvent(reply(model), turn).updates.filter(
        (item) => item['sessionUpdate'] === 'config_option_update',
      );
    expect(modelUpdates('gpt-5.4')).toEqual([
      { sessionUpdate: 'config_option_update', model: 'gpt-5.4' },
    ]);
    expect(modelUpdates('gpt-5.4')).toEqual([]);
    expect(modelUpdates('claude-x')).toHaveLength(1);
    expect(modelUpdates('')).toEqual([]);
  });

  it('经路由回话：报上游实际答话的模型，不报路由组名；回话途中的 model 行先报（走查 11、63）', () => {
    const turn = createTurnState();
    // 回话途中风打的 model 行：右栏当场换成实际模型。
    expect(translateFengEvent({ type: 'model', model: 'deepseek-v4' }, turn).updates).toEqual([
      { sessionUpdate: 'config_option_update', model: 'deepseek-v4' },
    ]);
    expect(translateFengEvent({ type: 'model', model: 'deepseek-v4' }, turn).updates).toEqual([]);
    expect(translateFengEvent({ type: 'model', model: ' ' }, turn).updates).toEqual([]);
    // 这条回完：model 是设置里的路由组名，responseModel 才是实际模型，已经报过不重报。
    const end = translateFengEvent(
      {
        type: 'message_end',
        message: {
          role: 'assistant',
          model: 'group',
          responseModel: 'deepseek-v4',
          content: [{ type: 'text', text: '好' }],
        },
      },
      turn,
    ).updates;
    expect(end.some((item) => item['sessionUpdate'] === 'config_option_update')).toBe(false);
    expect(JSON.stringify(end)).not.toContain('group');
  });

  it('用户消息、空正文不出更新；接进来的 MCP 工具去掉前缀', () => {
    const turn = createTurnState();
    expect(
      translateFengEvent(
        { type: 'message_end', message: { role: 'user', content: [{ type: 'text', text: '做' }] } },
        turn,
      ).updates,
    ).toEqual([]);
    expect(
      translateFengEvent(
        {
          type: 'message_end',
          message: { role: 'assistant', content: [{ type: 'text', text: ' ' }] },
        },
        turn,
      ).updates,
    ).toEqual([]);
    expect(toolTitle('mcp_feng-tasks_report_blocked', {})).toBe(
      '使用工具 feng-tasks_report_blocked',
    );
    expect(toolTitle('bash', { command: 'pnpm test\n下一行' })).toBe('执行命令 pnpm test');
  });

  it('用量：风报了上下文窗口，每条助手消息后报这段对话占了多少；没报窗口就不报', () => {
    const reply = {
      type: 'message_end',
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: '好' }],
        usage: { input: 100, cacheRead: 50, cacheWrite: 0, output: 20 },
      },
    };
    const known = createTurnState();
    translateFengEvent({ type: 'session', id: 's', contextWindow: 200000 }, known);
    expect(translateFengEvent(reply, known).updates.at(-1)).toEqual({
      sessionUpdate: 'usage_update',
      used: 170,
      size: 200000,
    });
    const unknown = createTurnState();
    translateFengEvent({ type: 'session', id: 's' }, unknown);
    expect(
      translateFengEvent(reply, unknown).updates.some(
        (item) => item['sessionUpdate'] === 'usage_update',
      ),
    ).toBe(false);
  });
});
