import { Buffer } from 'node:buffer';
import { createHash, randomBytes } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';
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
  // 题来了扩展没连上就后台开 Chrome、用完关掉（browser.mjs）；--no-auto-browser 或 GEMINI_AUTO_BROWSER=0 关掉这项。
  const autoBrowserArg = argv.includes('--no-auto-browser') ? '0' : env['GEMINI_AUTO_BROWSER'];
  const autoBrowser = !(
    typeof autoBrowserArg === 'string' && /^(0|false|off|no)$/i.test(autoBrowserArg.trim())
  );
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
    // 显式给了端口（--port / PORT）就只用它；没给就按「记下的端口，没记过用 18765」走，被占自动换。
    portFixed: portArg !== undefined,
    maxTabs,
    autoBrowser,
  };
}

export function tokenPath(stateDir) {
  return join(stateDir, '.连接器', '口令');
}

/**
 * 插件设置（风设置页的开关写，连接器每次交题读）：keepChats 为 true 时用完留着 Gemini 里的会话；
 * 默认 false = 用完当即删掉，避免堆积自动化查询会话，需要留存可在设置里开启。
 */
export function pluginSettingsPath(stateDir) {
  return join(stateDir, '.连接器', '设置.json');
}

/** 用完留不留会话：GEMINI_KEEP_CHATS 给了就照它（1/true/yes/on 为留），否则读设置文件，读不到按默认删。 */
export function loadKeepChats(stateDir, env = process.env) {
  const override = env['GEMINI_KEEP_CHATS'];
  if (typeof override === 'string' && override.trim() !== '') {
    return /^(1|true|yes|on)$/i.test(override.trim());
  }
  if (typeof stateDir !== 'string' || stateDir === '') return false;
  try {
    const settings = JSON.parse(readFileSync(pluginSettingsPath(stateDir), 'utf8'));
    return settings !== null && typeof settings === 'object' && settings.keepChats === true;
  } catch {
    return false;
  }
}

/** 默认端口被别的程序占着时最多往后试这么多个空端口。 */
export const PORT_FALLBACK_SPAN = 20;

/**
 * 这份数据在用的端口：默认 18765 被别的程序占着时，连接器自己换到空端口并记在这里，
 * 扩展照配对文件、同一台电脑上的其它连接器和风的设置页照这份记录找过来，用户不用设。
 */
export function portRecordPath(stateDir) {
  return join(stateDir, '.连接器', '端口');
}

export function loadRecordedPort(stateDir) {
  const file = portRecordPath(stateDir);
  if (!existsSync(file)) return undefined;
  try {
    const text = readFileSync(file, 'utf8').trim();
    if (!/^\d+$/.test(text)) return undefined;
    const port = Number(text);
    return port >= 1024 && port <= 65535 ? port : undefined;
  } catch {
    return undefined;
  }
}

