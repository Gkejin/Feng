/* global URL */
/**
 * Magpie 探活：给风的成员起会话前先连一下它的地址，连不上这一轮不派。
 * 照用户数据里那个派满风脚本的做法（它的 magpieUp）：地址读风的设置里「模型.地址」那一段，
 * TCP 连一下就算活着，结果缓存 30 秒（一轮里派好几件也只连一次）；状态变了才由调用方记一条。
 * 连接函数和时钟都能注入：单测不真连、也不用等 30 秒。
 */
import net from 'node:net';

/** Magpie 默认听这个地址；风的家那份设置里有「模型.地址」时以设置为准。 */
export const MAGPIE_DEFAULT_ADDRESS = 'http://127.0.0.1:3425';
/** 连一下最多等这么久：本机半开连接也就几毫秒，2 秒还没连上就当没开。 */
export const MAGPIE_PROBE_TIMEOUT_MS = 2000;
/** 探测结果缓存多久：派活一秒可能好几件，30 秒内不重复连。 */
export const MAGPIE_PROBE_CACHE_MS = 30_000;

/** 地址 → 连得上没有，按地址分开记。 */
const cache = new Map();

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * 风的设置正文里「模型」那一段的地址；没有这一段（风没接 Magpie）或读坏了给空串，调用方据此不探。
 */
export function magpieAddressIn(text) {
  if (typeof text !== 'string' || text.trim() === '') return '';
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return '';
  }
  const model = isRecord(parsed) ? parsed['模型'] : null;
  const address = isRecord(model) ? model['地址'] : '';
  return typeof address === 'string' ? address.trim() : '';
}

/** 地址里的主机和端口；没写端口按协议默认（http 80、https 443），地址写坏了给 null。 */
export function magpieEndpoint(address) {
  let url;
  try {
    url = new URL(String(address ?? '').trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  const fallback = url.protocol === 'https:' ? 443 : 80;
  const port = Number(url.port === '' ? fallback : url.port);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return null;
  return { host: url.hostname.replace(/^\[|\]$/gu, ''), port };
}

/** 真连接：连上就算活着，出错或超时都算没开；连完就把 socket 关掉，不留着占端口。 */
function defaultConnect({ host, port }) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const done = (up) => {
      socket.destroy();
      resolve(up);
    };
    socket.setTimeout(MAGPIE_PROBE_TIMEOUT_MS, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

/**
 * 连得上没有。同一地址 30 秒内只用一次连接的结果；地址写坏了算连不上，没配地址算不用探。
 * options.connect 换成假的连接、options.now 换成假时钟，单测用。
 */
export async function probeMagpie(address, options = {}) {
  const target = typeof address === 'string' ? address.trim() : '';
  if (target === '') return true;
  const now = typeof options.now === 'function' ? options.now : Date.now;
  const connect = typeof options.connect === 'function' ? options.connect : defaultConnect;
  const at = now();
  const cached = cache.get(target);
  if (cached !== undefined && at - cached.at < MAGPIE_PROBE_CACHE_MS) return cached.up;
  const endpoint = magpieEndpoint(target);
  let up = false;
  if (endpoint !== null) {
    try {
      up = (await connect(endpoint)) === true;
    } catch {
      up = false;
    }
  }
  cache.set(target, { at, up });
  return up;
}

/** 清掉记下的结果：插件关掉再打开时用，下次派活重新探一次。 */
export function resetMagpieProbe() {
  cache.clear();
}
