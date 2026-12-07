// MCP 客户端单测：配置默认全关；本地假服务器走完握手、列工具、调工具。
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  connectMcpServer,
  connectMcpServerSafely,
  enabledServers,
  loadMcpConfig,
  parseMcpServersEnv,
  type McpClient,
  type McpServerConfig,
} from './mcp-client.ts';

interface FakeState {
  methods: string[];
  protocolVersions: string[];
  sessionIds: string[];
}

interface FakeRequest {
  id?: number | string;
  method: string;
  params?: { arguments?: { text?: unknown } };
}

async function startFakeMcpServer(): Promise<{
  url: string;
  state: FakeState;
  close: () => Promise<void>;
}> {
  const state: FakeState = { methods: [], protocolVersions: [], sessionIds: [] };
  const server: Server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk: Buffer) => {
      body += chunk.toString('utf8');
    });
    req.on('end', () => {
      if (req.method === 'GET') {
        res.statusCode = 405;
        res.end();
        return;
      }
      state.protocolVersions.push(String(req.headers['mcp-protocol-version'] ?? ''));
      state.sessionIds.push(String(req.headers['mcp-session-id'] ?? ''));
      if (req.method === 'DELETE') {
        state.methods.push('DELETE');
        res.statusCode = 204;
        res.end();
        return;
      }
      const message = JSON.parse(body) as FakeRequest;
      state.methods.push(message.method);
      res.setHeader('content-type', 'application/json');
      if (message.method === 'initialize') {
        res.setHeader('mcp-session-id', 'fake-session-1');
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: message.id,
            result: {
              protocolVersion: '2025-06-18',
              capabilities: { tools: {} },
              serverInfo: { name: 'fake-mcp', version: '1.0.0' },
            },
          }),
        );
        return;
      }
      if (message.method === 'notifications/initialized') {
        res.statusCode = 202;
        res.end();
        return;
      }
      if (message.method === 'tools/list') {
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: message.id,
            result: {
              tools: [
                {
                  name: 'echo',
                  description: '回显文本',
                  inputSchema: {
                    type: 'object',
                    properties: { text: { type: 'string' } },
                    required: ['text'],
                  },
                },
              ],
            },
          }),
        );
        return;
      }
      if (message.method === 'tools/call') {
        const rawText = message.params?.arguments?.text;
        const text = typeof rawText === 'string' ? rawText : '';
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: message.id,
            result: { content: [{ type: 'text', text: `echo:${text}` }], isError: false },
          }),
        );
        return;
      }
      res.statusCode = 404;
      res.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('假服务器没有拿到端口');
  return {
    url: `http://127.0.0.1:${address.port}/mcp`,
    state,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
  };
}

type BrokenKind = 'silent' | 'error' | 'drop';

async function startBrokenMcpServer(kind: BrokenKind): Promise<{
  url: string;
  close: () => Promise<void>;
}> {
  const server: Server = createServer((req, res) => {
    if (req.method === 'GET') {
      res.statusCode = 405;
      res.end();
      return;
    }
    let body = '';
    req.on('data', (chunk: Buffer) => {
      body += chunk.toString('utf8');
    });
    req.on('end', () => {
      if (kind === 'silent') return;
      if (kind === 'error') {
        res.statusCode = 500;
        res.end('boom');
        return;
      }
      const message = JSON.parse(body) as FakeRequest;
      if (message.method === 'initialize') {
        res.setHeader('content-type', 'application/json');
        res.setHeader('mcp-session-id', 'broken-session');
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: message.id,
            result: {
              protocolVersion: '2025-06-18',
              capabilities: { tools: {} },
              serverInfo: { name: 'broken', version: '1.0.0' },
            },
          }),
        );
        return;
      }
      if (message.method === 'notifications/initialized') {
        res.statusCode = 202;
        res.end();
        return;
      }
      if (message.method === 'tools/list') {
        res.setHeader('content-type', 'application/json');
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: message.id,
            result: {
              tools: [
                {
                  name: 'echo',
                  description: '回显文本',
                  inputSchema: {
                    type: 'object',
                    properties: { text: { type: 'string' } },
                    required: ['text'],
                  },
                },
              ],
            },
          }),
        );
        return;
      }
      if (message.method === 'tools/call') {
        // 列工具已经成功，调用中途断开，用来验失败后不再报「已连上」。
        req.socket.destroy();
        return;
      }
      req.socket.destroy();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('假服务器没有拿到端口');
  return {
    url: `http://127.0.0.1:${address.port}/mcp`,
    close: () => {
      server.closeAllConnections();
      return new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    },
  };
}