export function saveRecordedPort(stateDir, port) {
  const file = portRecordPath(stateDir);
  mkdirSync(dirname(file), { recursive: true });
  // 先写临时文件再改名：直接覆盖写到一半被杀会留下截断的数（18766 截成 1876，正好在
  // 1024 到 65535 之间被当合法端口），别人照旧记录找过来就跑到错的端口；改名失败旧记录原样。
  const tmp = file + '.' + randomBytes(4).toString('hex') + '.tmp';
  try {
    writeFileSync(tmp, String(port), 'utf8');
    renameSync(tmp, file);
  } catch (error) {
    try {
      unlinkSync(tmp);
    } catch {
      // 临时文件还没建起来就没什么可清。
    }
    throw error;
  }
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
/** 清单单独写：版本号按代码指纹改过，不能原样复制。 */
const MANIFEST_NAME = 'manifest.json';
/** 代码版本文件：稳定目录里由同步写，后台脚本载入它、握手时报出来，连接器据此认出 Chrome 还在跑旧代码。 */
const BUILD_REL = join('src', 'build.js');

/**
 * 算不算扩展代码：只有清单和 src 下的 .js、.html。README.md、.gitignore 这类说明文件
 * 改了也不该让扩展重载——否则指纹一变，清单版本就加一、下次后台开 Chrome 多开一页换新代码页；
 * 它们也不该被复制进稳定目录。配对文件、版本文件由连接器另写，单测文件 Chrome 用不上，都不算。
 */
function isExtensionCode(rel) {
  if (rel === MANIFEST_NAME) return true;
  if (!rel.startsWith('src' + sep)) return false;
  if (!/\.(?:js|html)$/.test(rel)) return false;
  return rel !== BOOTSTRAP_REL && rel !== BUILD_REL && !/\.test\.[cm]?js$/.test(rel);
}

/**
 * 握手比对用的代码版本：清单版本加代码指纹，「1.0.0.3+abc123def456」。
 * 只比清单版本不够：稳定目录里的清单丢了（被删、写坏），计数就从 1.0.0.1 重数，
 * 正好撞上 Chrome 里旧代码当年的版本号，握手会误当成新代码已生效；带上指纹，代码不同就对不上。
 */
export function buildStamp(version, fingerprint) {
  const head = String(version ?? '');
  const tail = String(fingerprint ?? '');
  return tail === '' ? head : head + '+' + tail;
}

/**
 * 两个代码版本（「清单版本+代码指纹」）是不是同一份代码：两边都带指纹就只比指纹，不比清单版本。
 * 清单版本只是逼 Chrome 重新注册用的计数，会因为稳定目录的清单被重写而回退
 * （2026-12-15 冷启动：Chrome 报 1.0.0.4+b998d42a6b47，稳定目录是 1.0.0.1+b998d42a6b47，
 * 同一份代码被当成旧代码，白白重载一次，还提示用户重启 Chrome）。缺指纹的老写法照旧整串比。
 */
export function sameCodeBuild(a, b) {
  const left = String(a ?? '');
  const right = String(b ?? '');
  if (left === right) return true;
  const fingerprintOf = (build) => {
    const at = build.lastIndexOf('+');
    return at < 0 ? '' : build.slice(at + 1);
  };
  const l = fingerprintOf(left);
  const r = fingerprintOf(right);
  return l !== '' && l === r;
}

/** 写稳定目录的 src/build.js：self.FENG_BUILD = '<版本>+<指纹>'。内容没变不重写。 */
export function writeBuildFile(extensionDir, build) {
  const file = join(extensionDir, BUILD_REL);
  const text = "self.FENG_BUILD = '" + String(build).replace(/[^0-9a-f.+]/g, '') + "';\n";
  if (existsSync(file) && readFileSync(file, 'utf8') === text) return false;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text, 'utf8');
  return true;
}

/** 按清单里固定的 key 算扩展编号（Chrome 的算法：公钥 SHA-256 前 32 位十六进制换成 a–p）。 */
export function extensionIdOf(extensionDir) {
  try {
    const manifest = JSON.parse(readFileSync(join(extensionDir, MANIFEST_NAME), 'utf8'));
    if (typeof manifest.key !== 'string' || manifest.key === '') return '';
    const hex = createHash('sha256').update(Buffer.from(manifest.key, 'base64')).digest('hex');
    return Array.from(hex.slice(0, 32), (c) => String.fromCharCode(97 + parseInt(c, 16))).join('');
  } catch {
    return '';
  }
}

/** 换新代码页：Chrome 还在跑旧后台代码时，下次后台开 Chrome 拿它当起始页，让扩展重载换新。 */
export function reloadPageUrl(extensionDir) {
  const id = extensionIdOf(extensionDir);
  return id === '' ? '' : 'chrome-extension://' + id + '/src/reload.html';
}

/**
 * 扩展手上有题、先不重载时回给连接器的那一帧的类型：连接器记下来，等题收完再补发 reload。
 * 扩展的 service-worker.js 是普通脚本、引不了这里，那边同名常量 RELOAD_DEFERRED_TYPE 照这个值写。
 */
export const RELOAD_DEFERRED_TYPE = 'reload-deferred';

/** 记下 Chrome 里确实已经在跑的扩展代码版本（握手报上来的，版本加指纹），没跑上新版时下次开浏览器先换新。 */
export function runningBuildPath(stateDir) {
  return join(stateDir, '.连接器', '扩展生效版本');
}

export function loadRunningBuild(stateDir) {
  try {
    return readFileSync(runningBuildPath(stateDir), 'utf8').trim();
  } catch {
    return '';
  }
}

export function saveRunningBuild(stateDir, version) {
  const file = runningBuildPath(stateDir);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, String(version), 'utf8');
}

/**
 * 扩展代码指纹：源目录里除配对文件外每个文件的相对路径和内容，按路径排好取 SHA-256 前 12 位。
 */
