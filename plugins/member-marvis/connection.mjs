import { join } from 'node:path';

/**
 * Marvis 启动策略：不访问端口、不查进程、不拉起程序。
 *
 * 扫描安装目录时由调用方注入 ctx.fs(scope)，本模块不自己 import fs，也不用任何
 * 内建模块兜底；安装目录必须由清单 fengApp.readonlyPaths 放行，越界由
 * 受控接口抛错，由调用方停下并写明原因。真机运行要先经用户同意。
 */

export const MARVIS_CDP_URL = 'http://127.0.0.1:9222';
export const MARVIS_SILENT_ARGS = Object.freeze([
  '--remote-debugging-port=9222',
  '--from',
  '10',
  '--launch-proc-name',
  'Marvis.exe',
  '--silent',
]);
export const USER_MARVIS_MESSAGE = 'Marvis 开着但没带调试端口，请退出 Marvis 后再用风打开';

/** 调试端口探测的三种结果：是 Marvis、被别的程序占着、一直不通。几条路都引用这三个常量。 */
export const MARVIS_PORT_STATE = Object.freeze({
  marvis: 'marvis',
  occupied: 'occupied',
  down: 'down',
});

/** 报错带上原因码，index.mjs 按码分开提示，不靠匹配文案。 */
export const MARVIS_PORT_OCCUPIED_CODE = 'marvis_port_occupied';
export const MARVIS_PORT_DOWN_CODE = 'marvis_port_down';
export const MARVIS_PORT_OCCUPIED_MESSAGE =
  '调试端口 9222 被别的程序占着（应答的不是 Marvis），风连不上 Marvis';
export const MARVIS_PORT_DOWN_MESSAGE = 'Marvis 已拉起，但调试端口 9222 一直没有通';

/** 等端口开始时发给人看的中间提示；超时照驱动的有界等待算，不另加配置项。 */
export function marvisPortWaitNotice(totalMs) {
  const seconds = Math.max(1, Math.round(Number(totalMs) / 1000) || 0);
  return `正在等 Marvis 调试端口 9222 打开（最多等 ${seconds} 秒）`;
}

/** 带原因码的错误：message 照旧给人看，code 给代码分支用。 */
export function marvisPortError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

/**
 * `/json/version` 的应答是不是 Marvis：Browser 或 User-Agent 里写着 Marvis 就算。
 * 只认得出「是」，认不出不等于「不是」：调用方还要看 /json/list 里有没有 Marvis 的页面。
 */
export function isMarvisVersionInfo(info) {
  if (typeof info !== 'object' || info === null) return false;
  const browser = typeof info.Browser === 'string' ? info.Browser : '';
  const agent = typeof info['User-Agent'] === 'string' ? info['User-Agent'] : '';
  return /marvis/i.test(browser) || /marvis/i.test(agent);
}

async function readJson(response) {
  try {
    return typeof response?.json === 'function' ? await response.json() : null;
  } catch {
    return null;
  }
}

/**
 * 只读地探一次调试端口，分三种：
 * - down：连不上或应答不是 2xx；
 * - marvis：`/json/version` 的 Browser / User-Agent 写着 Marvis，或 `/json/list` 里有 Marvis 的页面；
 * - occupied：端口有应答、Browser 写着别的名字，`/json/list` 里也没有 Marvis 的页面，
 *   多半是别的浏览器或调试工具占着 9222；应答里读不出 Browser 时不下这个结论，照旧算 marvis。
 * 只发 GET，不拉起、不关闭任何程序。
 */
export async function probeMarvisPort(fetchImpl, baseUrl = MARVIS_CDP_URL) {
  let response;
  try {
    response = await fetchImpl(`${baseUrl}/json/version`);
  } catch {
    return { state: MARVIS_PORT_STATE.down, browser: '' };
  }
  if (response?.ok !== true) return { state: MARVIS_PORT_STATE.down, browser: '' };
  const info = await readJson(response);
  const browser = typeof info?.Browser === 'string' ? info.Browser : '';
  if (isMarvisVersionInfo(info)) return { state: MARVIS_PORT_STATE.marvis, browser };
  // 读不出 Browser 就没法说它不是 Marvis：照旧按通了算，不把正常的 Marvis 误报成被占。
  if (browser === '') return { state: MARVIS_PORT_STATE.marvis, browser };
  try {
    const listResponse = await fetchImpl(`${baseUrl}/json/list`);
    const list = listResponse?.ok === true ? await readJson(listResponse) : null;
    if (
      Array.isArray(list) &&
      list.some((item) => item?.type === 'page' && /marvis/i.test(String(item?.url)))
    ) {
      return { state: MARVIS_PORT_STATE.marvis, browser };
    }
  } catch {
    // /json/list 读不到就只凭 /json/version 判。
  }
  return { state: MARVIS_PORT_STATE.occupied, browser };
}