async function runFengTask(client: McpClient): Promise<string> {
  const tools = await client.listTools();
  const result = await client.callTool('echo', { text: '任务' });
  return `完成，工具 ${tools.length} 个，结果 ${JSON.stringify(result)}`;
}

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});

describe('MCP 配置', () => {
  it('随包配置列五个端点，默认全关且没有密钥字段', () => {
    const config = loadMcpConfig();
    expect(config.servers).toHaveLength(5);
    expect(config.servers.map((server) => server.name)).toEqual([
      'magpie-web-search',
      'magpie-vision',
      'magpie-image',
      'magpie-hub',
      'deepwiki',
    ]);
    expect(config.servers.every((server) => server.enabled === false)).toBe(true);
    expect(
      config.servers.some((server) => 'apiKey' in server || 'token' in server || 'key' in server),
    ).toBe(false);
    expect(config.servers[4]).toMatchObject({ url: 'https://mcp.deepwiki.com/mcp' });
  });

  it('只挑出打开的服务器', () => {
    const config = loadMcpConfig();
    const enabled = enabledServers({
      servers: [{ ...config.servers[0], enabled: true }, config.servers[1]],
    });
    expect(enabled.map((server) => server.name)).toEqual(['magpie-web-search']);
  });

  it('配置结构不合法直接报错', () => {
    const dirPath = mkdtempSync(join(tmpdir(), 'feng-mcp-config-'));
    const filePath = join(dirPath, 'bad.json');
    writeFileSync(
      filePath,
      JSON.stringify({ servers: [{ name: 'x', url: 'not-a-url', enabled: false }] }),
      'utf8',
    );
    cleanup.push(() => {
      rmSync(dirPath, { recursive: true, force: true });
    });
    expect(() => loadMcpConfig(filePath)).toThrow();

    const badUrlPath = join(dirPath, 'bad-url.json');
    writeFileSync(
      badUrlPath,
      JSON.stringify({ servers: [{ name: 'x', url: 'http://', enabled: false }] }),
      'utf8',
    );
    expect(() => loadMcpConfig(badUrlPath)).toThrow('url 不对');
  });

  it('密钥藏在下一层字段或网址参数里也报错', () => {
    const dirPath = mkdtempSync(join(tmpdir(), 'feng-mcp-config-'));
    cleanup.push(() => {
      rmSync(dirPath, { recursive: true, force: true });
    });
    const write = (entry: Record<string, unknown>): string => {
      const filePath = join(dirPath, `${Object.keys(entry).length}-${Date.now()}.json`);
      writeFileSync(filePath, JSON.stringify({ servers: [entry] }), 'utf8');
      return filePath;
    };
    const base = { name: 'x', url: 'https://example.com/mcp', enabled: true };
    expect(() =>
      loadMcpConfig(write({ ...base, headers: { Authorization: 'Bearer 假的' } })),
    ).toThrow('Authorization');
    expect(() =>
      loadMcpConfig(write({ ...base, url: 'https://example.com/mcp?token=假的' })),
    ).toThrow('token');
    expect(loadMcpConfig(write(base)).servers).toHaveLength(1);
  });
});

