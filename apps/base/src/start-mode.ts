import { createHash } from 'node:crypto';
import { readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import type { PluginManifest, SkippedPlugin, StartMode } from '@feng/contracts';
import { parseStartMode, START_MODE_ENV_KEY } from '@feng/contracts';

/**
 * 安全模式只装这四号插件：设置、基础界面、体检、管家。
 * 界面壳与内核靠它们才能起得来；其余插件文件都留在磁盘上，只是不装载（VS Code --disable-extensions 的做法）。
 */
export const SAFE_MODE_PLUGIN_IDS: readonly string[] = ['settings', 'ui-frame', 'health', 'butler'];

/** 「上次可用配置」落在数据目录下的这个文件名里。 */
export const LAST_GOOD_CONFIG_FILE_NAME = '上次可用配置.json';

/** 握手成功后还要稳定跑满这么久才记「上次可用」；10 秒，单测注入更短的值。 */
export const LAST_GOOD_STABLE_MS = 10_000;

/** e2e 造崩：基座装完插件就按这个退出码退出，壳据此走降档。 */
export const TEST_CRASH_EXIT_CODE = 70;
/** 要造崩的档位清单，逗号分隔，比如 `normal,last-good`。 */
export const TEST_CRASH_ENV_KEY = 'FENG_TEST_CRASH';
/** e2e 隐藏窗口标记：没有它，造崩变量一律不认。 */
export const E2E_HIDDEN_ENV_KEY = 'FENG_E2E_HIDDEN';

/** 算插件指纹时跳过的目录名。 */
const FINGERPRINT_SKIP_NAMES: readonly string[] = ['node_modules'];

export interface LastGoodPluginRecord {
  readonly id: string;
  readonly version: string;
  /** 清单文件 + server 目录下所有文件内容合起来（跳过 node_modules）的 SHA-256。 */
  readonly hash: string;
}

export interface LastGoodConfig {
  /** 写入时间，ISO 字符串。 */
  readonly writtenAt: string;
  readonly plugins: readonly LastGoodPluginRecord[];
}

export interface StartModeSelection {
  readonly mode: StartMode;
  /** 这一档真正要装上的插件。 */
  readonly manifests: readonly PluginManifest[];
  readonly skippedPlugins: readonly SkippedPlugin[];
  /** 每跳过一个插件一行，写明原因；由调用方逐行写日志。 */
  readonly skipReasons: readonly string[];
  /** 上次可用配置的写入时间（ISO）；没有这份配置时为空串。 */
  readonly lastGoodAt: string;
}

export interface PluginFingerprint {
  readonly version: string;
  /** 清单与 server 目录内容合起来的 SHA-256，十六进制。 */
  readonly hash: string;
}

/** 档位只从环境变量读，不传或不认识按正常档。 */
export function readStartMode(env: NodeJS.ProcessEnv = process.env): StartMode {
  return parseStartMode(env[START_MODE_ENV_KEY]);
}

async function listFiles(dir: string, skipNames: readonly string[]): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    // server 目录可以不存在：那就只算清单文件。
    return [];
  }
  const found: string[] = [];
  for (const entry of entries) {
    if (skipNames.includes(entry.name)) {
      continue;
    }
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      found.push(...(await listFiles(full, skipNames)));
    } else if (entry.isFile()) {
      found.push(full);
    }
  }
  return found;
}

function readManifestVersion(text: string): string {
  const parsed: unknown = (() => {
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return null;
    }
  })();
  if (typeof parsed !== 'object' || parsed === null) {
    return '';
  }
  const version = (parsed as Record<string, unknown>)['version'];
  return typeof version === 'string' ? version : '';
}

/**
 * 算一个插件的内容指纹：清单文件排第一，server 目录下的文件按相对路径排序后依次喂进去，
 * 每段都带上相对路径，免得改名或换位置后哈希不变。
 */
export async function fingerprintPlugin(pluginDir: string): Promise<PluginFingerprint> {
  const manifestPath = join(pluginDir, 'package.json');
  let manifestText: string;
  try {
    manifestText = await readFile(manifestPath, 'utf8');
  } catch {
    manifestText = '';
  }
  const serverFiles = (await listFiles(join(pluginDir, 'server'), FINGERPRINT_SKIP_NAMES)).sort(
    (left, right) => (left < right ? -1 : left > right ? 1 : 0),
  );
  const hash = createHash('sha256');
  for (const file of [manifestPath, ...serverFiles]) {
    const label = relative(pluginDir, file).split(sep).join('/');
    let content: Buffer;
    try {
      content = await readFile(file);
    } catch {
      content = Buffer.alloc(0);
    }
    hash.update(label);
    hash.update('\0');
    hash.update(content);
    hash.update('\0');
  }
  return { version: readManifestVersion(manifestText), hash: hash.digest('hex') };
}

