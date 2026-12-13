/**
 * 管家能力清单：固定 6 条，运行时不能增删。
 * 只读工具（读日志、跑体检、读 ACP 流量检查器的记录、读设置）不用确认；
 * 写工具（改一项设置、开关一个插件）每次都要出确认卡。
 *
 * 这个文件只描述会碰哪些设置项和目录，不执行工具，也不调模型。
 */

export const BUTLER_TOOL_COUNT = 6;
export const ALLOWLIST_RE = /^\s*id: '(BUTLER-[0-9]{3})'/gm;

export const SETTINGS_DB_PATH = '运行数据/缓存/设置/settings.db';
export const DISABLED_PLUGINS_SETTING_KEY = 'plugins.disabled';
export const LOG_DIR = '运行数据/缓存/日志';
export const ACP_TRAFFIC_DIR = '运行数据/缓存/插件数据/acp-driver';
export const PLUGINS_DIR = 'plugins';

export const ALLOWED_SETTING_KEYS = Object.freeze([
  'theme',
  'plugins.disabled',
  'reading.fontSize',
  'reading.lineHeight',
  'reading.maxWidth',
  'reading.lineFocus',
  'notify.mode',
  'notify.sound',
  'notify.quietHours',
  'notify.taskCompletion',
  'wakeLock.enabled',
  'memory.shareAcrossGroups',
  'memory.loadRules',
  'memory.rulesPath',
  'dispatch.builtinTakesFengPins',
]);

export const ALLOWED_PLUGIN_IDS = Object.freeze([
  'health',
  'settings',
  'ui-frame',
  'dispatch-rules',
]);

export const PROTECTED_PLUGIN_IDS = Object.freeze(['butler', 'health', 'settings', 'ui-frame']);

/** 停用清单只留非空插件编号，去重，并剔除不能停的基础插件。 */
export function normalizeDisabledPluginIds(value) {
  if (!Array.isArray(value)) {
    return [];
  }
  const ids = new Set();
  for (const item of value) {
    if (typeof item !== 'string' || item.trim() === '' || PROTECTED_PLUGIN_IDS.includes(item)) {
      continue;
    }
    ids.add(item);
  }
  return [...ids];
}

const ALLOWED_DIRECTORIES = Object.freeze([LOG_DIR, ACP_TRAFFIC_DIR]);

const ENTRY_FIELDS = ['id', 'name', 'description', 'access', 'requiresConfirmation', 'touch'];

function validateEntry(entry, index) {
  const label = `能力清单[${index + 1}]`;
  for (const field of ENTRY_FIELDS) {
    if (!(field in entry)) {
      throw new Error(`${label} 缺少字段 ${field}`);
    }
  }
  if (typeof entry.id !== 'string' || !/^BUTLER-[0-9]{3}$/.test(entry.id)) {
    throw new Error(`${label} 的 id 格式不合法`);
  }
  if (entry.access !== 'read' && entry.access !== 'write') {
    throw new Error(`${label} 的 access 必须是 read 或 write`);
  }
  if (typeof entry.requiresConfirmation !== 'boolean') {
    throw new Error(`${label} 的 requiresConfirmation 必须是布尔值`);
  }
  if (entry.access === 'write' && entry.requiresConfirmation !== true) {
    throw new Error(`${label} 是写工具，必须要求确认`);
  }
  if (entry.access === 'read' && entry.requiresConfirmation !== false) {
    throw new Error(`${label} 是只读工具，不能要求确认`);
  }
  if (!Array.isArray(entry.touch) || entry.touch.length === 0) {
    throw new Error(`${label} 的 touch 必须列出会碰的设置项或目录`);
  }
  for (const item of entry.touch) {
    const kind = item?.kind;
    const valid =
      (kind === 'settingKey' && ALLOWED_SETTING_KEYS.includes(item.value)) ||
      (kind === 'settingKeyGroup' && item.value === 'ALLOWED_SETTING_KEYS') ||
      (kind === 'pluginSetting' && ALLOWED_PLUGIN_IDS.includes(item.value)) ||
      (kind === 'pluginSettingGroup' && item.value === 'ALLOWED_PLUGIN_IDS') ||
      (kind === 'settingFile' && item.value === SETTINGS_DB_PATH) ||
      (kind === 'directory' && ALLOWED_DIRECTORIES.includes(item.value)) ||
      (kind === 'pluginDirectory' &&
        ALLOWED_PLUGIN_IDS.some((id) => item.value === `${PLUGINS_DIR}/${id}`)) ||
      (kind === 'pluginManifest' &&
        ALLOWED_PLUGIN_IDS.some((id) => item.value === `${PLUGINS_DIR}/${id}/package.json`)) ||
      (kind === 'pluginManifestGroup' && item.value === 'ALLOWED_PLUGIN_IDS/package.json');
    if (!valid) {
      throw new Error(`${label} 的 touch 含清单外项目：${String(item?.value)}`);
    }
  }
  return Object.freeze({
    id: entry.id,
    name: entry.name,
    description: entry.description,
    access: entry.access,
    requiresConfirmation: entry.requiresConfirmation,
    touch: Object.freeze([...entry.touch].map((item) => Object.freeze({ ...item }))),
  });
}

