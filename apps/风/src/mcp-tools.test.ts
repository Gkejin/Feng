// MCP 工具接进风：改名、挑服务器、结果转换，再用官方 SDK 起的真服务器走一遍列工具、调工具和 cli 装配。
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createAssistantMessageEventStream,
  type AssistantMessage,
  type AssistantMessageEventStream,
} from '@earendil-works/pi-ai';
import type { StreamFn } from '@feng/agent-core';
import { runCli, type Settings } from './cli.ts';
import { connectMcpServerSafely, type McpConfig } from './mcp-client.ts';
import { closedLocalUrl, startFakeMcpServer } from './mcp-fake-server.ts';
import { loadMcpTools, mcpToolName, selectMcpServers, toToolResult } from './mcp-tools.ts';
import { createFakeRuntime } from './ptc/fake-runtime.ts';
import { RUN_CODE_TOOL_NAME } from './ptc/types.ts';

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'feng-mcp-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

describe('MCP 工具名', () => {
  it('带服务器前缀，连字符和点换成下划线', () => {
    expect(mcpToolName('magpie-hub', 'search.web', new Set())).toBe('mcp_magpie_hub_search_web');
  });

  it('撞名加序号、避开已占的名字，最长 64，始终是合法标识符', () => {
    const taken = new Set(['mcp_a_b']);
    expect(mcpToolName('a', 'b', taken)).toBe('mcp_a_b_2');
    expect(mcpToolName('a', 'b', taken)).toBe('mcp_a_b_3');
    const longTaken = new Set<string>();
    const long = mcpToolName('s'.repeat(40), 't'.repeat(40), longTaken);
    const again = mcpToolName('s'.repeat(40), 't'.repeat(40), longTaken);
    expect(long).toHaveLength(64);
    expect(again).toHaveLength(64);
    expect(again.endsWith('_2')).toBe(true);
    for (const name of [long, again, mcpToolName('知识库', '搜索', new Set())]) {
      expect(name).toMatch(/^[A-Za-z_][A-Za-z0-9_]*$/);
    }
  });

  it('纯中文的名字换成短哈希，不同名字不会塌成同一个', () => {
    const taken = new Set<string>();
    const search = mcpToolName('知识库', '搜索', taken);
    const store = mcpToolName('知识库', '保存', taken);
    expect(search).toMatch(/^mcp_h[0-9a-f]{8}_h[0-9a-f]{8}$/);
    expect(store).not.toBe(search);
    expect(store.endsWith('_2')).toBe(false);
  });

  it('服务器名太长只截服务器那段，工具名留着', () => {
    const name = mcpToolName('a-very-long-server-name-for-testing', 'search_web', new Set());
    expect(name).toBe('mcp_a_very_long_server_n_search_web');
  });
});

describe('挑连哪些服务器', () => {
  const config: McpConfig = {
    servers: [
      { name: 'a', url: 'http://127.0.0.1:1/mcp', enabled: true },
      { name: 'b', url: 'http://127.0.0.1:2/mcp', enabled: false },
    ],
  };

  it('没点名只连打开的；没有配置就一台不连', () => {
    expect(selectMcpServers(config, undefined).map((server) => server.name)).toEqual(['a']);
    expect(selectMcpServers(undefined, undefined)).toEqual([]);
  });

  it('点名就只连点名的，关着的也连；点名点空就一台不连', () => {
    expect(selectMcpServers(config, ['b']).map((server) => server.name)).toEqual(['b']);
    expect(selectMcpServers(config, [])).toEqual([]);
  });

  it('点名的服务器配置里没有，直接报错；整份配置都没有时说清是没有配置', () => {
    expect(() => selectMcpServers(config, ['c'])).toThrow('没有「c」');
    expect(() => selectMcpServers(undefined, ['a'])).toThrow('没有可用的 MCP 配置');
  });

  it('同一台点两遍只连一次', () => {
    expect(selectMcpServers(config, ['a', 'b', 'a']).map((server) => server.name)).toEqual([
      'a',
      'b',
    ]);
  });

  it('Magpie 文件里的本机程序也算开着，--tools 点名 mcp:名字能接', () => {
    const withMagpie: McpConfig = {
      servers: [
        { name: 'closed', url: 'http://127.0.0.1:1/mcp', enabled: false },
        {
          name: 'memory',
          command: 'node',
          args: ['m.mjs', 'memory'],
          env: {},
          enabled: true,
          说明: 'Magpie 资源库',
        },
      ],
    };
    expect(selectMcpServers(withMagpie, undefined).map((server) => server.name)).toEqual([
      'memory',
    ]);
    expect(selectMcpServers(withMagpie, ['memory'])).toEqual([withMagpie.servers[1]]);
  });
});

