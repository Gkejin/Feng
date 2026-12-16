/* global URL */
/**
 * 风能接的 MCP 服务器：风根目录「MCP服务器.json」里列的那几台。设置页只开关每台的 enabled，别的字段原样留着。
 * 校验和风自己读这份文件同一个口径（apps/风/src/mcp-client.ts 的 loadMcpConfig）：
 * 名字不能空、不能重名，网址要是 http(s)，哪一层都不能写密钥字段，网址也不能带密钥参数。
 * 文件访问一律经注入的 openFs(允许的目录) 拿到受限的读写口，不直接碰 node:fs。
 */
import { join } from 'node:path';
import { normalizePromptText } from '@feng/contracts';

export const MCP_FILE = 'MCP服务器.json';

const SECRET_KEY = /key|token|secret|password/i;

/**
 * 不再随包的服务器：风的联网改由请求自带 web_search_options、交模型或 Magpie 代搜，
 * 「联网搜索（经 Magpie）」这台关着时设置页不再列出（免得以为关着就不能联网）；
 * 用户自己打开过的照常列出，好让他关掉。文件里那一项原样留着，不删用户的东西。
 */
export const RETIRED_MCP_SERVERS = Object.freeze(['magpie-web-search']);

function listed(servers) {
  return servers.filter((server) => server.enabled || !RETIRED_MCP_SERVERS.includes(server.name));
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 一项配置里任何一层的字段名带密钥字样就返回那个名字。 */
function secretFieldIn(value) {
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

function serverOf(entry, index) {
  const where = `${MCP_FILE} 第 ${index + 1} 项`;
  if (!isRecord(entry)) throw new Error(`${where}不是对象`);
  const secret = secretFieldIn(entry);
  if (secret !== undefined) throw new Error(`${where}不能写密钥字段：${secret}`);
  const { name, url, enabled } = entry;
  if (typeof name !== 'string' || name === '') throw new Error(`${where}的 name 不对`);
  if (typeof url !== 'string' || !/^https?:\/\//u.test(url)) throw new Error(`${where}的 url 不对`);
  for (const key of new URL(url).searchParams.keys()) {
    if (SECRET_KEY.test(key)) throw new Error(`${where}的 url 不能带密钥参数：${key}`);
  }
  if (typeof enabled !== 'boolean') throw new Error(`${where}的 enabled 不是开或关`);
  const note = typeof entry['说明'] === 'string' ? entry['说明'].trim() : '';
  return { name, url, enabled, ...(note !== '' ? { note } : {}) };
}

async function readConfig(openFs, home) {
  const path = join(home, MCP_FILE);
  const fs = openFs([home]);
  if (!(await fs.exists(path))) {
    throw new Error(`风的根目录里没有 ${MCP_FILE}：${home}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(normalizePromptText(await fs.readText(path)));
  } catch (error) {
    throw new Error(
      `${MCP_FILE} 不是合法 JSON：${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  if (!isRecord(parsed) || !Array.isArray(parsed['servers'])) {
    throw new Error(`${MCP_FILE} 缺 servers 数组`);
  }
  const servers = parsed['servers'].map(serverOf);
  if (new Set(servers.map((server) => server.name)).size !== servers.length) {
    throw new Error(`${MCP_FILE} 里的 name 不能重复`);
  }
  return { path, fs, parsed, servers };
}

/** 列出每台：名字、网址、开没开，照文件里的先后；不再随包且关着的那几台不列。 */
export async function readMcpServers(openFs, home) {
  return { servers: listed((await readConfig(openFs, home)).servers) };
}

/**
 * 开或关一台：只改那一台的 enabled，别的原样写回；本来就是这样就不动文件。
 * 先写临时文件再换上，写到一半断电也不会留下半份。改了从风下一次起来（下一次派活）生效。
 */
export async function setMcpServerEnabled(openFs, home, name, enabled) {
  if (typeof name !== 'string' || name.trim() === '') throw new Error('要写明开关哪一台');
  if (typeof enabled !== 'boolean') throw new Error('要写明开还是关');
  const { path, fs, parsed, servers } = await readConfig(openFs, home);
  const index = servers.findIndex((server) => server.name === name.trim());
  if (index < 0) throw new Error(`${MCP_FILE} 里没有「${name.trim()}」这一台`);
  if (servers[index].enabled === enabled) return { servers: listed(servers) };
  parsed['servers'][index] = { ...parsed['servers'][index], enabled };
  await fs.writeTextAtomic(path, `${JSON.stringify(parsed, null, 2)}\n`);
  return {
    servers: listed(servers.map((server, at) => (at === index ? { ...server, enabled } : server))),
  };
}
