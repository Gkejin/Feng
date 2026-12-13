// 风的 MCP 客户端：用官方 SDK 连服务器，和工具装配分开。
// 配置文件里的按网址连（Streamable HTTP）；派活交来的起本机程序、经标准输入输出连（stdio）。
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { FENG_HOME } from './config.ts';

/** 配置文件相对风的程序根目录；设了 FENG_HOME 就取那里的同名文件。 */
export const MCP_CONFIG_FILE = join(FENG_HOME, 'MCP服务器.json');

/** Magpie 按 claude 格式（{"mcpServers":{…}}）写的那份，和 MCP服务器.json 同目录；由 Magpie 的资源库勾选后写入。 */
export const MAGPIE_MCP_FILE = join(FENG_HOME, 'Magpie的MCP.json');

/** Magpie 勾上的那些在风这边一律算打开，说明栏写清来源。 */
export const MAGPIE_MCP_DESCRIPTION = 'Magpie 资源库';

/** 握手和列工具的默认超时，毫秒。 */
export const DEFAULT_MCP_TIMEOUT_MS = 5_000;

/** 调一次工具的默认超时，毫秒：联网搜索、看图这类工具要几十秒，握手那 5 秒不够；服务器报进度时重新计时。 */
export const DEFAULT_MCP_CALL_TIMEOUT_MS = 120_000;

/** 不在任务中途自动重连，失败交给外层隔离。 */
const NO_RECONNECT = {
  maxReconnectionDelay: 1_000,
  initialReconnectionDelay: 1_000,
  reconnectionDelayGrowFactor: 1.5,
  maxRetries: 0,
};

/** 配置文件里的一台：按网址连。 */
export interface McpHttpServerConfig {
  name: string;
  url: string;
  enabled: boolean;
  说明?: string;
}

/**
 * 派活交来的一台：起一个本机程序，经标准输入输出连。只经环境变量 FENG_MCP_SERVERS 交来、只在内存里，
 * 不进配置文件；env 里可能有基座的令牌，所以不写日志。
 */
export interface McpStdioServerConfig {
  name: string;
  command: string;
  args: string[];
  env: Record<string, string>;
  enabled: boolean;
  说明?: string;
}

export type McpServerConfig = McpHttpServerConfig | McpStdioServerConfig;

export interface McpConfig {
  servers: McpServerConfig[];
}

/** 派活把 ACP 会话的 mcpServers 原样转成 JSON 放在这个环境变量里交给风。 */
export const MCP_SERVERS_ENV = 'FENG_MCP_SERVERS';

export interface McpTool {
  name: string;
  description: string | undefined;
  inputSchema: Record<string, unknown>;
}

export interface McpClient {
  /** 握手成没成；降级客户端是 false，列工具和调工具都不会真的发出去。 */
  readonly connected: boolean;
  listTools(): Promise<McpTool[]>;
  /** signal 是这次工具调用的中断信号：任务被看门狗或用户掐断时，正在等的调用跟着断。 */
  callTool(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<unknown>;
  close(): Promise<void>;
}

export interface McpClientOptions {
  /** 握手和列工具的超时，毫秒；默认 DEFAULT_MCP_TIMEOUT_MS。 */
  timeoutMs?: number;
  /** 调一次工具的超时，毫秒；默认 DEFAULT_MCP_CALL_TIMEOUT_MS。 */
  callTimeoutMs?: number;
  /** 失败时写一行日志；默认写 stderr。 */
  log?: (line: string) => void;
}

const SECRET_KEY = /key|token|secret|password/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  if (typeof error === 'number' || typeof error === 'boolean') return String(error);
  return JSON.stringify(error) ?? '';
}

function defaultLog(line: string): void {
  process.stderr.write(`${line}\n`);
}

/** 一项配置里任何一层的字段名带密钥字样就返回那个名字（headers 里塞 Authorization 这类也查得到）。 */
function secretFieldIn(value: unknown): string | undefined {
  if (Array.isArray(value)) {
    for (const item of value) {
      const hit = secretFieldIn(item);
      if (hit !== undefined) return hit;
    }
    return undefined;
  }
  if (!isRecord(value)) return undefined;
  for (const [field, inner] of Object.entries(value)) {
    if (SECRET_KEY.test(field) || /^authorization$/i.test(field)) return field;
    const hit = secretFieldIn(inner);
    if (hit !== undefined) return hit;
  }
  return undefined;
}

