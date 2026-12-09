#!/usr/bin/env node
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { createGateway, startGatewayStdio } from './client.mjs';
import {
  dataFolderExtensionDir,
  extensionIdOf,
  loadOrCreateToken,
  parseConfig,
} from './config.mjs';

/**
 * 没带 FENG_DATA_DIR 时（直接 node 起这个连接器）找已装风的数据文件夹。
 * 风把扩展代码备到 <数据>/设置/插件数据/gemini-bridge/扩展，Chrome、Edge 会把「加载的是哪个文件夹」
 * 记在自己的用户配置里（Secure Preferences 的 extensions.settings.<编号>.path），照它反推出来的就是
 * 浏览器实际加载的那份扩展所在的数据文件夹——配对文件写到这儿，扩展才连得上这台连接器。
 * 认不出来（还没装扩展、配置读不出来）当没找到：交给 config.mjs 照老规矩回落，并在 stderr 说一句。
 */
const EXTENSION_TAIL = ['设置', '插件数据', 'gemini-bridge', '扩展'];
/** 浏览器把加载过的扩展记在 LOCALAPPDATA 下面这两家的用户配置里。 */
const BROWSER_CONFIG_DIRS = [
  ['Google', 'Chrome', 'User Data'],
  ['Microsoft', 'Edge', 'User Data'],
];
/** 扩展的加载路径记在这两份文件里；Chrome 主要写 Secure Preferences，老版本只写 Preferences。 */
const BROWSER_CONFIG_FILES = ['Secure Preferences', 'Preferences'];
/** 用户配置文件夹：Default 和 Profile 1、Profile 2 这样排开的。 */
const PROFILE_DIR_NAME = /^(?:Default|Profile \d+)$/u;

/** 一份浏览器配置里记着的扩展加载路径；读不懂、没有这一段都当没有。 */
function extensionPathsOf(configText) {
  let config;
  try {
    config = JSON.parse(configText);
  } catch {
    return [];
  }
  const settings = config?.extensions?.settings;
  if (typeof settings !== 'object' || settings === null || Array.isArray(settings)) return [];
  const paths = [];
  for (const entry of Object.values(settings)) {
    if (typeof entry === 'object' && entry !== null && typeof entry['path'] === 'string') {
      paths.push(entry['path']);
    }
  }
  return paths;
}

/** 扩展路径反推风的数据文件夹：…/设置/插件数据/gemini-bridge/扩展 → …；不是这个位置给 undefined。 */
function dataFolderOfExtensionPath(extensionPath) {
  const parts = extensionPath
    .trim()
    .replace(/[\\/]+/gu, '/')
    .replace(/\/+$/u, '')
    .split('/');
  const tail = parts.slice(-EXTENSION_TAIL.length);
  if (tail.length !== EXTENSION_TAIL.length || tail.some((part, i) => part !== EXTENSION_TAIL[i])) {
    return undefined;
  }
  const folder = parts.slice(0, -EXTENSION_TAIL.length).join('/');
  return folder === '' ? undefined : resolve(folder);
}

/** 清单里的版本和版本名（版本名带代码指纹）：读不到给空，排最后。 */
function manifestOf(extensionDir) {
  try {
    const manifest = JSON.parse(readFileSync(join(extensionDir, 'manifest.json'), 'utf8'));
    return {
      version: typeof manifest?.version === 'string' ? manifest.version : '',
      name: typeof manifest?.version_name === 'string' ? manifest.version_name : '',
    };
  } catch {
    return { version: '', name: '' };
  }
}