function parseLastGoodConfig(value: unknown): LastGoodConfig | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const record = value as Record<string, unknown>;
  const writtenAt = record['writtenAt'];
  const rawPlugins: unknown = record['plugins'];
  if (typeof writtenAt !== 'string' || !Array.isArray(rawPlugins)) {
    return null;
  }
  const plugins: LastGoodPluginRecord[] = [];
  for (const item of rawPlugins as unknown[]) {
    if (typeof item !== 'object' || item === null) {
      return null;
    }
    const entry = item as Record<string, unknown>;
    const id = entry['id'];
    const version = entry['version'];
    const hash = entry['hash'];
    if (typeof id !== 'string' || typeof version !== 'string' || typeof hash !== 'string') {
      return null;
    }
    plugins.push({ id, version, hash });
  }
  return { writtenAt, plugins };
}

/** 没有这份文件、读不了、内容不是这个形状，一律当成「没有上次可用配置」。 */
export async function readLastGoodConfig(configPath: string): Promise<LastGoodConfig | null> {
  let text: string;
  try {
    text = await readFile(configPath, 'utf8');
  } catch {
    return null;
  }
  const parsed: unknown = (() => {
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return null;
    }
  })();
  return parseLastGoodConfig(parsed);
}

export interface WriteLastGoodOptions {
  readonly configPath: string;
  readonly pluginsDir: string;
  /** 这次真正装上的插件编号。 */
  readonly pluginIds: readonly string[];
  readonly now?: () => number;
}