/** 网址的查询参数里有没有密钥名；Magpie 那份用它来决定跳过，不打印参数值。地址写坏时不算密钥。 */
function secretQueryKey(url: string): string | undefined {
  try {
    for (const key of new URL(url).searchParams.keys()) {
      if (SECRET_KEY.test(key)) return key;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

/** 网址要能解析成 http(s) URL；写坏的地址只在调用处记一行跳过。 */
function isHttpUrl(url: string): boolean {
  if (!/^https?:\/\//.test(url)) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/** 读并校验 MCP服务器.json；读坏了照旧抛错，由调用方记一行、这次不接。 */
function parseMcpConfigFile(filePath: string): McpHttpServerConfig[] {
  const parsed: unknown = JSON.parse(readFileSync(filePath, 'utf8'));
  if (!isRecord(parsed) || !Array.isArray(parsed['servers'])) {
    throw new Error(`MCP 配置格式不对：${filePath} 缺少 servers 数组`);
  }
  const servers = parsed['servers'].map((entry: unknown, index: number): McpHttpServerConfig => {
    if (!isRecord(entry)) throw new Error(`MCP 配置第 ${index + 1} 项不是对象`);
    const secret = secretFieldIn(entry);
    if (secret !== undefined)
      throw new Error(`MCP 配置第 ${index + 1} 项不能写密钥字段：${secret}`);
    const name = entry['name'];
    const url = entry['url'];
    const enabled = entry['enabled'];
    if (typeof name !== 'string' || name.length === 0)
      throw new Error(`MCP 配置第 ${index + 1} 项的 name 不对`);
    if (typeof url !== 'string' || !isHttpUrl(url))
      throw new Error(`MCP 配置第 ${index + 1} 项的 url 不对`);
    const key = secretQueryKey(url);
    if (key !== undefined)
      throw new Error(`MCP 配置第 ${index + 1} 项的 url 不能带密钥参数：${key}`);
    if (typeof enabled !== 'boolean')
      throw new Error(`MCP 配置第 ${index + 1} 项的 enabled 不是布尔值`);
    return { name, url, enabled };
  });
  const names = new Set(servers.map((server) => server.name));
  if (names.size !== servers.length) throw new Error('MCP 配置的 name 不能重复');
  return servers;
}

/**
 * 读 Magpie 按 claude 格式写的 MCP 文件：网址型、命令型都认，全部算打开。
 * 文件不在就当没有；读坏了、条目有问题都只记一行跳过那台，不拦别的服务器和任务，也不写任何值。
 */
export function loadMagpieMcpServers(
  filePath: string = MAGPIE_MCP_FILE,
  log: (line: string) => void = defaultLog,
): McpServerConfig[] {
  if (!existsSync(filePath)) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(filePath, 'utf8'));
  } catch (error) {
    log(`Magpie的MCP.json 读不了，这份里的 MCP 这次不接：${errorText(error)}`);
    return [];
  }
  if (!isRecord(parsed) || !isRecord(parsed['mcpServers'])) {
    log('Magpie的MCP.json 格式不对（要 {"mcpServers":{…}}），这份里的 MCP 这次不接');
    return [];
  }
  const servers: McpServerConfig[] = [];
  for (const [name, raw] of Object.entries(parsed['mcpServers'])) {
    if (name.length === 0) {
      log('Magpie的MCP.json 里有空名字的条目，跳过');
      continue;
    }
    if (!isRecord(raw)) {
      log(`Magpie的MCP.json 里的「${name}」不是对象，跳过`);
      continue;
    }
    const secret = secretFieldIn(raw);
    if (secret !== undefined) {
      log(`Magpie的MCP.json 里的「${name}」有密钥字段 ${secret}，跳过`);
      continue;
    }
    const type = raw['type'];
    if (type === 'sse') {
      log(`Magpie的MCP.json 里的「${name}」是 sse 类型，风只接 http 和本机程序，跳过`);
      continue;
    }
    if (typeof raw['command'] === 'string' && raw['command'].length > 0) {
      servers.push({
        name,
        command: raw['command'],
        args: Array.isArray(raw['args']) ? raw['args'].map((value) => envText(value)) : [],
        env: envRecord(raw['env']),
        enabled: true,
        说明: MAGPIE_MCP_DESCRIPTION,
      });
      continue;
    }
    if (typeof raw['url'] === 'string' && (type === undefined || type === 'http')) {
      if (!isHttpUrl(raw['url'])) {
        log(`Magpie的MCP.json 里的「${name}」的 url 不对，跳过`);
        continue;
      }
      const key = secretQueryKey(raw['url']);
      if (key !== undefined) {
        log(`Magpie的MCP.json 里的「${name}」的 url 带密钥参数 ${key}，跳过`);
        continue;
      }
      servers.push({
        name,
        url: raw['url'],
        enabled: true,
        说明: MAGPIE_MCP_DESCRIPTION,
      });
      continue;
    }
    log(`Magpie的MCP.json 里的「${name}」既不是 http 网址也不是本机程序，跳过`);
  }
  return servers;
}

/**
 * 开工时读配置：MCP服务器.json 先读，再并上 Magpie 写的那份；重名用 MCP服务器.json 那份。
 * 两份都不在才报错；只有 Magpie 那份在时也能开工。Magpie 那份的毛病只记日志，不抛。
 */
export function loadMcpConfig(
  filePath: string = MCP_CONFIG_FILE,
  magpieFilePath: string = MAGPIE_MCP_FILE,
  log: (line: string) => void = defaultLog,
): McpConfig {
  const primaryExists = existsSync(filePath);
  if (!primaryExists && !existsSync(magpieFilePath)) {
    throw new Error(`MCP 配置格式不对：${filePath} 缺少 servers 数组`);
  }
  const primary = primaryExists ? parseMcpConfigFile(filePath) : [];
  const fromMagpie = loadMagpieMcpServers(magpieFilePath, log);
  const names = new Set(primary.map((server) => server.name));
  return {
    servers: [...primary, ...fromMagpie.filter((server) => !names.has(server.name))],
  };
}

/** 设置页点选后只连打开的那几个。 */
export function enabledServers(config: McpConfig): McpServerConfig[] {
  return config.servers.filter((server) => server.enabled);
}

/** 一个环境变量的值转成文字：文字、数字、布尔照写，对象和数组不是合法的值，当空串。 */
function envText(value: unknown): string {
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
    ? String(value)
    : '';
}

/** 环境变量写成 { 名: 值 } 或 ACP 的 [{ name, value }] 都认；值一律转成文字。 */
function envRecord(value: unknown): Record<string, string> {
  if (Array.isArray(value)) {
    return Object.fromEntries(
      value
        .filter(isRecord)
        .filter((item) => typeof item['name'] === 'string' && item['name'] !== '')
        .map((item) => [item['name'] as string, envText(item['value'])]),
    );
  }
  if (!isRecord(value)) return {};
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, item]) => item !== undefined && item !== null)
      .map(([key, item]) => [key, String(item)]),
  );
}