/** 版本号逐段比大小：1.0.0.10 比 1.0.0.9 新；空版本排最后。 */
function compareVersions(left, right) {
  const partsOf = (value) =>
    value === '' ? [-1] : value.split('.').map((part) => Number(part) || 0);
  const a = partsOf(left);
  const b = partsOf(right);
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/** 挑最新的那份：认得扩展编号的优先，再按清单版本、版本名（含代码指纹）比，一样就照记的顺序。 */
function newerFirst(left, right) {
  if ((left.id === '') !== (right.id === '')) return left.id === '' ? 1 : -1;
  const byVersion = compareVersions(left.version, right.version);
  if (byVersion !== 0) return -byVersion;
  if (left.name === right.name) return 0;
  return left.name < right.name ? 1 : -1;
}

/** 浏览器配置里记着的全部扩展加载路径：Default 在前，Profile 按名字排。 */
function browserExtensionPaths(env) {
  const localAppData = typeof env['LOCALAPPDATA'] === 'string' ? env['LOCALAPPDATA'].trim() : '';
  if (localAppData === '') return [];
  const paths = [];
  for (const segments of BROWSER_CONFIG_DIRS) {
    const userData = join(localAppData, ...segments);
    let profiles;
    try {
      profiles = readdirSync(userData, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && PROFILE_DIR_NAME.test(entry.name))
        .map((entry) => entry.name)
        .sort((a, b) => (a === 'Default' ? -1 : b === 'Default' ? 1 : a.localeCompare(b)));
    } catch {
      continue;
    }
    for (const profile of profiles) {
      for (const file of BROWSER_CONFIG_FILES) {
        let text;
        try {
          text = readFileSync(join(userData, profile, file), 'utf8');
        } catch {
          continue;
        }
        paths.push(...extensionPathsOf(text));
      }
    }
  }
  return paths;
}

/**
 * 起连接器用的环境：风拉起连接器时带着 FENG_DATA_DIR，照它；
 * 没带就问浏览器实际加载的扩展在哪，认出已装风的数据文件夹就补成 FENG_DATA_DIR 用；
 * 都认不出来原样交回去，让 config.mjs 照老规矩回落（开发时的 运行数据、否则 Documents\\Gemini）。
 */
export function resolveConnectorEnv(env = process.env) {
  const given = typeof env['FENG_DATA_DIR'] === 'string' ? env['FENG_DATA_DIR'].trim() : '';
  if (given !== '') return { env, dataFolder: resolve(given) };
  // 浏览器可能记着好几份数据文件夹的扩展路径（换过安装位置、旧的那份还没删）：
  // 照顺序取第一份会写到浏览器没加载的那份，扩展就永远连不上，所以挑最新的那份写配对。
  const candidates = [];
  for (const extensionPath of browserExtensionPaths(env)) {
    const folder = dataFolderOfExtensionPath(extensionPath);
    if (folder === undefined || !existsSync(folder)) continue;
    if (candidates.some((item) => item.folder === folder)) continue;
    const extensionDir = dataFolderExtensionDir(folder);
    const manifest = manifestOf(extensionDir);
    candidates.push({
      folder,
      id: extensionIdOf(extensionDir),
      version: manifest.version,
      name: manifest.name,
    });
  }
  const best = candidates.sort(newerFirst)[0];
  if (best === undefined) return { env, dataFolder: undefined };
  return { env: { ...env, FENG_DATA_DIR: best.folder }, dataFolder: best.folder };
}

/** 没认出已装风的数据文件夹时说一句：这次配对写到了哪儿、怎么改。 */
export function fallbackNotice(stateDir) {
  return (
    '没找到已装风的数据文件夹（浏览器里还没装这个扩展，或浏览器配置读不出来）：' +
    '口令和配对先写到 ' +
    stateDir +
    '。装好扩展后重起一次连接器，或用 FENG_DATA_DIR 指定风的数据文件夹。'
  );
}

export async function main() {
  const prepared = resolveConnectorEnv();
  const config = parseConfig(process.argv.slice(2), prepared.env);
  if (prepared.dataFolder === undefined) {
    process.stderr.write(fallbackNotice(config.stateDir) + '\n');
  }
  const token = loadOrCreateToken(config.stateDir);
  const gateway = createGateway({ ...config, token });
  const server = await startGatewayStdio(gateway);
  let stopping = false;
  const stop = () => {
    // 幂等：信号和管道关闭可能前后脚都来，只收一次尾。
    if (stopping) return;
    stopping = true;
    void server
      .close()
      .catch(() => undefined)
      .finally(() => {
        void gateway
          .close()
          .catch(() => undefined)
          .finally(() => process.exit(0));
      });
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  // 客户端异常退出时常常只关管道、不发信号；MCP 的 stdio 传输不管输入结束，
  // 不在这里收尾，连接器会一直占着 18765 端口和定时器。
  process.stdin.once('end', stop);
  process.stdin.once('close', stop);
  return { gateway, server };
}

const invokedDirectly =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  main().catch((error) => {
    process.stderr.write((error instanceof Error ? error.message : String(error)) + '\n');
    process.exitCode = 1;
  });
}
