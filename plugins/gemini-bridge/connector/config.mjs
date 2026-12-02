import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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
const DEFAULT_EXTENSION_DIR = resolve(CONNECTOR_DIR, '..', 'extension');
const DEFAULT_SAVE_DIR = join(homedir(), 'Documents', 'Gemini');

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
  return {
    extensionDir: extensionArg === undefined ? DEFAULT_EXTENSION_DIR : resolve(extensionArg),
    saveDir: saveArg === undefined ? DEFAULT_SAVE_DIR : resolve(saveArg),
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