/**
 * 读派活交来的服务器清单（ACP 的 mcpServers 原样转来）：带 url 的按网址连，带 command 的起本机程序。
 * 都算打开的；格式不对直接报错，由调用方记一行、这次不接。
 */
export function parseMcpServersEnv(raw: string | undefined): McpServerConfig[] {
  if (raw === undefined || raw.trim() === '') return [];
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) throw new Error(`${MCP_SERVERS_ENV} 要是一个数组`);
  const servers = parsed.map((entry: unknown, index: number): McpServerConfig => {
    if (!isRecord(entry)) throw new Error(`${MCP_SERVERS_ENV} 第 ${index + 1} 项不是对象`);
    const name = entry['name'];
    if (typeof name !== 'string' || name.length === 0)
      throw new Error(`${MCP_SERVERS_ENV} 第 ${index + 1} 项的 name 不对`);
    if (typeof entry['url'] === 'string') {
      if (!/^https?:\/\//.test(entry['url']))
        throw new Error(`${MCP_SERVERS_ENV} 第 ${index + 1} 项的 url 不对`);
      return { name, url: entry['url'], enabled: true };
    }
    const command = entry['command'];
    if (typeof command !== 'string' || command.length === 0)
      throw new Error(`${MCP_SERVERS_ENV} 第 ${index + 1} 项既没有 url 也没有 command`);
    const args = Array.isArray(entry['args']) ? entry['args'].map(String) : [];
    return { name, command, args, env: envRecord(entry['env']), enabled: true };
  });
  const names = new Set(servers.map((server) => server.name));
  if (names.size !== servers.length) throw new Error(`${MCP_SERVERS_ENV} 的 name 不能重复`);
  return servers;
}

/**
 * 起本机程序时给它的环境：官方 SDK 只带一小份系统变量（PATH、用户目录这类），再并上这一台自己的。
 * 风跑在 Electron 自带的 Node 里时，派活交来的命令往往就是同一个 electron.exe，要带上按 Node 跑的开关才起得来。
 */
function stdioEnv(env: Record<string, string>): Record<string, string> {
  const runAsNode = process.env['ELECTRON_RUN_AS_NODE'];
  return { ...(runAsNode ? { ELECTRON_RUN_AS_NODE: runAsNode } : {}), ...env };
}

/** 工具列表分页时最多翻几页；防着服务器一直给 nextCursor 转圈。 */
const MAX_TOOL_PAGES = 20;