describe('调用结果转成风的工具结果', () => {
  it('文字拼成一段，图片照带，资源和链接写成文字', () => {
    const result = toToolResult(
      {
        content: [
          { type: 'text', text: '第一段' },
          { type: 'image', data: 'aGk=', mimeType: 'image/png' },
          { type: 'resource', resource: { uri: 'file:///a.md', text: '资源正文' } },
          { type: 'resource', resource: { uri: 'file:///b.bin', blob: 'AAAA' } },
          { type: 'resource_link', uri: 'https://example.com/x', name: '说明' },
        ],
      },
      'srv',
      'tool',
    );
    expect(result.content).toEqual([
      {
        type: 'text',
        text: '第一段\n[file:///a.md]\n资源正文\n[file:///b.bin]（二进制内容，没带进对话）\n链接：https://example.com/x（说明）',
      },
      { type: 'image', data: 'aGk=', mimeType: 'image/png' },
    ]);
    expect(result.details).toEqual({ server: 'srv', tool: 'tool' });
    expect(result.isError).toBeUndefined();
  });

  it('只给了结构化结果时转成 JSON 文字，也原样放进 structuredContent；报错标记照传', () => {
    const result = toToolResult(
      { content: [], structuredContent: { n: 1 }, isError: true },
      's',
      't',
    );
    expect(result.content).toEqual([{ type: 'text', text: '{"n":1}' }]);
    expect(result.structuredContent).toEqual({ n: 1 });
    expect(result.isError).toBe(true);
  });

  it('什么都没返回时说一句，太长的截断并注明原文多长', () => {
    expect(toToolResult({}, 's', 't').content).toEqual([
      { type: 'text', text: '（工具没有返回内容）' },
    ]);
    const lines = Array.from({ length: 3000 }, (_, index) => `第 ${index} 行`).join('\n');
    const long = toToolResult({ content: [{ type: 'text', text: lines }] }, 's', 't');
    expect(long.details.truncated).toBe(true);
    const text = (long.content[0] as { text: string }).text;
    expect(text).toContain('结果太长');
    expect(text).toContain('原文共 3000 行');
    expect(text).not.toContain('第 2999 行');
  });
});

describe('图片的上限', () => {
  it('只回图片时不放空文字块；超过三张或太大的换成一句话', () => {
    const only = toToolResult(
      { content: [{ type: 'image', data: 'aGk=', mimeType: 'image/png' }] },
      's',
      't',
    );
    expect(only.content).toEqual([{ type: 'image', data: 'aGk=', mimeType: 'image/png' }]);

    const many = toToolResult(
      {
        content: [
          ...Array.from({ length: 4 }, () => ({
            type: 'image',
            data: 'aGk=',
            mimeType: 'image/png',
          })),
          { type: 'image', data: 'x'.repeat(5_000_001), mimeType: 'image/png' },
        ],
      },
      's',
      't',
    );
    expect(many.content.filter((part) => part.type === 'image')).toHaveLength(3);
    expect(JSON.stringify(many.content)).toContain('还有 2 张图没带进对话');
  });
});

