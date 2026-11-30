/**
 * 「我的\MCP」：用户自己接入的 MCP 服务器，一个服务器一份 .json。记忆页把它们列出来，
 * 派活起风这个成员时，把打开着的一起接给它；「我的\技能」也一起交给它，和风自带的技能进同一份索引。
 * 这个文件夹跟着记忆进 Git，所以密钥一律不收：字段名带密钥字样、地址里带密钥参数的整份不认。
 */

/** 派活起风时，「我的\MCP」的位置经这个环境变量交给风成员。 */
export const USER_MCP_DIR_ENV = 'FENG_USER_MCP_DIR';
/** 派活起风时，「我的\技能」这类额外的技能文件夹经这个环境变量交给风，几个之间用系统的路径分隔符隔开。 */
export const EXTRA_SKILL_DIRS_ENV = 'FENG_EXTRA_SKILL_DIRS';
/** 一份服务器配置最大多少：几百个字就够，太大多半是放错了文件。 */
export const USER_MCP_MAX_BYTES = 64 * 1024;

export type UserMcpServer =
  | { readonly name: string; readonly url: string }
  | { readonly name: string; readonly command: string; readonly args: readonly string[] };

export interface UserMcpEntry {
  /** 文件名，比如「网页搜索.json」。 */
  readonly file: string;
  readonly name?: string;
  /** 文件里「说明」那一项。 */
  readonly description?: string;
  /** 写成 false 的不接；不写算打开。 */
  readonly enabled: boolean;
  /** 写对了才有。 */
  readonly server?: UserMcpServer;
  /** 写错了说清错在哪。 */
  readonly problem?: string;
}

const ALLOWED_FIELDS = ['name', '说明', 'url', 'command', 'args', 'enabled'] as const;
const SECRET_FIELD = /key|token|secret|password|authorization|cookie/iu;
const SERVER_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/u;
const SECRET_HINT = '这个文件夹跟着记忆进 Git，密钥放在那个程序自己的设置或环境变量里';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isServer(value: unknown): value is UserMcpServer {
  if (!isRecord(value) || typeof value['name'] !== 'string') return false;
  if (typeof value['url'] === 'string') return true;
  return (
    typeof value['command'] === 'string' &&
    Array.isArray(value['args']) &&
    value['args'].every((item) => typeof item === 'string')
  );
}

/** 记忆插件交来的一条是不是这个样子：界面只认长得对的。 */
export function isUserMcpEntry(value: unknown): value is UserMcpEntry {
  if (!isRecord(value)) return false;
  const optionalText = ['name', 'description', 'problem'].every(
    (key) => value[key] === undefined || typeof value[key] === 'string',
  );
  return (
    typeof value['file'] === 'string' &&
    typeof value['enabled'] === 'boolean' &&
    optionalText &&
    (value['server'] === undefined || isServer(value['server']))
  );
}

/** 是不是一份服务器配置：只认 .json，「说明.md」这类不算。 */
export function isUserMcpFileName(file: string): boolean {
  return /\.json$/iu.test(file);
}

function urlProblem(raw: string): string | undefined {
  if (!/^https?:\/\//iu.test(raw)) return 'url 要以 http:// 或 https:// 开头';
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return 'url 不是一个能打开的地址';
  }
  if (url.username !== '' || url.password !== '') return `地址里不能带用户名和密码：${SECRET_HINT}`;
  for (const key of url.searchParams.keys()) {
    if (SECRET_FIELD.test(key)) return `地址里不能带密钥（「${key}」）：${SECRET_HINT}`;
  }
  return undefined;
}

