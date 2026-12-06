// 覆盖：风成员（按派活交来的角色拿任务中心 MCP）、派活插件（给指挥开调度角色的 MCP 配置）
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { createMcpServer } from '../../plugins/dispatch/mcp/core.mjs';
import { runFengAcpAgent, taskRoleEnvOf } from '../../plugins/member-feng/agent/acp-agent.mjs';
import { createRegistry } from '../../plugins/member-registry/registry.mjs';

const dispatchUrl = new URL('../../plugins/dispatch/server/index.mjs', import.meta.url).href;
const { default: applyDispatch, taskMcpRoleOf } = (await import(dispatchUrl)) as {
  default: (ctx: unknown, resources: unknown) => Promise<unknown>;
  taskMcpRoleOf: (payload: unknown) => 'executor' | 'scheduler' | '';
};

type Message = Record<string, unknown>;
type Listener = (payload: Record<string, unknown>) => void | Promise<void>;
interface Server {
  name: string;
  env: Record<string, string>;
}
interface Service {
  schedulerMcpServers: (payload: Record<string, unknown>) => Server[];
}

/** 派活插件的测试台：照 feng-member.test.ts 的写法，能收 acp/command 的 start 事件。 */
const tempDirs: string[] = [];
function tempDataDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'feng-scheduler-mcp-'));
  tempDirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function harness() {
  const listeners = new Map<string, Listener[]>();
  const events: { event: string; payload: Record<string, unknown> }[] = [];
  const provided: unknown[] = [];
  const ctx: Record<string, unknown> = {
    'member-registry:registry': createRegistry(),
    emit(event: string, payload: Record<string, unknown>) {
      events.push({ event, payload });
      for (const handler of [...(listeners.get(event) ?? [])]) void handler(payload);
    },
    on(event: string, handler: Listener) {
      const current = [...(listeners.get(event) ?? []), handler];
      listeners.set(event, current);
      return () => {
        listeners.set(
          event,
          current.filter((item) => item !== handler),
        );
      };
    },
    effect(run: () => (() => void) | void) {
      run();
      return () => undefined;
    },
    'settings:service': { all: () => ({ values: {} }) },
  };
  await applyDispatch(ctx, {
    pluginDir: '/plugins/dispatch',
    dataDir: tempDataDir(),
    timer: { setInterval: () => ({ dispose: () => undefined }) },
    provide(name: string, service: unknown) {
      expect(name).toBe('service');
      provided.push(service);
      return () => undefined;
    },
  });
  return {
    service: provided[0] as Service,
    events,
    async command(payload: Record<string, unknown>) {
      for (const handler of [...(listeners.get('dispatch/command') ?? [])]) await handler(payload);
      // 派活起会话是异步的：等几拍让 start 事件落地。
      for (let turn = 0; turn < 5; turn += 1) {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      }
    },
    starts() {
      return events.filter(
        (item) => item.event === 'acp/command' && item.payload['op'] === 'start',
      );
    },
  };
}

describe('派活给风的角色判定', () => {
  it('执行件和调度照派活交来的 mcpRole 认', () => {
    expect(taskMcpRoleOf({ mcpRole: 'executor' })).toBe('executor');
    expect(taskMcpRoleOf({ mcpRole: 'scheduler' })).toBe('scheduler');
  });

  it('管家群里的风是指挥：算调度角色；别的群里的风不算', () => {
    expect(taskMcpRoleOf({ groupId: 'group-butler', memberId: 'feng' })).toBe('scheduler');
    expect(taskMcpRoleOf({ groupId: 'group-work', memberId: 'feng' })).toBe('');
    expect(taskMcpRoleOf({})).toBe('');
  });
});

