import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

export const DEFAULT_PORT = 18765;
export const DEFAULT_MAX_TABS = 3;
export const DEFAULT_SITE = 'gemini';
export const BRIDGE_PATH = '/gemini-bridge';
export const REJECT_CLOSE_CODE = 4001;
export const TOKEN_BYTES = 32;
export const NOT_CONNECTED_ERROR = 'Chrome 里的 Gemini 扩展没连上：打开 Chrome，确认扩展已装、已开';

const CONNECTOR_DIR = dirname(fileURLToPath(import.meta.url));
/** 插件自带的扩展代码：同步到稳定目录的源头，换版后由它刷新。 */
export const SOURCE_EXTENSION_DIR = resolve(CONNECTOR_DIR, '..', 'extension');
/** 连接器版本：和 connector/client.mjs 对 MCP 报的版本一致；状态帧据此认出旧连接器。 */
export const CONNECTOR_VERSION = '1.0.0';
/** 找不到风的数据文件夹时，回答和口令/配对才回老地方。 */
export const DEFAULT_SAVE_DIR = join(homedir(), 'Documents', 'Gemini');
/** 用户自己的东西所在的「我的」：放规则、记忆、项目资料；程序不往里写（唯一例外是 Gemini 回答，见下）。 */
export const DATA_MY_DIR_NAME = '我的';
/** 「我的」下面 Gemini 回答的默认目录名。 */
export const MY_GEMINI_DIR_NAME = 'Gemini';
/** 打包后数据文件夹名，和 apps/shell/src/data-root.ts 同一套。 */
export const PACKAGED_DATA_ROOT_NAME = '数据';
/** 开发时数据文件夹名，和 apps/shell/src/data-root.ts 同一套。 */
export const DEV_DATA_ROOT_NAME = '运行数据';
/** 便携版「程序」文件夹名，和 apps/shell/src/portable-layout.ts 同一套。 */
export const PROGRAM_DIR_NAME = '程序';
/** 风的数据文件夹下面的「设置」：和 apps/shell/src/data-root.ts 同一布局。 */
export const DATA_SETTINGS_DIR_NAME = '设置';
/** 「设置」下面的「插件数据」，再下面按插件编号分一层。 */
export const DATA_PLUGIN_DIR_NAME = '插件数据';
/** 插件数据里放扩展的那一层：<数据>/设置/插件数据/gemini-bridge/扩展。 */
export const EXTENSION_SUBDIR_NAME = '扩展';
export const EXTENSION_PACKAGE_NAME = 'gemini-bridge';
/** 没有风时的回落：扩展目录在口令旁边的这两段下面。 */
export const EXTENSION_HOME_NAME = '.扩展';

/** 风的数据文件夹下面、这个插件自己管的数据层（口令、配对、扩展）：设置/插件数据/gemini-bridge。 */
export function dataFolderStateDir(dataFolder) {
  return join(dataFolder, DATA_SETTINGS_DIR_NAME, DATA_PLUGIN_DIR_NAME, EXTENSION_PACKAGE_NAME);
}

/**
 * 扩展的稳定目录：在风的数据文件夹里，Chrome 加载这一份，配对文件（src/bootstrap.js）也落在这儿。
 * 便携版的数据跟着风走，扩展就不落到 C 盘用户目录；换版只换「程序」，碰不到它。
 */
export function dataFolderExtensionDir(dataFolder) {
  return join(dataFolderStateDir(dataFolder), EXTENSION_SUBDIR_NAME);
}

/**
 * 风的用户默认回答目录：我的/Gemini。按规格，Gemini 回答默认落这里；
 * 口令和配对仍在 dataFolderStateDir，不跟着进「我的」。
 */
export function dataFolderMyGeminiDir(dataFolder) {
  return join(dataFolder, DATA_MY_DIR_NAME, MY_GEMINI_DIR_NAME);
}

/** 没有风的数据文件夹时的回落：扩展跟口令放同一处。 */
export function extensionHomeDir(saveDir) {
  return join(saveDir, EXTENSION_HOME_NAME, EXTENSION_PACKAGE_NAME);
}

/** 风的数据文件夹：风拉起连接器时随环境带下来；单独跑连接器时没有。 */
export function dataFolderFromEnv(env = process.env) {
  const value = env['FENG_DATA_DIR'];
  return typeof value === 'string' && value.trim() !== '' ? resolve(value.trim()) : undefined;
}

/**
 * 照风找数据文件夹的同一办法补上没带 FENG_DATA_DIR 的那一路：
 * 打包后 exe 在「程序」里，数据在上一级的 数据\；平铺版在 exe 旁边的 数据\；
 * 开发时在仓库根目录下的 运行数据\（仓库根由连接器自身位置推）。都找不到才回 undefined。
 * options 只给单测注入，运行时用当前的 exe 和连接器位置。
 */