/** 读一份服务器配置：写对了带上 server，写错了带上 problem；name、说明、开关能读出来的都带上，记忆页好列。 */
export function parseUserMcpFile(file: string, text: string): UserMcpEntry {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch {
    return { file, enabled: false, problem: '格式不对，不是合法的 JSON' };
  }
  if (!isRecord(parsed)) {
    return { file, enabled: false, problem: '要写成用 { } 包起来的一份' };
  }
  const name = typeof parsed['name'] === 'string' ? parsed['name'] : undefined;
  const description = typeof parsed['说明'] === 'string' ? parsed['说明'] : undefined;
  const enabled = parsed['enabled'] !== false;
  const known = {
    file,
    ...(name === undefined ? {} : { name }),
    ...(description === undefined ? {} : { description }),
    enabled,
  };
  const fail = (problem: string): UserMcpEntry => ({ ...known, problem });

  for (const field of Object.keys(parsed)) {
    if (SECRET_FIELD.test(field)) return fail(`不能写密钥（「${field}」）：${SECRET_HINT}`);
    if (!(ALLOWED_FIELDS as readonly string[]).includes(field)) {
      return fail(`认不出「${field}」：只认 ${ALLOWED_FIELDS.join('、')}`);
    }
  }
  if (name === undefined || !SERVER_NAME.test(name)) {
    return fail('name 要写，只能用英文字母、数字、- 和 _，最长 64 个字');
  }
  if (parsed['说明'] !== undefined && description === undefined) return fail('说明要写成一段文字');
  if (parsed['enabled'] !== undefined && typeof parsed['enabled'] !== 'boolean') {
    return fail('enabled 只能写 true 或 false');
  }
  const url = parsed['url'];
  const command = parsed['command'];
  if ((url === undefined) === (command === undefined)) {
    return fail('url 和 command 只写一个：连网上的写 url，在本机起程序的写 command');
  }
  if (url !== undefined) {
    if (typeof url !== 'string') return fail('url 要写成一段文字');
    if (parsed['args'] !== undefined) return fail('连网上的服务器不用写 args');
    const problem = urlProblem(url);
    if (problem !== undefined) return fail(problem);
    return { ...known, server: { name, url } };
  }
  if (typeof command !== 'string' || command.trim() === '') return fail('command 不能是空的');
  const args = parsed['args'] ?? [];
  if (!Array.isArray(args) || !args.every((item): item is string => typeof item === 'string')) {
    return fail('args 要写成一串文字，比如 ["-y", "some-mcp-server"]');
  }
  const secretArg = args.find((item) => item.startsWith('-') && SECRET_FIELD.test(item));
  if (secretArg !== undefined) {
    return fail(`args 里不能带密钥（「${secretArg}」）：${SECRET_HINT}`);
  }
  return { ...known, server: { name, command, args } };
}

/**
 * 一个文件夹里的几份放到一起看：name 重了的，排在后面的那份算写错（风接服务器时 name 不能重复）。
 * 传进来的顺序就是列出来的顺序，调用方按文件名排好。
 */
export function checkUserMcpEntries(entries: readonly UserMcpEntry[]): UserMcpEntry[] {
  const owner = new Map<string, string>();
  return entries.map((entry) => {
    if (entry.server === undefined || entry.name === undefined) return entry;
    const first = owner.get(entry.name);
    if (first !== undefined) {
      return {
        file: entry.file,
        name: entry.name,
        ...(entry.description === undefined ? {} : { description: entry.description }),
        enabled: entry.enabled,
        problem: `name「${entry.name}」和「${first}」重了，换一个`,
      };
    }
    owner.set(entry.name, entry.file);
    return entry;
  });
}

/**
 * 交给风的服务器清单：派活给的在前，用户打开着的接在后面。name 和派活给的重了，用派活给的那份
 * （任务中心的工具不能被同名的顶掉），用户那份这次不接。返回的格式和派活给的一样，风原样读。
 */
export function withUserMcpServers(
  dispatched: readonly Record<string, unknown>[],
  user: readonly UserMcpEntry[],
): Record<string, unknown>[] {
  const taken = new Set(dispatched.map((server) => server['name']));
  const added: Record<string, unknown>[] = [];
  for (const entry of user) {
    const server = entry.server;
    if (server === undefined || !entry.enabled || taken.has(server.name)) continue;
    taken.add(server.name);
    added.push(
      'url' in server
        ? { name: server.name, url: server.url }
        : { name: server.name, command: server.command, args: [...server.args], env: {} },
    );
  }
  return [...dispatched, ...added];
}