/** 调一次工具的总时长上限：服务器一直报进度也到点掐断，不让一件活挂在一次调用上。 */
export const MAX_MCP_CALL_TOTAL_MS = 10 * 60_000;

/** 连一台服务器；握手、会话头、工具调用全交给官方 SDK。起本机程序的那类，程序的报错输出不收。 */
export async function connectMcpServer(
  server: McpServerConfig,
  timeoutMs?: number,
  callTimeoutMs: number = DEFAULT_MCP_CALL_TIMEOUT_MS,
): Promise<McpClient> {
  const transport =
    'command' in server
      ? new StdioClientTransport({
          command: server.command,
          args: server.args,
          env: stdioEnv(server.env),
          stderr: 'ignore',
        })
      : new StreamableHTTPClientTransport(new URL(server.url), {
          reconnectionOptions: NO_RECONNECT,
        });
  const client = new Client({ name: 'feng', version: '0.1.0' }, { capabilities: {} });
  const options = timeoutMs === undefined ? undefined : { timeout: timeoutMs };
  try {
    await client.connect(transport, options);
  } catch (error) {
    // 握手没成也把传输层关掉，不留半开的连接。
    await client.close().catch(() => undefined);
    throw error;
  }
  let closed = false;
  return {
    connected: true,
    async listTools(): Promise<McpTool[]> {
      const tools: McpTool[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < MAX_TOOL_PAGES; page++) {
        const result = await client.listTools(
          cursor === undefined ? undefined : { cursor },
          options,
        );
        for (const tool of result.tools) {
          tools.push({
            name: tool.name,
            description: tool.description,
            inputSchema: tool.inputSchema,
          });
        }
        cursor = result.nextCursor;
        if (cursor === undefined || cursor === '') break;
      }
      return tools;
    },
    async callTool(
      name: string,
      args: Record<string, unknown>,
      signal?: AbortSignal,
    ): Promise<unknown> {
      return await client.callTool({ name, arguments: args }, undefined, {
        timeout: callTimeoutMs,
        resetTimeoutOnProgress: true,
        maxTotalTimeout: MAX_MCP_CALL_TOTAL_MS,
        ...(signal === undefined ? {} : { signal }),
      });
    },
    async close(): Promise<void> {
      if (closed) return;
      closed = true;
      await client.close();
    },
  };
}

/**
 * 连一个端点并把故障关在模块里：连不上、超时、中途断开都只记一行日志，
 * 返回不抛错的降级客户端，调用方照常把任务跑完。
 */
export async function connectMcpServerSafely(
  server: McpServerConfig,
  options: McpClientOptions = {},
): Promise<McpClient> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_MCP_TIMEOUT_MS;
  const log = options.log ?? defaultLog;
  try {
    const client = await connectMcpServer(server, timeoutMs, options.callTimeoutMs);
    let closed = false;
    // 握上手但工具列不出来，也算这台没接上：日志里不会出现「连上了、工具 0 个」这种叫人看不懂的样子。
    let usable = true;
    return {
      get connected(): boolean {
        return usable;
      },
      async listTools(): Promise<McpTool[]> {
        try {
          return await client.listTools();
        } catch (error) {
          usable = false;
          log(`MCP ${server.name} 列工具失败：${errorText(error)}`);
          return [];
        }
      },
      async callTool(
        name: string,
        args: Record<string, unknown>,
        signal?: AbortSignal,
      ): Promise<unknown> {
        try {
          return await client.callTool(name, args, signal);
        } catch (error) {
          // 被掐断和真失败分开说：任务被停时模型不该把它当成服务器出错去重试。
          const aborted = signal?.aborted === true;
          const reason = aborted
            ? `MCP ${server.name} 调用 ${name} 被中断（任务停了）`
            : `MCP ${server.name} 调用 ${name} 失败：${errorText(error)}`;
          if (!aborted) usable = false;
          log(reason);
          // 原因写进结果：模型看得到哪台服务器、哪个工具、为什么失败，不会对着空结果重试。
          return { content: [{ type: 'text', text: reason }], isError: true };
        }
      },
      async close(): Promise<void> {
        if (closed) return;
        closed = true;
        try {
          await client.close();
        } catch {
          return;
        }
      },
    };
  } catch (error) {
    const reason = `MCP ${server.name} 连接失败：${errorText(error)}`;
    log(reason);
    return {
      connected: false,
      listTools: () => Promise.resolve([]),
      callTool: () => Promise.resolve({ content: [{ type: 'text', text: reason }], isError: true }),
      close: () => Promise.resolve(),
    };
  }
}
