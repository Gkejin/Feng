import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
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
/** 没有风时口令和落盘的默认位置：单独跑连接器的人还照老地方用。 */
export const DEFAULT_SAVE_DIR = join(homedir(), 'Documents', 'Gemini');
/** 风的数据文件夹下面的「设置」：和 apps/shell/src/data-root.ts 同一布局。 */
export const DATA_SETTINGS_DIR_NAME = '设置';
/** 「设置」下面的「插件数据」，再下面按插件编号分一层。 */
export const DATA_PLUGIN_DIR_NAME = '插件数据';
/** 插件数据里放扩展的那一层：<数据>/设置/插件数据/gemini-bridge/扩展。 */
export const EXTENSION_SUBDIR_NAME = '扩展';
export const EXTENSION_PACKAGE_NAME = 'gemini-bridge';
/** 没有风时的回落：扩展目录在口令旁边的这两段下面。 */
export const EXTENSION_HOME_NAME = '.扩展';

/**
 * 扩展的稳定目录：在风的数据文件夹里，Chrome 加载这一份，配对文件（src/bootstrap.js）也落在这儿。
 * 便携版的数据跟着风走，扩展就不落到 C 盘用户目录；换版只换「程序」，碰不到它。
 */
export function dataFolderExtensionDir(dataFolder) {
  return join(
    dataFolder,
    DATA_SETTINGS_DIR_NAME,
    DATA_PLUGIN_DIR_NAME,
    EXTENSION_PACKAGE_NAME,
    EXTENSION_SUBDIR_NAME,
  );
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
  const saveDir = saveArg === undefined ? DEFAULT_SAVE_DIR : resolve(saveArg);
  const dataFolder = dataFolderFromEnv(env);
  return {
    // 优先序：--extension-dir → 风的数据文件夹里的固定位置 → 没有风时跟口令放同一处
    // （--save-dir 换了，配对文件也跟着走，不会两处各写一份）。
    extensionDir:
      extensionArg !== undefined
        ? resolve(extensionArg)
        : dataFolder === undefined
          ? extensionHomeDir(saveDir)
          : dataFolderExtensionDir(dataFolder),
    saveDir,
    port,
    maxTabs,
  };
}

export function tokenPath(saveDir) {
  return join(saveDir, '.连接器', '口令');
}

export function loadOrCreateToken(saveDir) {
  const file = tokenPath(saveDir);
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
export function pairedExtensionPath(saveDir) {
  return join(saveDir, '.连接器', '配对扩展');
}

export function loadPairedExtension(saveDir) {
  try {
    const record = JSON.parse(readFileSync(pairedExtensionPath(saveDir), 'utf8'));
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

export function savePairedExtension(saveDir, token, extensionId) {
  const file = pairedExtensionPath(saveDir);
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