/** 先写临时文件再改名，别留半份；改名是原子的，读到一半的配置文件不会出现在数据目录里。 */
export async function writeLastGoodConfig(options: WriteLastGoodOptions): Promise<LastGoodConfig> {
  const now = options.now ?? Date.now;
  const plugins: LastGoodPluginRecord[] = [];
  for (const id of options.pluginIds) {
    const fingerprint = await fingerprintPlugin(join(options.pluginsDir, id));
    plugins.push({ id, version: fingerprint.version, hash: fingerprint.hash });
  }
  const config: LastGoodConfig = { writtenAt: new Date(now()).toISOString(), plugins };
  const tempPath = `${options.configPath}.tmp-${process.pid}`;
  try {
    await writeFile(tempPath, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
    await rename(tempPath, options.configPath);
  } catch (error: unknown) {
    await rm(tempPath, { force: true }).catch(() => undefined);
    throw error;
  }
  return config;
}

export interface ScheduleLastGoodOptions extends WriteLastGoodOptions {
  readonly mode: StartMode;
  readonly delayMs?: number;
  readonly onError?: (error: unknown) => void;
}

/**
 * normal 档握手成功后开始计时，稳定跑满 delayMs 才写「上次可用配置」。
 * last-good 与 safe 档一律不写：那两档装的东西本来就不完整，记下来会把残缺当基线。
 * 返回取消函数，基座关停时清掉计时器。
 */
export function scheduleLastGoodWrite(options: ScheduleLastGoodOptions): () => void {
  if (options.mode !== 'normal') {
    return () => undefined;
  }
  const delayMs = options.delayMs ?? LAST_GOOD_STABLE_MS;
  const timer = setTimeout(() => {
    void writeLastGoodConfig(options).catch((error: unknown) => {
      options.onError?.(error);
    });
  }, delayMs);
  // 记配置不该拖着基座不退出：计时器不参与事件循环的存活判断。
  timer.unref();
  return () => {
    clearTimeout(timer);
  };
}

interface SelectionCore {
  readonly manifests: readonly PluginManifest[];
  readonly skippedPlugins: readonly SkippedPlugin[];
  readonly skipReasons: readonly string[];
}

/** 安全模式：只留名单里有的；名单里但没装的不管，其余每跳过一个都记原因。 */
function selectSafeMode(manifests: readonly PluginManifest[]): SelectionCore {
  const kept: PluginManifest[] = [];
  const skipped: SkippedPlugin[] = [];
  const reasons: string[] = [];
  for (const manifest of manifests) {
    if (SAFE_MODE_PLUGIN_IDS.includes(manifest.id)) {
      kept.push(manifest);
      continue;
    }
    skipped.push({ id: manifest.id, title: manifest.title });
    reasons.push(`插件「${manifest.title}」不在安全模式名单里，本次跳过。`);
  }
  return { manifests: kept, skippedPlugins: skipped, skipReasons: reasons };
}

export interface SelectStartPluginsOptions {
  readonly mode: StartMode;
  readonly pluginsDir: string;
  readonly manifests: readonly PluginManifest[];
  readonly configPath: string;
}

export async function selectStartPlugins(
  options: SelectStartPluginsOptions,
): Promise<StartModeSelection> {
  if (options.mode === 'normal') {
    return {
      mode: 'normal',
      manifests: options.manifests,
      skippedPlugins: [],
      skipReasons: [],
      lastGoodAt: '',
    };
  }
  if (options.mode === 'safe') {
    return { mode: 'safe', ...selectSafeMode(options.manifests), lastGoodAt: '' };
  }
  const config = await readLastGoodConfig(options.configPath);
  if (config === null) {
    // 没有基线可比，就退到最小集合：这比装一堆没验过的插件安全。
    const safe = selectSafeMode(options.manifests);
    return {
      mode: 'last-good',
      manifests: safe.manifests,
      skippedPlugins: safe.skippedPlugins,
      skipReasons: [
        `没有读到上次可用配置（${options.configPath}），改按安全模式装载。`,
        ...safe.skipReasons,
      ],
      lastGoodAt: '',
    };
  }
  const recorded = new Map(config.plugins.map((entry) => [entry.id, entry]));
  const kept: PluginManifest[] = [];
  const skipped: SkippedPlugin[] = [];
  const reasons: string[] = [];
  for (const manifest of options.manifests) {
    const previous = recorded.get(manifest.id);
    if (previous === undefined) {
      skipped.push({ id: manifest.id, title: manifest.title });
      reasons.push(`插件「${manifest.title}」不在上次可用配置里，本次跳过。`);
      continue;
    }
    const fingerprint = await fingerprintPlugin(join(options.pluginsDir, manifest.id));
    if (fingerprint.hash !== previous.hash) {
      skipped.push({ id: manifest.id, title: manifest.title });
      reasons.push(
        `插件「${manifest.title}」内容与上次可用配置不一致（${fingerprint.hash.slice(0, 12)} ≠ ${previous.hash.slice(0, 12)}），本次跳过。`,
      );
      continue;
    }
    kept.push(manifest);
  }
  return {
    mode: 'last-good',
    manifests: kept,
    skippedPlugins: skipped,
    skipReasons: reasons,
    lastGoodAt: config.writtenAt,
  };
}

/** 把一次装载选择压成「原因一句话」：取第一条跳过原因，去掉句尾句号；没有原因时按档位兜底。 */
export function summarizeStartModeReason(selection: StartModeSelection): string {
  const first = selection.skipReasons[0];
  const trimmed = first === undefined ? '' : first.trim().replace(/。$/, '');
  if (trimmed !== '') {
    return trimmed;
  }
  return selection.mode === 'safe'
    ? '按安全模式启动'
    : selection.mode === 'last-good'
      ? '按上次可用配置启动'
      : '';
}

/**
 * e2e 造崩开关。只在 FENG_E2E_HIDDEN=1 那次运行里认：
 * 正式运行时用户环境里万一残留同名变量，不能让真实应用装完插件就退出，所以必须有隐藏窗口标记双保险。
 */
export function shouldCrashForTest(mode: StartMode, env: NodeJS.ProcessEnv = process.env): boolean {
  if (env[E2E_HIDDEN_ENV_KEY] !== '1') {
    return false;
  }
  const raw = env[TEST_CRASH_ENV_KEY];
  if (raw === undefined) {
    return false;
  }
  return raw
    .split(',')
    .map((item) => item.trim())
    .includes(mode);
}

/** 配置文件路径按数据目录算，壳与基座用的是同一个数据根。 */
export function lastGoodConfigPath(dataDir: string): string {
  return join(dataDir, LAST_GOOD_CONFIG_FILE_NAME);
}