export function findDataFolder(env = process.env, options = {}) {
  const fromEnv = dataFolderFromEnv(env);
  if (fromEnv !== undefined) return fromEnv;
  const exePath = typeof options.execPath === 'string' ? options.execPath : process.execPath;
  const exeDir = dirname(exePath);
  if (basename(exeDir) === PROGRAM_DIR_NAME) {
    return join(dirname(exeDir), PACKAGED_DATA_ROOT_NAME);
  }
  const besideExe = join(exeDir, PACKAGED_DATA_ROOT_NAME);
  if (existsSync(besideExe)) return besideExe;
  const connectorDir =
    typeof options.connectorDir === 'string' ? options.connectorDir : CONNECTOR_DIR;
  const devData = join(resolve(connectorDir, '..', '..', '..'), DEV_DATA_ROOT_NAME);
  return existsSync(devData) ? devData : undefined;
}

/** 默认回答目录：先找风的数据文件夹，找到就是 我的/Gemini，找不到才用 Documents\Gemini。 */
export function defaultSaveDir(env = process.env, options = {}) {
  const dataFolder = findDataFolder(env, options);
  return dataFolder === undefined ? DEFAULT_SAVE_DIR : dataFolderMyGeminiDir(dataFolder);
}

/** 默认口令/配对目录：找到风的数据文件夹就是 设置/插件数据/gemini-bridge，找不到才用 Documents\Gemini。 */
export function defaultStateDir(env = process.env, options = {}) {
  const dataFolder = findDataFolder(env, options);
  return dataFolder === undefined ? DEFAULT_SAVE_DIR : dataFolderStateDir(dataFolder);
}

function firstValue(argv, flag, env, name) {
  const at = argv.indexOf(flag);
  if (at >= 0) return argv[at + 1];
  const prefixed = argv.find((item) => item.startsWith(flag + '='));
  if (prefixed !== undefined) return prefixed.slice(flag.length + 1);
  const value = env[name];
  if (typeof value === 'string' && value.trim() !== '') return value.trim();
  return undefined;
}

export function parseConfig(argv = process.argv.slice(2), env = process.env) {
  const extensionArg = firstValue(argv, '--extension-dir', env, 'EXTENSION_DIR');
  const saveArg = firstValue(argv, '--save-dir', env, 'SAVE_DIR');
  const portArg = firstValue(argv, '--port', env, 'PORT');
  const maxTabsArg = firstValue(argv, '--max-tabs', env, 'MAX_TABS');
  const port = portArg === undefined ? DEFAULT_PORT : Number(portArg);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('端口不对：' + String(portArg));
  }
  const maxTabs = maxTabsArg === undefined ? DEFAULT_MAX_TABS : Number(maxTabsArg);
  if (!Number.isInteger(maxTabs) || maxTabs < 1) {
    throw new Error('并发数不对：' + String(maxTabsArg));
  }
  const dataFolder = findDataFolder(env);
  const saveDir = saveArg === undefined ? defaultSaveDir(env) : resolve(saveArg);
  // 口令/配对目录：显式 --save-dir / SAVE_DIR 时跟它走（老行为，单独调试和单测用）；
  // 否则默认在风的数据文件夹的 设置/插件数据/gemini-bridge，不随回答进「我的」。
  const stateDir = saveArg === undefined ? defaultStateDir(env) : saveDir;
  return {
    // 优先序：--extension-dir → 风的数据文件夹里的固定位置 → 没有风时跟口令放同一处
    // （没带 FENG_DATA_DIR 也照风的办法找数据文件夹；回答在 saveDir，口令/配对在 stateDir）。
    extensionDir:
      extensionArg !== undefined
        ? resolve(extensionArg)
        : dataFolder === undefined
          ? extensionHomeDir(saveDir)
          : dataFolderExtensionDir(dataFolder),
    saveDir,
    stateDir,
    port,
    maxTabs,
  };
}

export function tokenPath(stateDir) {
  return join(stateDir, '.连接器', '口令');
}

export function loadOrCreateToken(stateDir) {
  const file = tokenPath(stateDir);
  mkdirSync(dirname(file), { recursive: true });
  if (existsSync(file)) {
    const old = readFileSync(file, 'utf8').trim();
    if (old !== '') return old;
  }
  const token = randomBytes(TOKEN_BYTES).toString('hex');
  writeFileSync(file, token, { encoding: 'utf8', mode: 0o600 });
  return token;
}

/**
 * 配对记录：和口令放同一个目录，记下首次连上的扩展来源。
 * 记录里连口令一起存，换口令后旧记录按 token 失配自动作废，下次连接重新配对。
 */
export function pairedExtensionPath(stateDir) {
  return join(stateDir, '.连接器', '配对扩展');
}