describe('Magpie 写的 MCP 文件', () => {
  const writePair = (
    primary: unknown,
    magpie: string | undefined,
  ): { primaryPath: string; magpiePath: string; logs: string[] } => {
    const dirPath = mkdtempSync(join(tmpdir(), 'feng-magpie-mcp-'));
    cleanup.push(() => rmSync(dirPath, { recursive: true, force: true }));
    const primaryPath = join(dirPath, 'MCP服务器.json');
    const magpiePath = join(dirPath, 'Magpie的MCP.json');
    writeFileSync(primaryPath, JSON.stringify(primary), 'utf8');
    if (magpie !== undefined) writeFileSync(magpiePath, magpie, 'utf8');
    return { primaryPath, magpiePath, logs: [] as string[] };
  };

  it('网址型（http 和只有 url）都转成开着的服务器，说明写 Magpie 资源库', () => {
    const { primaryPath, magpiePath, logs } = writePair(
      { servers: [] },
      JSON.stringify({
        mcpServers: {
          deepwiki: { type: 'http', url: 'https://mcp.deepwiki.com/mcp' },
          web: { url: 'http://127.0.0.1:3425/mcp/magpie/web-search' },
        },
      }),
    );
    const config = loadMcpConfig(primaryPath, magpiePath, (line) => logs.push(line));
    expect(config.servers).toEqual([
      {
        name: 'deepwiki',
        url: 'https://mcp.deepwiki.com/mcp',
        enabled: true,
        说明: 'Magpie 资源库',
      },
      {
        name: 'web',
        url: 'http://127.0.0.1:3425/mcp/magpie/web-search',
        enabled: true,
        说明: 'Magpie 资源库',
      },
    ]);
    expect(logs).toEqual([]);
  });

  it('命令型转成走标准输入输出的本机程序，参数与环境变量照带', () => {
    const { primaryPath, magpiePath, logs } = writePair(
      { servers: [] },
      JSON.stringify({
        mcpServers: {
          memory: {
            command: 'node',
            args: ['m.mjs', 'memory'],
            env: { ROLE: 'reader', PORT: 52134 },
          },
        },
      }),
    );
    const config = loadMcpConfig(primaryPath, magpiePath, (line) => logs.push(line));
    expect(config.servers).toEqual([
      {
        name: 'memory',
        command: 'node',
        args: ['m.mjs', 'memory'],
        env: { ROLE: 'reader', PORT: '52134' },
        enabled: true,
        说明: 'Magpie 资源库',
      },
    ]);
    expect(logs).toEqual([]);
  });

  it('sse 那条跳过并记一行原因，别的照接', () => {
    const { primaryPath, magpiePath, logs } = writePair(
      { servers: [] },
      JSON.stringify({
        mcpServers: {
          stream: { type: 'sse', url: 'http://127.0.0.1:3425/sse' },
          web: { type: 'http', url: 'http://127.0.0.1:3425/mcp' },
        },
      }),
    );
    const config = loadMcpConfig(primaryPath, magpiePath, (line) => logs.push(line));
    expect(config.servers.map((server) => server.name)).toEqual(['web']);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain('sse');
    expect(logs[0]).toContain('stream');
  });

  it('一台 url 写坏了只跳过那台，日志一行，其余照接', () => {
    const { primaryPath, magpiePath, logs } = writePair(
      { servers: [] },
      JSON.stringify({
        mcpServers: {
          bad: { type: 'http', url: 'http://' },
          good: { type: 'http', url: 'http://127.0.0.1:3425/mcp' },
        },
      }),
    );
    const config = loadMcpConfig(primaryPath, magpiePath, (line) => logs.push(line));
    expect(config.servers).toEqual([
      {
        name: 'good',
        url: 'http://127.0.0.1:3425/mcp',
        enabled: true,
        说明: 'Magpie 资源库',
      },
    ]);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain('bad');
    expect(logs[0]).toContain('url 不对');
  });

  it('文件不在或读坏了都不影响原配置，坏文件只记一行', () => {
    const primary = { servers: [{ name: 'a', url: 'https://example.com/mcp', enabled: false }] };
    const missing = writePair(primary, undefined);
    expect(
      loadMcpConfig(missing.primaryPath, missing.magpiePath, (line) => missing.logs.push(line))
        .servers,
    ).toEqual(primary.servers);
    expect(missing.logs).toEqual([]);

    const broken = writePair(primary, '{坏掉的 json');
    expect(
      loadMcpConfig(broken.primaryPath, broken.magpiePath, (line) => broken.logs.push(line))
        .servers,
    ).toEqual(primary.servers);
    expect(broken.logs).toHaveLength(1);
    expect(broken.logs[0]).toContain('读不了');
  });

  it('和 MCP服务器.json 重名时用 MCP服务器.json 那份', () => {
    const primary = {
      servers: [{ name: 'deepwiki', url: 'https://old.example.com/mcp', enabled: false }],
    };
    const { primaryPath, magpiePath, logs } = writePair(
      primary,
      JSON.stringify({
        mcpServers: { deepwiki: { type: 'http', url: 'https://new.example.com/mcp' } },
      }),
    );
    const config = loadMcpConfig(primaryPath, magpiePath, (line) => logs.push(line));
    expect(config.servers).toHaveLength(1);
    expect(config.servers[0]).toEqual(primary.servers[0]);
    expect(logs).toEqual([]);
  });

  it('带密钥字段的跳过并记一行，不把值写进日志', () => {
    const { primaryPath, magpiePath, logs } = writePair(
      { servers: [] },
      JSON.stringify({
        mcpServers: {
          good: { type: 'http', url: 'http://127.0.0.1:3425/mcp' },
          badEnv: { command: 'node', env: { API_KEY: '绝不能出现的值' } },
          auth: { command: 'node', env: { Authorization: 'Bearer 绝不能出现的值' } },
          badUrl: { type: 'http', url: 'http://127.0.0.1:3425/mcp?token=绝不能出现的值' },
        },
      }),
    );
    const config = loadMcpConfig(primaryPath, magpiePath, (line) => logs.push(line));
    expect(config.servers.map((server) => server.name)).toEqual(['good']);
    expect(logs).toHaveLength(3);
    expect(logs.every((line) => line.includes('密钥'))).toBe(true);
    expect(logs.join('\n')).not.toContain('绝不能出现的值');
  });
});

