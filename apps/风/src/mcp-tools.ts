// 把 MCP 服务器的工具接成风自己的工具：名字带服务器前缀，参数用服务器给的 JSON Schema，结果转成风的工具结果。
// 连不上、超时、中途断开都由 mcp-client 关在里面，这里只管装配，任务照常跑完。
import { createHash } from 'node:crypto';
import type { JsonValue } from '@earendil-works/pi-ai';
import type { AgentToolResult } from '@feng/agent-core';
import type { TSchema } from 'typebox';
import {
  connectMcpServerSafely,
  enabledServers,
  type McpClient,
  type McpClientOptions,
  type McpConfig,
  type McpServerConfig,
} from './mcp-client.ts';
import {
  DEFAULT_MAX_BYTES,
  DEFAULT_MAX_LINES,
  formatSize,
  truncateHead,
} from './tools/truncate.ts';
import type { ToolDefinition } from './tools/types.ts';

/** --tools 里写 `mcp:服务器名` 点名要连的服务器。 */
export const MCP_TOOLS_ARG_PREFIX = 'mcp:';

/** 接进来的工具名都以它开头，和风自己的工具分得开。 */
export const MCP_TOOL_NAME_PREFIX = 'mcp_';

/**
 * 工具名的两条硬约束：ptc 模式把工具按名字绑成程序里的全局函数，名字得是合法标识符；
 * 各家接口只认字母、数字、下划线，长度也有上限（OpenAI、Anthropic 都是 64）。
 * 服务器名那段最多占 20 个字，给工具名留出地方：同一台的几个工具靠工具名分开，不能被截成只剩 _2、_3。
 */
const MAX_TOOL_NAME_LENGTH = 64;
const MAX_SERVER_PART = 20;

/**
 * 一台服务器最多接多少个工具、一条说明最多多长：工具表每次请求都要带，一台服务器给几百个工具、
 * 说明一条几千字，请求体和额度就失控了。超出的丢掉或截断，并记一行。
 */
export const MAX_TOOLS_PER_SERVER = 64;
export const MAX_DESCRIPTION_CHARS = 2_000;

/** 一次结果最多带几张图、一张图的 base64 最长多少：各家接口单张图限 5MB，几张大图就能把请求撑爆。 */
export const MAX_IMAGES_PER_RESULT = 3;
export const MAX_IMAGE_BASE64_CHARS = 5_000_000;

/** 收尾关连接最多等多久；服务器卡住时不拖着整个进程退出。 */
const CLOSE_TIMEOUT_MS = 3_000;

export interface McpToolDetails {
  server: string;
  tool: string;
  truncated?: boolean;
}

export interface McpServerSummary {
  name: string;
  connected: boolean;
  tools: string[];
}

export interface LoadedMcpTools {
  definitions: ToolDefinition<TSchema, McpToolDetails>[];
  servers: McpServerSummary[];
  close: () => Promise<void>;
}