export function loadPairedExtension(stateDir) {
  try {
    const record = JSON.parse(readFileSync(pairedExtensionPath(stateDir), 'utf8'));
    if (
      typeof record === 'object' &&
      record !== null &&
      !Array.isArray(record) &&
      typeof record['token'] === 'string' &&
      typeof record['extensionId'] === 'string' &&
      record['extensionId'] !== ''
    ) {
      return { token: record['token'], extensionId: record['extensionId'] };
    }
  } catch {
    // 没记过或文件坏了，都当作还没配对。
  }
  return undefined;
}

export function savePairedExtension(stateDir, token, extensionId) {
  const file = pairedExtensionPath(stateDir);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ token, extensionId }), {
    encoding: 'utf8',
    mode: 0o600,
  });
}

export function writeBootstrap(extensionDir, port, token) {
  const dir = join(extensionDir, 'src');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'bootstrap.js');
  const text =
    "self.FENG_BRIDGE = { url: 'ws://127.0.0.1:" +
    port +
    BRIDGE_PATH +
    "', token: '" +
    token +
    "' };";
  writeFileSync(file, text, 'utf8');
  return file;
}

/** 配对文件是配对结果，同步代码时不碰它，否则换版会把「连回哪个连接器」抹掉。 */
const BOOTSTRAP_REL = join('src', 'bootstrap.js');

/**
 * 把插件自带的扩展代码同步到稳定目录：换版只换「程序」里那份，稳定目录里的代码按新版刷新，
 * 配对文件原样留着。只覆盖内容变了的同名文件，不删稳定目录里多出来的东西。
 */
export function syncExtension(sourceDir, targetDir) {
  const source = resolve(sourceDir);
  const target = resolve(targetDir);
  if (source === target || !existsSync(source)) return { dir: target, copied: 0 };
  let copied = 0;
  const walk = (rel) => {
    for (const entry of readdirSync(join(source, rel), { withFileTypes: true })) {
      const childRel = rel === '' ? entry.name : join(rel, entry.name);
      const to = join(target, childRel);
      if (entry.isDirectory()) {
        mkdirSync(to, { recursive: true });
        walk(childRel);
        continue;
      }
      if (!entry.isFile() || childRel === BOOTSTRAP_REL) continue;
      const next = readFileSync(join(source, childRel));
      if (existsSync(to) && readFileSync(to).equals(next)) continue;
      mkdirSync(dirname(to), { recursive: true });
      writeFileSync(to, next);
      copied += 1;
    }
  };
  walk('');
  return { dir: target, copied };
}

export function sanitizeFileNamePart(text) {
  const head = [...String(text ?? '')].slice(0, 20).join('');
  const cleaned = head
    .replace(/[<>:"/\\|?*\p{Cc}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/, '');
  return cleaned === '' ? '无提示词' : cleaned;
}

function pad(value) {
  return String(value).padStart(2, '0');
}

export function isSite(value) {
  return value === 'gemini' || value === 'search';
}

/** 文件名前缀和 Markdown 标题用的站名。 */
export function siteLabel(site) {
  return site === 'search' ? '谷歌搜索' : 'Gemini';
}

export function markdownPath(saveDir, prompt, now = new Date(), site = DEFAULT_SITE) {
  const date = now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate());
  const time = pad(now.getHours()) + '-' + pad(now.getMinutes());
  const part = sanitizeFileNamePart(prompt);
  const prefix = siteLabel(site);
  let file = join(saveDir, date, time + ' ' + prefix + ' ' + part + '.md');
  let n = 2;
  while (existsSync(file)) {
    file = join(saveDir, date, time + ' ' + prefix + ' ' + part + '-' + n + '.md');
    n += 1;
  }
  return file;
}

export function saveAnswer(saveDir, fields, now = new Date()) {
  const site = isSite(fields.site) ? fields.site : DEFAULT_SITE;
  const file = markdownPath(saveDir, fields.prompt, now, site);
  mkdirSync(dirname(file), { recursive: true });
  const links =
    Array.isArray(fields.links) && fields.links.length > 0
      ? fields.links.map((link, i) => '- [' + (i + 1) + '] ' + String(link)).join('\n')
      : '（无）';
  const stamp =
    now.getFullYear() +
    '-' +
    pad(now.getMonth() + 1) +
    '-' +
    pad(now.getDate()) +
    ' ' +
    pad(now.getHours()) +
    ':' +
    pad(now.getMinutes());
  const md = [
    '# ' + siteLabel(site) + ' 回答',
    '',
    '- 时间：' + stamp,
    '- 站：' + (site === 'search' ? '谷歌搜索 AI 模式' : 'Gemini 网页版'),
    ...(site === 'search' ? [] : ['- 深度研究：' + (fields.deepResearch === true ? '是' : '否')]),
    '',
    '## 提示词',
    '',
    String(fields.prompt ?? ''),
    '',
    '## 回答',
    '',
    String(fields.answer ?? ''),
    '',
    '## 引用链接',
    '',
    links,
    '',
  ].join('\n');
  writeFileSync(file, md, 'utf8');
  return file;
}