describe('不规矩的服务器', () => {
  it('分页的工具列表翻到底；重名加序号；只回图片的结果没有空文字块', async () => {
    const fake = await startFakeMcpServer({ dirty: true, pageSize: 2 });
    cleanups.push(fake.close);
    const logs: string[] = [];
    const loaded = await loadMcpTools([{ name: 'fake', url: fake.url, enabled: true }], {
      log: (line) => logs.push(line),
    });
    cleanups.push(loaded.close);

    expect(fake.listCalls()).toBe(3);
    expect(loaded.servers[0]?.tools).toEqual([
      'mcp_fake_echo',
      'mcp_fake_broken_tool',
      'mcp_fake_echo_2',
      'mcp_fake_picture',
      'mcp_fake_slow',
    ]);
    expect(logs).toEqual([]);

    const picture = loaded.definitions.find((definition) => definition.name === 'mcp_fake_picture');
    const shot = await picture?.execute('p1', {}, undefined, undefined);
    expect(shot?.content.map((part) => part.type)).toEqual(['image']);
  });

  it('服务器给了参数不是对象的工具：官方 SDK 整页拒收，这台算没接上，记一行', async () => {
    const fake = await startFakeMcpServer({ badSchema: true });
    cleanups.push(fake.close);
    const logs: string[] = [];
    const loaded = await loadMcpTools([{ name: 'fake', url: fake.url, enabled: true }], {
      log: (line) => logs.push(line),
    });
    cleanups.push(loaded.close);

    expect(loaded.servers).toEqual([{ name: 'fake', connected: false, tools: [] }]);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain('MCP fake 列工具失败');
  });

  it('别的入口给来参数不是对象的工具，丢掉这一个并记一行，别的照接', async () => {
    const logs: string[] = [];
    const loaded = await loadMcpTools(
      [{ name: 'inj', url: 'http://127.0.0.1:1/mcp', enabled: true }],
      {
        log: (line) => logs.push(line),
        connect: () =>
          Promise.resolve({
            connected: true,
            listTools: () =>
              Promise.resolve([
                { name: 'ok', description: undefined, inputSchema: { type: 'object' } },
                { name: 'stringy', description: undefined, inputSchema: { type: 'string' } },
              ]),
            callTool: () => Promise.resolve({ content: [] }),
            close: () => Promise.resolve(),
          }),
      },
    );

    expect(loaded.servers[0]?.tools).toEqual(['mcp_inj_ok']);
    expect(logs).toEqual(['MCP inj 的工具 stringy 参数格式不是对象，没接']);
  });

  it('任务被掐断时等着的调用马上结束，回的是「被中断」，不是普通失败', async () => {
    const fake = await startFakeMcpServer({ dirty: true });
    cleanups.push(fake.close);
    const loaded = await loadMcpTools([{ name: 'fake', url: fake.url, enabled: true }], {
      log: () => undefined,
    });
    cleanups.push(loaded.close);
    const slow = loaded.definitions.find((definition) => definition.name === 'mcp_fake_slow');
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 100);
    const started = Date.now();
    const result = await slow?.execute('s1', {}, controller.signal, undefined);

    expect(Date.now() - started).toBeLessThan(5_000);
    expect(result?.isError).toBe(true);
    expect(JSON.stringify(result?.content)).toContain('被中断');
  });

  it('一台连接抛错不连累别的；关连接只关一次', async () => {
    const fake = await startFakeMcpServer();
    cleanups.push(fake.close);
    const logs: string[] = [];
    let closes = 0;
    const loaded = await loadMcpTools(
      [
        { name: 'boom', url: 'http://127.0.0.1:1/mcp', enabled: true },
        { name: 'fake', url: fake.url, enabled: true },
      ],
      {
        log: (line) => logs.push(line),
        connect: async (server, options) => {
          if (server.name === 'boom') throw new Error('炸了');
          const client = await connectMcpServerSafely(server, options);
          return {
            get connected() {
              return client.connected;
            },
            listTools: () => client.listTools(),
            callTool: (name, args, signal) => client.callTool(name, args, signal),
            close: async () => {
              closes += 1;
              await client.close();
            },
          };
        },
      },
    );

    expect(loaded.servers.map((server) => [server.name, server.connected])).toEqual([
      ['boom', false],
      ['fake', true],
    ]);
    expect(logs).toEqual(['MCP boom 连接失败：炸了']);
    await loaded.close();
    await loaded.close();
    expect(closes).toBe(1);
  });
});

describe('连官方 SDK 起的服务器', () => {
  it('列出工具，照包好的定义调用，结果转成风的工具结果', async () => {
    const fake = await startFakeMcpServer();
    cleanups.push(fake.close);
    const logs: string[] = [];
    const loaded = await loadMcpTools([{ name: 'fake', url: fake.url, enabled: true }], {
      log: (line) => logs.push(line),
    });
    cleanups.push(loaded.close);

    expect(loaded.servers).toEqual([
      { name: 'fake', connected: true, tools: ['mcp_fake_echo', 'mcp_fake_broken_tool'] },
    ]);
    const [echo, broken] = loaded.definitions;
    expect(echo.label).toBe('fake/echo');
    expect(echo.description).toContain('把 text 原样带回');
    expect(echo.parameters).toMatchObject({ type: 'object', required: ['text'] });

    const ok = await echo.execute('c1', { text: '你好' }, undefined, undefined);
    expect(ok.content).toEqual([{ type: 'text', text: 'echo:你好' }]);
    expect(ok.isError).toBeUndefined();
    const bad = await broken.execute('c2', {}, undefined, undefined);
    expect(bad.isError).toBe(true);
    expect(fake.calls).toEqual([
      { name: 'echo', args: { text: '你好' } },
      { name: 'broken.tool', args: {} },
    ]);
    expect(logs).toEqual([]);
  });

  it('连不上的服务器只记一行、不给工具，别的服务器照常接', async () => {
    const fake = await startFakeMcpServer();
    cleanups.push(fake.close);
    const logs: string[] = [];
    const loaded = await loadMcpTools(
      [
        { name: 'gone', url: await closedLocalUrl(), enabled: true },
        { name: 'fake', url: fake.url, enabled: true },
      ],
      { log: (line) => logs.push(line), timeoutMs: 2_000 },
    );
    cleanups.push(loaded.close);

    expect(loaded.servers.map((server) => [server.name, server.connected])).toEqual([
      ['gone', false],
      ['fake', true],
    ]);
    expect(loaded.definitions.map((definition) => definition.name)).toEqual([
      'mcp_fake_echo',
      'mcp_fake_broken_tool',
    ]);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain('gone');
  });
});