describe('MCP 客户端', () => {
  it('连上假服务器后列出工具并调用工具', async () => {
    const fake = await startFakeMcpServer();
    cleanup.push(fake.close);
    const server: McpServerConfig = { name: 'fake', url: fake.url, enabled: true };
    const client = await connectMcpServer(server);
    cleanup.push(() => client.close());

    const tools = await client.listTools();
    expect(tools.map((tool) => tool.name)).toEqual(['echo']);

    const result = (await client.callTool('echo', { text: '你好' })) as {
      content: { text: string }[];
    };
    expect(result.content[0]?.text).toBe('echo:你好');
    expect(fake.state.methods).toContain('initialize');
    expect(fake.state.methods).toContain('notifications/initialized');
    expect(fake.state.methods).toContain('tools/list');
    expect(fake.state.methods).toContain('tools/call');
    expect(fake.state.protocolVersions).toContain('2025-06-18');
    expect(fake.state.sessionIds).toContain('fake-session-1');
  });

  it('close 可以重复调用而不报错', async () => {
    const fake = await startFakeMcpServer();
    cleanup.push(fake.close);
    const client = await connectMcpServer({ name: 'fake', url: fake.url, enabled: true });
    await client.close();
    await expect(client.close()).resolves.toBeUndefined();
  });

  it('派活交来的本机程序：起起来、列工具、调工具，这一台自己的环境变量带到了', async () => {
    const client = await connectMcpServer({
      name: 'tasks',
      command: process.execPath,
      args: [fileURLToPath(new URL('../../../tests/probes/fake-mcp-stdio.mjs', import.meta.url))],
      env: { FAKE_MCP_ROLE: 'executor' },
      enabled: true,
    });
    cleanup.push(() => client.close());
    expect((await client.listTools()).map((tool) => tool.name)).toEqual(['whoami']);
    const result = (await client.callTool('whoami', { text: '在吗' })) as {
      content: { text: string }[];
    };
    expect(result.content[0]?.text).toBe('executor:在吗');
  });
});

