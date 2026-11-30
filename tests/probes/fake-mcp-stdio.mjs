/* global process */
// 只给测试用的 MCP 服务器：经标准输入输出说话，像派活交给风的那台一样被当成本机程序起。
// 一个工具 whoami：把 FAKE_MCP_ROLE 环境变量和收到的 text 一起带回，用来核对环境变量带没带到。
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

const server = new Server(
  { name: 'fake-stdio', version: '0.0.0' },
  { capabilities: { tools: {} } },
);

server.setRequestHandler(ListToolsRequestSchema, () => ({
  tools: [
    {
      name: 'whoami',
      description: '带回环境变量 FAKE_MCP_ROLE 和收到的 text',
      inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
    },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, (request) => ({
  content: [
    {
      type: 'text',
      text: `${process.env['FAKE_MCP_ROLE'] ?? '没带'}:${String(request.params.arguments?.['text'] ?? '')}`,
    },
  ],
}));

await server.connect(new StdioServerTransport());