describe('指挥角色的任务中心 MCP 配置', () => {
  it('调度服务给的 MCP 带 FENG_TASK_ROLE=scheduler、成员和对话编号', async () => {
    const h = await harness();
    const servers = h.service.schedulerMcpServers({
      memberId: 'feng',
      sessionId: 'c-1:feng',
      conversationId: 'c-1',
      basePort: '1111',
      baseToken: 't',
    });
    expect(servers).toHaveLength(1);
    expect(servers[0]?.env).toMatchObject({
      FENG_TASK_ROLE: 'scheduler',
      FENG_MEMBER_ID: 'feng',
      FENG_SESSION_ID: 'c-1:feng',
      FENG_CONVERSATION_ID: 'c-1',
    });
  });

  it('管家群里的风起会话：任务中心 MCP 带调度角色、对话编号和管家工具', async () => {
    const h = await harness();
    await h.command({
      op: 'groupMessage',
      groupId: 'group-butler',
      sessionId: 'c-butler',
      text: '@风 帮我看看',
      members: [{ id: 'feng', name: '风' }],
    });
    const start = h.starts()[0];
    expect(start?.payload['memberId']).toBe('feng');
    const servers = start?.payload['mcpServers'] as Server[];
    expect(servers[0]?.env).toMatchObject({
      FENG_TASK_ROLE: 'scheduler',
      FENG_MEMBER_ID: 'feng',
      FENG_CONVERSATION_ID: 'c-butler',
      FENG_BUTLER_TOOLS: '1',
    });
  });

  it('别的群里的风起会话：不带调度角色', async () => {
    const h = await harness();
    await h.command({
      op: 'groupMessage',
      groupId: 'group-work',
      sessionId: 'c-work',
      text: '@风 查个资料',
      members: [{ id: 'feng', name: '风' }],
    });
    const start = h.starts()[0];
    const servers = start?.payload['mcpServers'] as Server[];
    expect(servers[0]?.env['FENG_TASK_ROLE']).toBeUndefined();
    expect(servers[0]?.env['FENG_BUTLER_TOOLS']).toBeUndefined();
  });
});