/** 一条 grep 能列全：下面每条都以 `    id: 'BUTLER-...'` 开头。 */
export const BUTLER_ALLOWLIST = Object.freeze(
  [
    {
      id: 'BUTLER-001',
      name: '读运行日志',
      description: '只读基座与插件的运行日志，帮助定位报错。',
      access: 'read',
      requiresConfirmation: false,
      touch: Object.freeze([{ kind: 'directory', value: LOG_DIR }]),
    },
    {
      id: 'BUTLER-002',
      name: '跑体检',
      description: '调用体检插件做一次只读检查，不改设置、不装命令行。',
      access: 'read',
      requiresConfirmation: false,
      touch: Object.freeze([{ kind: 'pluginDirectory', value: 'plugins/health' }]),
    },
    {
      id: 'BUTLER-003',
      name: '读 ACP 流量检查器记录',
      description: '只读 ACP 流量检查器留下的记录，不修改和清空记录。',
      access: 'read',
      requiresConfirmation: false,
      touch: Object.freeze([{ kind: 'directory', value: ACP_TRAFFIC_DIR }]),
    },
    {
      id: 'BUTLER-004',
      name: '读设置',
      description: '只读设置库里的当前值，不写入。',
      access: 'read',
      requiresConfirmation: false,
      touch: Object.freeze([{ kind: 'settingFile', value: SETTINGS_DB_PATH }]),
    },
    {
      id: 'BUTLER-005',
      name: '改一项设置',
      description: '改一项已列入清单的设置，确认卡列出旧值、新值和设置库路径。',
      access: 'write',
      requiresConfirmation: true,
      touch: Object.freeze([
        { kind: 'settingKeyGroup', value: 'ALLOWED_SETTING_KEYS' },
        { kind: 'settingFile', value: SETTINGS_DB_PATH },
      ]),
    },
    {
      id: 'BUTLER-006',
      name: '开关一个插件',
      description: '开关一个已列入清单的插件；确认后写入停用清单，立即生效。',
      access: 'write',
      requiresConfirmation: true,
      touch: Object.freeze([
        { kind: 'settingKey', value: DISABLED_PLUGINS_SETTING_KEY },
        { kind: 'settingFile', value: SETTINGS_DB_PATH },
      ]),
    },
  ].map(validateEntry),
);

const TOOLS_BY_ID = new Map(BUTLER_ALLOWLIST.map((tool) => [tool.id, tool]));

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function reject(reason) {
  return { ok: false, reason };
}

function normalizePath(value) {
  if (typeof value !== 'string' || value.trim() === '' || value.includes('\0')) {
    return null;
  }
  if (/^[A-Za-z]:/.test(value) || value.startsWith('/') || value.startsWith('\\')) {
    return null;
  }
  const segments = value.replace(/\\/g, '/').split('/');
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    return null;
  }
  return segments.join('/');
}

