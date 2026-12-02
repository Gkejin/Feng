import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

const ASK_DESCRIPTION =
  '把一道题交给用户自己订阅的网页版额度，site 选站：gemini（默认，gemini.google.com，适合长对话、深度研究、写报告）或 search（google.com 搜索页的 AI 模式，适合要实时网页的快问快答，回答带引用链接）。风经谷歌 Chrome 里的风扩展填提示词、点发送、等写完。要深度研究报告时 deepResearch 填 true（只对 gemini 有效，要十几分钟到几十分钟）。立刻返回编号，过几分钟用 gemini_result 取；默认最多同时跑 3 件（启动连接器时用 --max-tabs 或 MAX_TABS 改），排不上的排队；提示限流时自动退回一次只跑一件。用户没登录或页面出错会在结果里说原因，别反复重交。';
const RESULT_DESCRIPTION =
  '按 gemini_ask 给的编号取结果：status 是 queued（排队）、running（在写）、done（answer 是回答全文，links 是引用链接）或 failed（error 是原因）。还没好就过几分钟再取，不要连着刷。';

export const TOOLS = [
  {
    name: 'gemini_ask',
    title: '交给 Gemini',
    description: ASK_DESCRIPTION,
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: '要问的完整提示词' },
        site: {
          type: 'string',
          enum: ['gemini', 'search'],
          description:
            '选站：gemini 是 Gemini 网页版（默认，适合长对话和深度研究）；search 是谷歌搜索的 AI 模式（适合要实时网页的快问快答，回答带引用链接）。',
        },
        deepResearch: {
          type: 'boolean',
          description: '要不要开深度研究，默认不开；只对 gemini 有效',
        },
      },
      required: ['prompt'],
    },
  },
  {
    name: 'gemini_result',
    title: '取 Gemini 的回答',
    description: RESULT_DESCRIPTION,
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: 'gemini_ask 返回的编号' } },
      required: ['id'],
    },
  },
];

function asRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value : {};
}

function textResult(value, isError = false) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return { content: [{ type: 'text', text }], ...(isError ? { isError: true } : {}) };
}

export function createMcpServer(bridge) {
  const server = new Server(
    { name: 'gemini-connector', version: '1.0.0' },
    { capabilities: { tools: {} } },
  );
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const name = request.params.name;
    const args = asRecord(request.params.arguments);
    if (name === 'gemini_ask') {
      const prompt = args.prompt;
      if (typeof prompt !== 'string' || prompt === '') return textResult('prompt 不能为空', true);
      return textResult(
        bridge.ask(
          prompt,
          args.deepResearch === true,
          typeof args.site === 'string' ? args.site : undefined,
        ),
      );
    }
    if (name === 'gemini_result') {
      const id = args.id;
      if (typeof id !== 'string' || id === '') return textResult('id 不能为空', true);
      return textResult(bridge.result(id));
    }
    return textResult('不认识的工具：' + String(name), true);
  });
  return server;
}

export async function startStdio(bridge) {
  const server = createMcpServer(bridge);
  await server.connect(new StdioServerTransport());
  return server;
}
