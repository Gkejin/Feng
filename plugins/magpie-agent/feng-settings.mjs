/**
 * 风设置（风的家里的 设置.json）里「模型」一段的看护：
 * 1. 旧版接入插件让 Magpie 写成 Anthropic 格式、地址去掉 /v1，风的联网参数从没带上；装载时改成 OpenAI 格式、地址带 /v1。
 * 2. 这一段被谁改了（多半是 Magpie 给风选模型时写的，它在自己的进程里写，风插不上手），都留一行日志：
 *    哪几项从什么变成什么；密钥只说换没换，不写值。
 * 纯函数和读写分开：读写一律经插件拿到的受限文件接口（ctx.fs），只放行风的家。
 */
import { createHash } from 'node:crypto';
import { MAGPIE_FENG_API } from './files.mjs';

/** 风设置文件名：和 apps/风 读的同一份。 */
export const FENG_SETTINGS_FILE = '设置.json';
/** 上次看到的模型一段（不含密钥原文）存在插件数据目录，关着风时被改的下次开时也能记一行。 */
export const SNAPSHOT_FILE = '风设置快照.json';
/** 隔多久看一眼设置文件：文件只有几百字，读一次不费事。 */
export const WATCH_INTERVAL_MS = 30_000;

/** 日志里逐项比的字段，照风设置里的写法。 */
const FIELDS = ['服务', '接口', '地址', '模型名', '联网搜索'];

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function slashed(path) {
  return path.replace(/\\/g, '/').replace(/\/+$/, '');
}

/** 风设置文件的位置。 */
export function fengSettingsPath(fengHome) {
  return `${slashed(fengHome)}/${FENG_SETTINGS_FILE}`;
}

/** 密钥只留一个短指纹：比得出换没换，日志和快照里都没有原文。 */
function keyDigest(key) {
  if (typeof key !== 'string' || key === '') return '';
  return createHash('sha256').update(key).digest('hex').slice(0, 12);
}

/** 从设置正文取模型一段的快照；读不懂返回 null。 */
export function modelSnapshotOf(text) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || !isRecord(parsed['模型'])) return null;
  const model = parsed['模型'];
  const snapshot = {};
  for (const field of FIELDS) {
    const value = model[field];
    snapshot[field] = typeof value === 'string' || typeof value === 'boolean' ? value : null;
  }
  snapshot['密钥指纹'] = keyDigest(model['密钥']);
  return snapshot;
}

function shown(value) {
  if (value === null || value === undefined || value === '') return '（空）';
  if (value === true) return '开';
  if (value === false) return '关';
  return String(value);
}

/** 两份快照差在哪：一项一句，「接口 A → B」；密钥只说换了。没差返回空数组。 */
export function describeModelChange(previous, next) {
  if (!isRecord(previous) || !isRecord(next)) return [];
  const parts = [];
  for (const field of FIELDS) {
    if (previous[field] !== next[field]) {
      parts.push(`${field} ${shown(previous[field])} → ${shown(next[field])}`);
    }
  }
  if (previous['密钥指纹'] !== next['密钥指纹']) parts.push('密钥换了');
  return parts;
}

/**
 * 旧版接入插件写出来的样子：服务是 magpie、接口是 Anthropic 格式。
 * 改成 OpenAI 格式，地址补上 /v1；别的字段一个不动。不是这个样子就返回 null。
 */
export function migratedSettingsText(text) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || !isRecord(parsed['模型'])) return null;
  const model = parsed['模型'];
  if (model['服务'] !== 'magpie' || model['接口'] !== 'anthropic-messages') return null;
  const address = typeof model['地址'] === 'string' ? model['地址'].trim().replace(/\/+$/, '') : '';
  if (!/^https?:\/\//iu.test(address)) return null;
  const next = {
    ...parsed,
    模型: {
      ...model,
      接口: MAGPIE_FENG_API,
      地址: address.endsWith('/v1') ? address : `${address}/v1`,
    },
  };
  return `${JSON.stringify(next, null, 2)}\n`;
}

/**
 * 看护器：check() 读一次设置，旧格式就改掉，模型一段变了就记一行。
 * fs 只放行风的家；dataFs 和 snapshotPath 是插件数据目录里的快照（绝对路径），没给就只在内存里比。
 */
export function createFengSettingsGuard({ fs, dataFs, snapshotPath, fengHome, log }) {
  const settingsPath = fengSettingsPath(fengHome);
  let last;
  let loaded = false;

  async function loadSnapshot() {
    if (loaded) return;
    loaded = true;
    if (!dataFs || !snapshotPath) return;
    try {
      if (!(await dataFs.exists(snapshotPath))) return;
      const stored = JSON.parse(await dataFs.readText(snapshotPath));
      if (isRecord(stored)) last = stored;
    } catch {
      // 快照坏了当没有：这次只记下现状，不报变动。
    }
  }

  async function saveSnapshot(snapshot) {
    last = snapshot;
    if (!dataFs || !snapshotPath) return;
    try {
      await dataFs.writeTextAtomic(snapshotPath, `${JSON.stringify(snapshot, null, 2)}\n`);
    } catch (error) {
      log('warn', `风设置快照没存上：${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async function check() {
    await loadSnapshot();
    if (!(await fs.exists(settingsPath))) return;
    let text = await fs.readText(settingsPath);
    const before = modelSnapshotOf(text);
    if (before === null) return;
    // 先报别人改的：上次看到的和这次读到的不一样，就是在风外面被改过。
    const outside = last === undefined ? [] : describeModelChange(last, before);
    if (outside.length > 0) {
      log(
        'info',
        `风设置的模型一段被改过：${outside.join('；')}（多半是 Magpie 给风选模型时写的）`,
      );
    }
    const migrated = migratedSettingsText(text);
    if (migrated !== null) {
      await fs.writeTextAtomic(settingsPath, migrated);
      text = migrated;
      const after = modelSnapshotOf(text);
      log(
        'info',
        `Magpie 换模型插件改了风设置的模型一段：${describeModelChange(before, after).join('；')}（OpenAI 格式的请求才带联网参数，Magpie 才会代搜）`,
      );
      await saveSnapshot(after);
      return;
    }
    if (last === undefined || outside.length > 0) await saveSnapshot(before);
  }

  return { check };
}