export interface LoadMcpToolsOptions extends McpClientOptions {
  /** 换掉真连接，测试里注入；不给就用 connectMcpServerSafely。 */
  connect?: (server: McpServerConfig, options: McpClientOptions) => Promise<McpClient>;
  /** 已经被占的工具名（风自己的工具），接进来的名字避开它们。 */
  reservedNames?: Iterable<string>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 只留字母、数字、下划线；别的字符（连字符、点）换成下划线。整段都不是字母数字的（比如纯中文名），
 * 用原名的短哈希，免得几台中文服务器的工具全塌成同一个名字。
 */
function namePart(text: string, maxLength: number): string {
  const cleaned = text.replace(/[^A-Za-z0-9_]+/g, '_').replace(/^_+|_+$/g, '');
  const part =
    cleaned.length > 0
      ? cleaned
      : `h${createHash('sha256').update(text).digest('hex').slice(0, 8)}`;
  return part.slice(0, maxLength);
}

/** `mcp_服务器_工具`，服务器那段最多 20 个字，总长不过 64，撞名的末尾加 _2、_3。 */
export function mcpToolName(server: string, tool: string, taken: Set<string>): string {
  const head = `${MCP_TOOL_NAME_PREFIX}${namePart(server, MAX_SERVER_PART)}_`;
  const base = `${head}${namePart(tool, MAX_TOOL_NAME_LENGTH - head.length)}`;
  let name = base;
  for (let n = 2; taken.has(name); n++) {
    const suffix = `_${n}`;
    name = `${base.slice(0, MAX_TOOL_NAME_LENGTH - suffix.length)}${suffix}`;
  }
  taken.add(name);
  return name;
}

/**
 * 没点名（没给 --tools）就连配置里打开的；点名了就只连点名的，开没开都连，和 --tools 盖过设置里的工具开关一个道理。
 * 同一台写两遍只连一次。点名的服务器配置里没有，直接报错，免得以为接上了。
 */
export function selectMcpServers(
  config: McpConfig | undefined,
  requested: string[] | undefined,
): McpServerConfig[] {
  if (requested === undefined) return config === undefined ? [] : enabledServers(config);
  const unique = [...new Set(requested)];
  if (config === undefined && unique.length > 0) {
    throw new Error(
      `没有可用的 MCP 配置（MCP服务器.json 和 Magpie的MCP.json 都不在或读不了），点名的「${unique.join('」「')}」接不上`,
    );
  }
  const byName = new Map((config?.servers ?? []).map((server) => [server.name, server]));
  return unique.map((name) => {
    const server = byName.get(name);
    if (server === undefined)
      throw new Error(`MCP服务器.json 和 Magpie的MCP.json 里没有「${name}」这台服务器`);
    return server;
  });
}

/**
 * MCP 规定 inputSchema 是 object。缺 type 的补成 object；明说是别的类型的，各家接口都会把整个请求打回，
 * 返回 undefined，由调用方丢掉这个工具。
 */
function parametersOf(schema: unknown): TSchema | undefined {
  const base = isRecord(schema) ? schema : {};
  if (base['type'] === undefined) return { type: 'object', properties: {}, ...base };
  return base['type'] === 'object' ? base : undefined;
}

function describeTool(server: string, tool: string, description: string | undefined): string {
  const head = `MCP 服务器「${server}」的工具 ${tool}。`;
  let body = description?.trim() ?? '';
  if (body.length > MAX_DESCRIPTION_CHARS) {
    body = `${body.slice(0, MAX_DESCRIPTION_CHARS)}…（说明太长，后面截掉了）`;
  }
  return body.length > 0 ? `${head}\n${body}` : head;
}

/**
 * 把 MCP 的调用结果转成风的工具结果：文字和图片照带；内嵌资源有文字带文字，二进制只写一句；
 * 资源链接写成一行；只给了结构化结果的，转成 JSON 文字。文字按风读文件的上限截断，免得一次塞爆上下文；
 * 图片最多带三张、每张不超过 5MB，多的换成一句话；没有文字只有图片时不放空文字块（有的接口拒收空块）。
 */
export function toToolResult(
  raw: unknown,
  server: string,
  tool: string,
): AgentToolResult<McpToolDetails> {
  const record = isRecord(raw) ? raw : {};
  const items = Array.isArray(record['content']) ? record['content'] : [];
  const texts: string[] = [];
  const images: { type: 'image'; data: string; mimeType: string }[] = [];
  let droppedImages = 0;
  for (const item of items) {
    if (!isRecord(item)) continue;
    if (item['type'] === 'text' && typeof item['text'] === 'string') {
      texts.push(item['text']);
    } else if (
      item['type'] === 'image' &&
      typeof item['data'] === 'string' &&
      typeof item['mimeType'] === 'string'
    ) {
      if (images.length < MAX_IMAGES_PER_RESULT && item['data'].length <= MAX_IMAGE_BASE64_CHARS) {
        images.push({ type: 'image', data: item['data'], mimeType: item['mimeType'] });
      } else {
        droppedImages += 1;
      }
    } else if (item['type'] === 'resource' && isRecord(item['resource'])) {
      const uri = typeof item['resource']['uri'] === 'string' ? item['resource']['uri'] : '';
      texts.push(
        typeof item['resource']['text'] === 'string'
          ? `[${uri}]\n${item['resource']['text']}`
          : `[${uri}]（二进制内容，没带进对话）`,
      );
    } else if (item['type'] === 'resource_link' && typeof item['uri'] === 'string') {
      texts.push(
        `链接：${item['uri']}${typeof item['name'] === 'string' ? `（${item['name']}）` : ''}`,
      );
    } else if (item['type'] === 'audio') {
      texts.push('（音频内容，没带进对话）');
    }
  }
  if (droppedImages > 0) {
    texts.push(
      `（还有 ${droppedImages} 张图没带进对话：一次最多 ${MAX_IMAGES_PER_RESULT} 张、每张不超过 5MB）`,
    );
  }
  const structured = record['structuredContent'];
  if (texts.length === 0 && structured !== undefined) texts.push(JSON.stringify(structured));
  if (texts.length === 0 && images.length === 0) texts.push('（工具没有返回内容）');

  const truncation = truncateHead(texts.join('\n'), {
    maxBytes: DEFAULT_MAX_BYTES,
    maxLines: DEFAULT_MAX_LINES,
  });
  const text = truncation.truncated
    ? `${truncation.content}\n\n[结果太长，只留了前 ${truncation.outputLines} 行（${formatSize(truncation.outputBytes)}），原文共 ${truncation.totalLines} 行（${formatSize(truncation.totalBytes)}）]`
    : truncation.content;
  return {
    content: [...(text.length > 0 ? [{ type: 'text' as const, text }] : []), ...images],
    details: { server, tool, ...(truncation.truncated ? { truncated: true } : {}) },
    ...(structured !== undefined ? { structuredContent: structured as JsonValue } : {}),
    ...(record['isError'] === true ? { isError: true } : {}),
  };
}

/** 连不上的那台换成不发请求的空客户端：不给工具，调用直接回原因。 */
function unreachable(reason: string): McpClient {
  return {
    connected: false,
    listTools: () => Promise.resolve([]),
    callTool: () => Promise.resolve({ content: [{ type: 'text', text: reason }], isError: true }),
    close: () => Promise.resolve(),
  };
}

/** 连上选中的服务器（并行握手），把它们的工具都包成风的工具定义；close 关掉全部连接。 */
export async function loadMcpTools(
  servers: McpServerConfig[],
  options: LoadMcpToolsOptions = {},
): Promise<LoadedMcpTools> {
  const connect = options.connect ?? connectMcpServerSafely;
  const log = options.log ?? ((line: string) => process.stderr.write(`${line}\n`));
  const taken = new Set(options.reservedNames ?? []);
  // 一台连接抛错不连累别的：已经连上的照样留着、照样能关。
  const settled = await Promise.allSettled(servers.map((server) => connect(server, options)));
  const clients = settled.map((outcome, index) => {
    if (outcome.status === 'fulfilled') return outcome.value;
    const reason = `MCP ${servers[index]?.name ?? ''} 连接失败：${errorText(outcome.reason)}`;
    log(reason);
    return unreachable(reason);
  });
  const definitions: ToolDefinition<TSchema, McpToolDetails>[] = [];
  const summaries: McpServerSummary[] = [];
  for (const [index, server] of servers.entries()) {
    const client = clients[index];
    if (client === undefined) continue;
    const tools = await client.listTools();
    if (tools.length > MAX_TOOLS_PER_SERVER) {
      log(
        `MCP ${server.name} 给了 ${tools.length} 个工具，只接前 ${MAX_TOOLS_PER_SERVER} 个，其余 ${tools.length - MAX_TOOLS_PER_SERVER} 个没接`,
      );
    }
    const names: string[] = [];
    for (const tool of tools.slice(0, MAX_TOOLS_PER_SERVER)) {
      const parameters = parametersOf(tool.inputSchema);
      if (parameters === undefined) {
        log(`MCP ${server.name} 的工具 ${tool.name} 参数格式不是对象，没接`);
        continue;
      }
      const name = mcpToolName(server.name, tool.name, taken);
      names.push(name);
      definitions.push({
        name,
        label: `${server.name}/${tool.name}`,
        description: describeTool(server.name, tool.name, tool.description),
        parameters,
        async execute(_toolCallId, params, signal) {
          if (!isRecord(params)) {
            return {
              content: [{ type: 'text', text: `${name} 的参数要写成一个对象` }],
              details: { server: server.name, tool: tool.name },
              isError: true,
            };
          }
          const raw = await client.callTool(tool.name, params, signal);
          return toToolResult(raw, server.name, tool.name);
        },
      });
    }
    summaries.push({ name: server.name, connected: client.connected, tools: names });
  }
  let closed = false;
  return {
    definitions,
    servers: summaries,
    close: async (): Promise<void> => {
      if (closed) return;
      closed = true;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const gaveUp = new Promise<'timeout'>((resolve) => {
        timer = setTimeout(() => resolve('timeout'), CLOSE_TIMEOUT_MS);
        timer.unref();
      });
      const all = Promise.allSettled(clients.map((client) => client.close())).then(() => 'done');
      if ((await Promise.race([all, gaveUp])) === 'timeout') {
        log(`MCP 连接 ${CLOSE_TIMEOUT_MS / 1000} 秒内没关完，不再等`);
      }
      if (timer !== undefined) clearTimeout(timer);
    },
  };
}
