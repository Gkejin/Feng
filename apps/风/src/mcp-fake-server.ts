// 只给测试用的 MCP 服务器：用官方 SDK 的服务端起在本机随机端口，不注册进正式入口。
// 默认两个工具：echo 把 text 原样带回；broken.tool 总是报错（名字里带点，顺带测改名）。
// dirty 打开时再给几种不规矩的：重名的 echo、只回图片的 picture、等到被掐断的 slow。
// badSchema 打开时多给一个参数不是对象的 stringy：官方 SDK 收列表时会整页拒掉，用来测那台服务器整台接不上。
// pageSize 给了就按页返回工具列表，带 nextCursor。
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

export interface FakeMcpServer {
  url: string;
  /** 收到的每次工具调用，按先后。 */
  calls: { name: string; args: unknown }[];
  /** tools/list 被调了几次（分页时每页一次）。 */
  listCalls: () => number;
  close: () => Promise<void>;
}

export interface FakeMcpOptions {
  dirty?: boolean;
  badSchema?: boolean;
  pageSize?: number;
}

/** 1×1 的透明 PNG。 */
const TINY_PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

export async function startFakeMcpServer(options: FakeMcpOptions = {}): Promise<FakeMcpServer> {
  const calls: { name: string; args: unknown }[] = [];
  let lists = 0;
  const tools: {
    name: string;
    description: string;
    inputSchema: Record<string, unknown>;
  }[] = [
    {
      name: 'echo',
      description: '把 text 原样带回',
      inputSchema: {
        type: 'object',
        properties: { text: { type: 'string', description: '要带回的字' } },
        required: ['text'],
      },
    },
    {
      name: 'broken.tool',
      description: '总是报错',
      inputSchema: { type: 'object', properties: {} },
    },
  ];
  if (options.dirty === true) {
    tools.push(
      { name: 'echo', description: '重名的 echo', inputSchema: { type: 'object' } },
      { name: 'picture', description: '只回一张图', inputSchema: { type: 'object' } },
      { name: 'slow', description: '一直等到被掐断', inputSchema: { type: 'object' } },
    );
  }
  if (options.badSchema === true) {
    tools.push({ name: 'stringy', description: '参数不是对象', inputSchema: { type: 'string' } });
  }
  const mcp = new Server({ name: 'fake', version: '1.0.0' }, { capabilities: { tools: {} } });
  mcp.setRequestHandler(ListToolsRequestSchema, (request) => {
    lists += 1;
    if (options.pageSize === undefined) return { tools };
    const start = Number(request.params?.cursor ?? 0);
    const end = start + options.pageSize;
    return {
      tools: tools.slice(start, end),
      ...(end < tools.length ? { nextCursor: String(end) } : {}),
    };
  });
  mcp.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    const args = request.params.arguments ?? {};
    calls.push({ name: request.params.name, args });
    if (request.params.name === 'echo') {
      return { content: [{ type: 'text', text: `echo:${String(args.text)}` }] };
    }
    if (request.params.name === 'picture') {
      return { content: [{ type: 'image', data: TINY_PNG, mimeType: 'image/png' }] };
    }
    if (request.params.name === 'slow') {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 10_000);
        extra.signal.addEventListener('abort', () => {
          clearTimeout(timer);
          resolve();
        });
      });
      return { content: [{ type: 'text', text: '等完了' }] };
    }
    return { content: [{ type: 'text', text: '坏了' }], isError: true };
  });
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: () => randomUUID() });
  await mcp.connect(transport);
  const http = createServer((req, res) => {
    void transport.handleRequest(req, res);
  });
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
  const address = http.address();
  if (address === null || typeof address === 'string') throw new Error('假 MCP 服务器没拿到端口');
  return {
    url: `http://127.0.0.1:${address.port}/mcp`,
    calls,
    listCalls: () => lists,
    close: async (): Promise<void> => {
      await mcp.close();
      http.closeAllConnections();
      await new Promise<void>((resolve, reject) =>
        http.close((error) => (error ? reject(error) : resolve())),
      );
    },
  };
}

/** 一个肯定连不上的本机地址：先占一个端口再放掉。 */
export async function closedLocalUrl(): Promise<string> {
  const http = createServer();
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
  const address = http.address();
  if (address === null || typeof address === 'string') throw new Error('没拿到端口');
  await new Promise<void>((resolve) => http.close(() => resolve()));
  return `http://127.0.0.1:${address.port}/mcp`;
}