describe('派活交来的服务器清单（FENG_MCP_SERVERS）', () => {
  it('本机程序和网址两种都认，环境变量写成对象或 ACP 的名值对都行', () => {
    expect(
      parseMcpServersEnv(
        JSON.stringify([
          { name: 'tasks', command: 'node', args: ['server.mjs', 3], env: { PORT: 52134 } },
          { name: 'pairs', command: 'node', env: [{ name: 'ROLE', value: 'x' }] },
          { name: 'web', url: 'http://127.0.0.1:3425/mcp' },
        ]),
      ),
    ).toEqual([
      {
        name: 'tasks',
        command: 'node',
        args: ['server.mjs', '3'],
        env: { PORT: '52134' },
        enabled: true,
      },
      { name: 'pairs', command: 'node', args: [], env: { ROLE: 'x' }, enabled: true },
      { name: 'web', url: 'http://127.0.0.1:3425/mcp', enabled: true },
    ]);
  });

  it('没给或是空的就是没有', () => {
    expect(parseMcpServersEnv(undefined)).toEqual([]);
    expect(parseMcpServersEnv('  ')).toEqual([]);
  });

  it('格式不对直接报错：不是数组、缺名字、既没网址也没命令、重名', () => {
    expect(() => parseMcpServersEnv('{}')).toThrow('要是一个数组');
    expect(() => parseMcpServersEnv('[{"command":"node"}]')).toThrow('name 不对');
    expect(() => parseMcpServersEnv('[{"name":"a"}]')).toThrow('既没有 url 也没有 command');
    expect(() => parseMcpServersEnv('[{"name":"a","url":"ftp://x"}]')).toThrow('url 不对');
    expect(() =>
      parseMcpServersEnv('[{"name":"a","command":"x"},{"name":"a","command":"y"}]'),
    ).toThrow('不能重复');
  });
});

describe('MCP 容错', () => {
  it('服务器不响应时任务照常跑完，日志只记一行', async () => {
    const fake = await startBrokenMcpServer('silent');
    cleanup.push(fake.close);
    const logs: string[] = [];
    const client = await connectMcpServerSafely(
      { name: 'silent-server', url: fake.url, enabled: true },
      { timeoutMs: 300, log: (line) => logs.push(line) },
    );
    cleanup.push(() => client.close());

    const outcome = await runFengTask(client);

    expect(outcome).toContain('完成');
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain('silent-server');
    expect(logs[0]).not.toContain('\n');
  });

  it('服务器返回错误时任务照常跑完，日志只记一行', async () => {
    const fake = await startBrokenMcpServer('error');
    cleanup.push(fake.close);
    const logs: string[] = [];
    const client = await connectMcpServerSafely(
      { name: 'error-server', url: fake.url, enabled: true },
      { timeoutMs: 300, log: (line) => logs.push(line) },
    );
    cleanup.push(() => client.close());

    const outcome = await runFengTask(client);

    expect(outcome).toContain('完成');
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain('error-server');
    expect(logs[0]).not.toContain('\n');
  });

  it('调用中途断开时任务照常跑完，日志逐行记录', async () => {
    const fake = await startBrokenMcpServer('drop');
    cleanup.push(fake.close);
    const logs: string[] = [];
    const client = await connectMcpServerSafely(
      { name: 'drop-server', url: fake.url, enabled: true },
      { timeoutMs: 300, log: (line) => logs.push(line) },
    );
    cleanup.push(() => client.close());

    const outcome = await runFengTask(client);

    expect(outcome).toContain('完成');
    expect(client.connected).toBe(false);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain('drop-server');
    expect(logs.every((line) => !line.includes('\n'))).toBe(true);
  });
});