function formatValue(value) {
  if (value === undefined) {
    return '未提供';
  }
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function planSettingChange(tool, params) {
  const record = isRecord(params) ? params : {};
  const key = record['key'];
  if (typeof key !== 'string' || key === '') {
    return reject('改设置必须提供非空的设置项 key');
  }
  if (!ALLOWED_SETTING_KEYS.includes(key)) {
    return reject(`设置项 ${key} 不在管家能力清单内，不能改`);
  }
  if (key === DISABLED_PLUGINS_SETTING_KEY) {
    return reject('插件停用清单必须通过 BUTLER-006 开关插件，不能用改设置工具直接改');
  }
  if (!('oldValue' in record) || !('newValue' in record)) {
    return reject('确认卡必须提供要改设置项的旧值和新值');
  }
  const pathsInput = record['paths'] ?? [SETTINGS_DB_PATH];
  const paths = Array.isArray(pathsInput) ? pathsInput : [pathsInput];
  if (paths.length === 0) {
    return reject('确认卡必须列出这次会碰的具体路径');
  }
  const normalized = [];
  for (const raw of paths) {
    const path = normalizePath(raw);
    if (path === null) {
      return reject(`路径 ${String(raw)} 不合法：只接受清单内的相对路径`);
    }
    if (path !== SETTINGS_DB_PATH) {
      return reject(`目录或文件 ${path} 不在管家能力清单内，不能写入`);
    }
    normalized.push(path);
  }
  return {
    ok: true,
    toolId: tool.id,
    confirmationRequired: true,
    summary: `确认改设置：${key}`,
    settings: [
      {
        key,
        label: key,
        oldValue: record['oldValue'],
        newValue: record['newValue'],
        oldValueText: formatValue(record['oldValue']),
        newValueText: formatValue(record['newValue']),
      },
    ],
    paths: normalized,
  };
}

function planPluginToggle(tool, params) {
  const record = isRecord(params) ? params : {};
  const pluginId = record['pluginId'];
  if (typeof pluginId !== 'string' || pluginId === '') {
    return reject('开关插件必须提供非空的 pluginId');
  }
  if (!ALLOWED_PLUGIN_IDS.includes(pluginId)) {
    return reject(`插件 ${pluginId} 不在管家能力清单内，不能开关或安装`);
  }
  if (typeof record['enabled'] !== 'boolean') {
    return reject('开关插件必须提供布尔值 enabled');
  }
  if (!record['enabled'] && PROTECTED_PLUGIN_IDS.includes(pluginId)) {
    return reject(`插件 ${pluginId} 是基础插件，不能被停用`);
  }
  if (!Array.isArray(record['oldDisabled']) || !Array.isArray(record['newDisabled'])) {
    return reject('确认卡必须提供插件停用清单的旧值和新值');
  }
  const oldDisabled = normalizeDisabledPluginIds(record['oldDisabled']);
  const newDisabled = normalizeDisabledPluginIds(record['newDisabled']);
  if (
    record['oldDisabled'].some((item) => typeof item !== 'string') ||
    record['newDisabled'].some((item) => typeof item !== 'string')
  ) {
    return reject('插件停用清单只能填插件编号文字');
  }
  const expected = record['enabled']
    ? oldDisabled.filter((id) => id !== pluginId)
    : [...new Set([...oldDisabled, pluginId])];
  if (JSON.stringify(newDisabled) !== JSON.stringify(expected)) {
    return reject('插件停用清单的新值必须由本次开关计算得出');
  }
  const pathsInput = record['paths'] ?? [SETTINGS_DB_PATH];
  const paths = Array.isArray(pathsInput) ? pathsInput : [pathsInput];
  if (paths.length === 0) {
    return reject('确认卡必须列出这次会碰的具体路径');
  }
  const normalized = [];
  for (const raw of paths) {
    const path = normalizePath(raw);
    if (path === null) {
      return reject(`路径 ${String(raw)} 不合法：只接受清单内的相对路径`);
    }
    if (path !== SETTINGS_DB_PATH) {
      return reject(`目录或文件 ${path} 不在管家能力清单内，不能写入`);
    }
    normalized.push(path);
  }
  return {
    ok: true,
    toolId: tool.id,
    confirmationRequired: true,
    summary: `确认${record['enabled'] ? '开启' : '关闭'}插件：${pluginId}（立即生效）`,
    pluginId,
    enabled: record['enabled'],
    settings: [
      {
        key: DISABLED_PLUGINS_SETTING_KEY,
        label: '停用的插件',
        oldValue: oldDisabled,
        newValue: newDisabled,
        oldValueText: formatValue(oldDisabled),
        newValueText: formatValue(newDisabled),
      },
    ],
    paths: normalized,
  };
}

/**
 * 给写类工具算确认卡；不在清单里的工具、越出清单范围的设置项和目录一律拒绝。
 */
export function planConfirmation(toolId, params) {
  if (typeof toolId !== 'string' || !TOOLS_BY_ID.has(toolId)) {
    return reject(`工具 ${String(toolId)} 不在管家能力清单内，不能执行`);
  }
  const tool = TOOLS_BY_ID.get(toolId);
  if (tool.access === 'read') {
    return reject(`工具 ${toolId} 是只读工具，不需要确认卡`);
  }
  if (tool.id === 'BUTLER-005') {
    return planSettingChange(tool, params);
  }
  if (tool.id === 'BUTLER-006') {
    return planPluginToggle(tool, params);
  }
  return reject(`工具 ${toolId} 没有确认卡实现，不能执行`);
}

export const BUTLER_ALLOWLIST_SERVICE = Object.freeze({
  list() {
    return BUTLER_ALLOWLIST;
  },
  planConfirmation,
});
