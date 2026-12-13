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
 *    也不重复拉起、不干等端口，直接报「开着但没带调试端口，先退出再用风打开」。
 *
 * 真机运行要先经用户同意；这个模块自己不做任何真机动作。
 */
export async function resolveMarvisConnection(options = {}) {
  const {
    portUp = false,
    hasProcess = false,
    launch,
    waitForPort,
    args = MARVIS_SILENT_ARGS,
  } = options;

  if (portUp === true) {
    return { action: 'reuse', launched: false };
  }
  if (hasProcess === true) {
    throw new Error(USER_MARVIS_MESSAGE);
  }
  if (typeof launch !== 'function') {
    throw new Error('没有可用的 Marvis 启动器，不能静默拉起');
  }
  await launch([...args]);
  const ready = typeof waitForPort === 'function' ? await waitForPort() : false;
  if (ready !== true) {
    throw new Error('Marvis 已拉起，但调试端口 9222 一直没有通');
  }
  return { action: 'launched', launched: true };
}