export function extensionFingerprint(sourceDir) {
  const source = resolve(sourceDir);
  const files = [];
  const walk = (rel) => {
    for (const entry of readdirSync(join(source, rel), { withFileTypes: true })) {
      const childRel = rel === '' ? entry.name : join(rel, entry.name);
      if (entry.isDirectory()) {
        walk(childRel);
        continue;
      }
      if (entry.isFile() && isExtensionCode(childRel)) files.push(childRel);
    }
  };
  walk('');
  files.sort();
  const hash = createHash('sha256');
  for (const rel of files) {
    hash.update(rel.split(sep).join('/'));
    hash.update('\0');
    hash.update(readFileSync(join(source, rel)));
    hash.update('\0');
  }
  return hash.digest('hex').slice(0, 12);
}

/** 清单 version_name 里括号中的指纹：「1.0.0 (abc123def456)」→ abc123def456。 */
function fingerprintOfVersionName(name) {
  const match = /\(([0-9a-f]{12})\)\s*$/.exec(String(name ?? ''));
  return match === null ? '' : match[1];
}

/**
 * 稳定目录里清单的版本：源清单版本后面加一段计数（1.0.0 → 1.0.0.N），代码指纹变了 N 加一。
 * Chrome 对版本号没变的解包扩展，重开浏览器也一直用注册时缓存的后台脚本
 * （2026-12-09 实测：12-07 加的流水转发到 12-09 还没生效），版本一变才按新代码重新注册。
 */
export function nextExtensionVersion(sourceVersion, previous, fingerprint) {
  const base = String(sourceVersion || '1.0.0');
  const prevVersion = typeof previous?.version === 'string' ? previous.version : '';
  const sameLine = prevVersion.startsWith(base + '.');
  if (sameLine && previous.fingerprint === fingerprint) return prevVersion;
  const tail = sameLine ? Number(prevVersion.slice(base.length + 1)) : 0;
  const count = Number.isInteger(tail) && tail >= 0 ? tail : 0;
  return base + '.' + Math.min(count + 1, 65535);
}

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
      if (!entry.isFile() || !isExtensionCode(childRel) || childRel === MANIFEST_NAME) {
        continue;
      }
      const next = readFileSync(join(source, childRel));
      if (existsSync(to) && readFileSync(to).equals(next)) continue;
      mkdirSync(dirname(to), { recursive: true });
      writeFileSync(to, next);
      copied += 1;
    }
  };
  walk('');
  const version = writeVersionedManifest(source, target);
  if (version.changed) copied += 1;
  const build = version.version === '' ? '' : buildStamp(version.version, version.fingerprint);
  if (build !== '' && writeBuildFile(target, build)) copied += 1;
  // build 只在有清单时带：没清单就没有代码版本，老读法照旧只看 version。
  return build === ''
    ? { dir: target, copied, version: version.version }
    : { dir: target, copied, version: version.version, build };
}

/** 写稳定目录的清单：源清单照抄，只把 version 换成带计数的版本、version_name 记下代码指纹。 */
function writeVersionedManifest(source, target) {
  const from = join(source, MANIFEST_NAME);
  if (!existsSync(from)) return { version: '', fingerprint: '', changed: false };
  const manifest = JSON.parse(readFileSync(from, 'utf8'));
  const to = join(target, MANIFEST_NAME);
  let previous;
  try {
    const old = JSON.parse(readFileSync(to, 'utf8'));
    previous = { version: old.version, fingerprint: fingerprintOfVersionName(old.version_name) };
  } catch {
    previous = undefined;
  }
  const fingerprint = extensionFingerprint(source);
  const version = nextExtensionVersion(manifest.version, previous, fingerprint);
  const text =
    JSON.stringify(
      { ...manifest, version, version_name: String(manifest.version) + ' (' + fingerprint + ')' },
      null,
      2,
    ) + '\n';
  if (existsSync(to) && readFileSync(to, 'utf8') === text) {
    return { version, fingerprint, changed: false };
  }
  mkdirSync(target, { recursive: true });
  writeFileSync(to, text, 'utf8');
  return { version, fingerprint, changed: true };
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
    ...(Array.isArray(fields.attachments) && fields.attachments.length > 0
      ? ['- 附件：' + fields.attachments.map((name) => String(name)).join('、')]
      : []),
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