describe('风成员 ACP 端按派活角色传 MCP', () => {
  it('从任务中心那台 MCP 里挑出角色环境变量；没角色的不挑', () => {
    expect(
      taskRoleEnvOf([
        {
          name: 'feng',
          command: 'node',
          args: ['server.mjs'],
          env: {
            FENG_TASK_ROLE: 'scheduler',
            FENG_MEMBER_ID: 'feng',
            FENG_CONVERSATION_ID: 'c-1',
            FENG_BASE_TOKEN: 't',
          },
        },
      ]),
    ).toEqual({ FENG_TASK_ROLE: 'scheduler', FENG_MEMBER_ID: 'feng', FENG_CONVERSATION_ID: 'c-1' });
    expect(taskRoleEnvOf([{ name: 'x', command: 'node', env: {} }])).toEqual({});
    expect(taskRoleEnvOf([])).toEqual({});
  });

  /** 假风：记录角色环境变量，打一轮正常事件退出，测完由测试删掉。 */
  const stops: (() => Promise<void>)[] = [];
  afterEach(async () => {
    for (const stop of stops.splice(0)) await stop();
  });

  async function startAgent() {
    const dir = mkdtempSync(join(tmpdir(), 'feng-scheduler-agent-'));
    tempDirs.push(dir);
    const record = join(dir, 'record.jsonl');
    const fakeCli = join(dir, 'fake-feng.mjs');
    writeFileSync(
      fakeCli,
      "/* 假风：记录角色环境变量，打一轮正常事件退出。 */\nimport { appendFileSync } from 'node:fs';\nconst chunks = [];\nfor await (const chunk of process.stdin) chunks.push(chunk);\nconst task = Buffer.concat(chunks).toString('utf8');\nconst recordFile = process.env['FAKE_FENG_RECORD'];\nif (recordFile) {\n  appendFileSync(\n    recordFile,\n    JSON.stringify({\n      args: process.argv.slice(2),\n      task,\n      cwd: process.cwd(),\n      mcp: process.env['FENG_MCP_SERVERS'] ?? null,\n      taskRole: process.env['FENG_TASK_ROLE'] ?? null,\n      memberId: process.env['FENG_MEMBER_ID'] ?? null,\n      conversationId: process.env['FENG_CONVERSATION_ID'] ?? null,\n    }) + \"\\n\",\n  );\n}\nconst sessionId = process.argv[process.argv.indexOf('--session-id') + 1] ?? 'no-id';\nconst say = (event) => process.stdout.write(JSON.stringify(event) + \"\\n\");\nsay({ type: 'session', id: sessionId, cwd: process.cwd() });\nsay({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: task }] } });\nsay({ type: 'agent_end', messages: [] });",
      'utf8',
    );
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const { done } = await runFengAcpAgent({
      stdin,
      stdout,
      env: { ...process.env, FAKE_FENG_RECORD: record },
      cliPath: fakeCli,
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
    const prompt = (sessionId: string, text: string) =>
      request('session/prompt', { sessionId, prompt: [{ type: 'text', text }] });
    const launches = (): Message[] =>
      readFileSync(record, 'utf8')
        .split('\n')
        .filter((line) => line.trim() !== '')
        .map((line) => JSON.parse(line) as Message);
    return { dir, request, prompt, launches, updates };
  }

  it('指挥角色的会话：角色经 MCP 传给风命令行', async () => {
    const agent = await startAgent();
    await agent.request('initialize', { protocolVersion: 1 });
    const servers = [
      {
        name: 'feng',
        command: 'node',
        args: ['server.mjs'],
        env: {
          FENG_TASK_ROLE: 'scheduler',
          FENG_MEMBER_ID: 'feng',
          FENG_CONVERSATION_ID: 'c-1',
        },
      },
    ];
    const created = await agent.request('session/new', { cwd: agent.dir, mcpServers: servers });
    const sessionId = String((created['result'] as Message)['sessionId']);
    const reply = await agent.prompt(sessionId, '跑一件');
    expect(reply['result']).toEqual({ stopReason: 'end_turn' });
    const [launch] = agent.launches();
    expect(launch?.['taskRole']).toBe('scheduler');
    expect(launch?.['memberId']).toBe('feng');
    expect(launch?.['conversationId']).toBe('c-1');
    expect(JSON.parse(String(launch?.['mcp']))).toEqual(servers);
  });

  it('执行件的会话：只带执行角色，不带调度', async () => {
    const agent = await startAgent();
    await agent.request('initialize', { protocolVersion: 1 });
    const servers = [
      {
        name: 'feng',
        command: 'node',
        args: ['server.mjs'],
        env: { FENG_TASK_ROLE: 'executor', FENG_MEMBER_ID: 'feng' },
      },
    ];
    const created = await agent.request('session/new', { cwd: agent.dir, mcpServers: servers });
    const sessionId = String((created['result'] as Message)['sessionId']);
    await agent.prompt(sessionId, '跑一件');
    const [launch] = agent.launches();
    expect(launch?.['taskRole']).toBe('executor');
    expect(launch?.['conversationId']).toBeNull();
  });

  it('没带角色的会话：不传角色变量', async () => {
    const agent = await startAgent();
    await agent.request('initialize', { protocolVersion: 1 });
    const created = await agent.request('session/new', { cwd: agent.dir });
    const sessionId = String((created['result'] as Message)['sessionId']);
    await agent.prompt(sessionId, '跑一件');
    const [launch] = agent.launches();
    expect(launch?.['taskRole']).toBeNull();
    expect(launch?.['mcp']).toBeNull();
  });
});

/** 假管道：照 task-center-mcp.test.ts 的写法，看 tools/list 里的角色工具表。 */
async function ready(options: Record<string, unknown>) {
  const server = createMcpServer(options);
  await server.handleMessage({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-06-18' },
  });
  await server.handleMessage({ jsonrpc: '2.0', method: 'notifications/initialized' });
  return server;
}

async function listed(server: Awaited<ReturnType<typeof ready>>): Promise<string[]> {
  const result = (await server.handleMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list' })) as {
    result: { tools: { name: string }[] };
  };
  return result.result.tools.map((tool) => tool.name);
}

describe('任务中心 MCP 的工具表按角色分', () => {
  it('调度角色有 task_publish、task_accept、dispatch_task 等全表', async () => {
    const server = await ready({ sendCommand: () => Promise.resolve({}) });
    const names = await listed(server);
    expect(names).toContain('task_publish');
    expect(names).toContain('task_accept');
    expect(names).toContain('dispatch_task');
  });

  it('执行角色没有这些调度工具', async () => {
    const server = await ready({ sendCommand: () => Promise.resolve({}), role: 'executor' });
    const names = await listed(server);
    expect(names).not.toContain('task_publish');
    expect(names).not.toContain('task_accept');
    expect(names).not.toContain('dispatch_task');
  });
});