const settings: Settings = {
  模型: {
    服务: 'magpie',
    接口: 'anthropic-messages',
    地址: 'http://127.0.0.1:3425',
    模型名: 'group/group',
    密钥: 'test-key-not-real',
    上下文窗口: 200000,
    单次最多输出: 32000,
  },
  工具: { read: true },
};

function assistant(overrides: Partial<AssistantMessage> = {}): AssistantMessage {
  return {
    role: 'assistant',
    content: [{ type: 'text', text: '完成了。' }],
    api: 'anthropic-messages',
    provider: 'magpie',
    model: 'group/group',
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: 'stop',
    timestamp: Date.now(),
    ...overrides,
  };
}

function streamOf(final: AssistantMessage): AssistantMessageEventStream {
  const stream = createAssistantMessageEventStream();
  queueMicrotask(() => {
    stream.push({ type: 'start', partial: assistant({ content: [], stopReason: 'stop' }) });
    stream.push({ type: 'done', reason: 'stop', message: final });
  });
  return stream;
}

/** 工具声明挂在会话开头那条系统消息的 toolsAdded 上。 */
function declaredTools(messages: unknown[]): { name: string; description?: string }[] {
  const system = (messages as { role?: string; toolsAdded?: unknown }[]).find(
    (message) => message.role === 'system',
  );
  return Array.isArray(system?.toolsAdded)
    ? (system.toolsAdded as { name: string; description?: string }[])
    : [];
}

/** 第一次请求调一个工具，第二次收尾；记下每次请求带了哪些工具声明。 */
function scriptedStream(
  toolCall: { name: string; arguments: Record<string, unknown> },
  seenTools: string[][],
): StreamFn {
  let calls = 0;
  return (_model, context) => {
    calls += 1;
    seenTools.push(declaredTools(context.messages).map((tool) => tool.name));
    return streamOf(
      calls === 1
        ? assistant({
            stopReason: 'toolUse',
            content: [{ type: 'toolCall', id: 'tc-1', ...toolCall }] as AssistantMessage['content'],
          })
        : assistant({ content: [{ type: 'text', text: '已完成：工具回了结果。' }] }),
    );
  };
}