function compareVersion(a, b) {
  const left = a.split('.').map(Number);
  const right = b.split('.').map(Number);
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0);
    if (diff !== 0) {
      return diff;
    }
  }
  return 0;
}

/**
 * 指定了路径就用指定路径；否则在安装目录里取版本号最大且含 Marvis.exe 的版本。
 * fs 为注入的 ctx.fs(scope)，只用 list / exists；本函数始终异步，不做内建模块兜底。
 */
export async function findMarvisExe(explicitPath = null, installDir = null, fs = null) {
  if (typeof explicitPath === 'string' && explicitPath.length > 0) {
    return explicitPath;
  }
  if (typeof installDir !== 'string' || installDir.length === 0) {
    return null;
  }
  if (typeof fs !== 'object' || fs === null) {
    throw new Error('扫描 Marvis 安装目录需要注入受控 fs');
  }
  const entries = await fs.list(installDir);
  const versions = entries
    .filter((entry) => typeof entry === 'string')
    .filter((entry) => /^\d+(?:\.\d+)*$/.test(entry))
    .sort(compareVersion);
  const checked = [];
  for (const version of versions) {
    const entryPath = join(installDir, version);
    if (
      (await fs.exists(entryPath)) === true &&
      (await fs.exists(join(entryPath, 'Marvis.exe'))) === true
    ) {
      checked.push(version);
    }
  }
  const latest = checked.at(-1);
  return latest === undefined ? null : join(installDir, latest, 'Marvis.exe');
}

/**
 * 第一次派活时怎么对待 Marvis：
 * 1. 调试端口通就直接用；
 * 2. 端口不通且没有进程时，交给注入的启动器静默拉起；
 * 3. 端口不通但已有用户开的 Marvis（Marvis.exe / MarvisSvr.exe 都算），绝不碰它，
 *    也不重复拉起、不干等端口，直接报「开着但没带调试端口，先退出再用风打开」；
 * 4. 端口有应答但不是 Marvis（portState 为 occupied）：不拉起，报「9222 被别的程序占着」；
 *    拉起后一直不通报「端口一直没有通」，两种错误各带原因码。
 *
 * 真机运行要先经用户同意；这个模块自己不做任何真机动作。
 */
export async function resolveMarvisConnection(options = {}) {
  const {
    portUp = false,
    portState,
    hasProcess = false,
    launch,
    waitForPort,
    args = MARVIS_SILENT_ARGS,
  } = options;

  if (portUp === true || portState === MARVIS_PORT_STATE.marvis) {
    return { action: 'reuse', launched: false };
  }
  // 9222 被别的程序占着：拉起 Marvis 也占不到这个端口，干等只会等满超时，当场说清。
  if (portState === MARVIS_PORT_STATE.occupied) {
    throw marvisPortError(MARVIS_PORT_OCCUPIED_CODE, MARVIS_PORT_OCCUPIED_MESSAGE);
  }
  if (hasProcess === true) {
    throw new Error(USER_MARVIS_MESSAGE);
  }
  if (typeof launch !== 'function') {
    throw new Error('没有可用的 Marvis 启动器，不能静默拉起');
  }
  await launch([...args]);
  // waitForPort 可回 true/false，也可回三种端口状态之一。
  const ready = typeof waitForPort === 'function' ? await waitForPort() : false;
  if (ready === true || ready === MARVIS_PORT_STATE.marvis) {
    return { action: 'launched', launched: true };
  }
  if (ready === MARVIS_PORT_STATE.occupied) {
    throw marvisPortError(MARVIS_PORT_OCCUPIED_CODE, MARVIS_PORT_OCCUPIED_MESSAGE);
  }
  throw marvisPortError(MARVIS_PORT_DOWN_CODE, MARVIS_PORT_DOWN_MESSAGE);
}