function sessionMessages(dir: string): Record<string, unknown>[] {
  const files = readdirSync(dir);
  expect(files).toHaveLength(1);
  return readFileSync(join(dir, files[0]), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

describe('cli 把 MCP 工具接进工具表', () => {
  it('classic 模式：MCP 工具和风自己的工具并列，模型直接调，结果进会话', async () => {
    const fake = await startFakeMcpServer();
    cleanups.push(fake.close);
    const sessionsDir = tempDir();
    const lines: string[] = [];
    const seenTools: string[][] = [];
    const code = await runCli(
      { task: '调一次 echo', mode: 'classic', cwd: tempDir() },
      {
        settings,
        mcpConfig: { servers: [{ name: 'fake', url: fake.url, enabled: true }] },
        streamFn: scriptedStream({ name: 'mcp_fake_echo', arguments: { text: '你好' } }, seenTools),
        sessionsDir,
        log: (line) => lines.push(line),
      },
    );

    expect(code).toBe(0);
    expect(seenTools[0]).toEqual(['read', 'mcp_fake_echo', 'mcp_fake_broken_tool']);
    expect(fake.calls).toEqual([{ name: 'echo', args: { text: '你好' } }]);
    const session = lines
      .map((line) => JSON.parse(line) as { type?: string; tools?: string[]; mcp?: unknown })
      .find((event) => event.type === 'session');
    expect(session?.tools).toEqual(['read', 'mcp_fake_echo', 'mcp_fake_broken_tool']);
    expect(session?.mcp).toEqual([
      { name: 'fake', connected: true, tools: ['mcp_fake_echo', 'mcp_fake_broken_tool'] },
    ]);
    const result = sessionMessages(sessionsDir).find(
      (message) => message.toolName === 'mcp_fake_echo',
    );
    expect(JSON.stringify(result?.content)).toContain('echo:你好');
  });

  it('ptc 模式：MCP 工具只在 run_code 里调，描述里有它的声明', async () => {
    const fake = await startFakeMcpServer();
    cleanups.push(fake.close);
    const sessionsDir = tempDir();
    const seenTools: string[][] = [];
    let description = '';
    const base = scriptedStream(
      {
        name: RUN_CODE_TOOL_NAME,
        arguments: {
          code: 'const r = await mcp_fake_echo({ text: "你好" });\ninspect(r.text);',
          description: '调 echo',
        },
      },
      seenTools,
    );
    const streamFn: StreamFn = (model, context, options) => {
      description ||=
        declaredTools(context.messages).find((tool) => tool.name === RUN_CODE_TOOL_NAME)
          ?.description ?? '';
      return base(model, context, options);
    };
    const code = await runCli(
      { task: '在程序里调 echo', mode: 'ptc', cwd: tempDir() },
      {
        settings,
        mcpConfig: { servers: [{ name: 'fake', url: fake.url, enabled: true }] },
        streamFn,
        ptcRuntime: createFakeRuntime(),
        sessionsDir,
        log: () => undefined,
      },
    );

    expect(code).toBe(0);
    expect(seenTools[0]).toEqual([RUN_CODE_TOOL_NAME]);
    expect(description).toContain('declare function mcp_fake_echo(');
    expect(fake.calls).toEqual([{ name: 'echo', args: { text: '你好' } }]);
    const result = sessionMessages(sessionsDir).find(
      (message) => message.toolName === RUN_CODE_TOOL_NAME,
    );
    expect(JSON.stringify(result?.content)).toContain('echo:你好');
  });

  it('--tools 点名时只接点名的服务器；没点 mcp: 就一台不接', async () => {
    const fake = await startFakeMcpServer();
    cleanups.push(fake.close);
    const mcpConfig: McpConfig = { servers: [{ name: 'fake', url: fake.url, enabled: false }] };
    const seenWith: string[][] = [];
    expect(
      await runCli(
        { task: '点名接', mode: 'classic', tools: 'read,mcp:fake', cwd: tempDir() },
        {
          settings,
          mcpConfig,
          streamFn: scriptedStream({ name: 'read', arguments: { path: '.' } }, seenWith),
          sessionsDir: tempDir(),
          log: () => undefined,
        },
      ),
    ).toBe(0);
    expect(seenWith[0]).toEqual(['read', 'mcp_fake_echo', 'mcp_fake_broken_tool']);

    const seenWithout: string[][] = [];
    expect(
      await runCli(
        { task: '不接', mode: 'classic', tools: 'read', cwd: tempDir() },
        {
          settings,
          mcpConfig: { servers: [{ name: 'fake', url: fake.url, enabled: true }] },
          streamFn: scriptedStream({ name: 'read', arguments: { path: '.' } }, seenWithout),
          sessionsDir: tempDir(),
          log: () => undefined,
        },
      ),
    ).toBe(0);
    expect(seenWithout[0]).toEqual(['read']);
  });

  it('--tools 里写了 mcp: 却没写服务器名就报错', async () => {
    await expect(
      runCli(
        { task: '空名', mode: 'classic', tools: 'read,mcp:', cwd: tempDir() },
        { settings, mcpConfig: { servers: [] }, sessionsDir: tempDir(), log: () => undefined },
      ),
    ).rejects.toThrow('后面要写服务器名');
  });

  it('点名的服务器不在配置里就报错，不建会话', async () => {
    const sessionsDir = tempDir();
    await expect(
      runCli(
        { task: '点错名', mode: 'classic', tools: 'mcp:nope', cwd: tempDir() },
        { settings, mcpConfig: { servers: [] }, sessionsDir, log: () => undefined },
      ),
    ).rejects.toThrow('没有「nope」');
    expect(readdirSync(sessionsDir)).toEqual([]);
  });
});
