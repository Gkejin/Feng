/**
 * 管家工具：固定 6 条能力，读类接真实服务，写类只生成待确认卡。
 * 缺服务/缺依赖时返回中文原因，不抛给智能体循环。
 */
import { basename, dirname, join, resolve } from 'node:path';
import {
  ALLOWED_PLUGIN_IDS,
  ALLOWED_SETTING_KEYS,
  DISABLED_PLUGINS_SETTING_KEY,
  normalizeDisabledPluginIds,
  planConfirmation,
  PROTECTED_PLUGIN_IDS,
} from './allowlist.mjs';
import { setPendingConfirmation } from './state.mjs';

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function reasonOf(error) {
  return error instanceof Error ? error.message : String(error);
}

function textResult(text, details) {
  const result = {
    content: [{ type: 'text', text }],
    details,
  };
  if (details !== undefined) {
    result.structuredContent = details;
  }
  return result;
}

function errorResult(text, details) {
  return { ...textResult(text, details), isError: true };
}

/** 只遮最常见的行内凭据，不把日志原文里的令牌带给模型。 */
function redactText(text) {
  return text
    .replace(
      /-----BEGIN[^\n]*PRIVATE KEY-----[\s\S]*?-----END[^\n]*PRIVATE KEY-----/g,
      '[PRIVATE_KEY_REDACTED]',
    )
    .replace(/\b(?:sk-|ghp_|AKIA)[A-Za-z0-9_-]{4,}\b/g, '[REDACTED]')
    .replace(/(Authorization\s*:\s*Bearer\s+)([A-Za-z0-9._~+/=-]+)/gi, '$1[REDACTED]')
    .replace(/(password\s*=\s*)([^\s"';,&]+)/gi, '$1[REDACTED]');
}

function safeJson(value) {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/** 从内核给的数据目录反推日志目录；只认清单里的「插件数据/<插件>」旁边那份「缓存/日志」。 */
function resolveLogDir(options) {
  if (typeof options.logDir === 'string' && options.logDir.trim() !== '') {
    const injected = resolve(options.logDir);
    if (basename(injected) === '日志') {
      return { ok: true, dir: injected };
    }
    return { ok: false, reason: '注入的日志目录不在清单范围内，拒绝读取' };
  }
  const dataDir = typeof options.dataDir === 'string' ? resolve(options.dataDir) : null;
  if (dataDir === null || basename(dataDir) !== 'butler') {
    return { ok: false, reason: '运行数据目录不是 butler，不能定位日志目录' };
  }
  const pluginDataDir = dirname(dataDir);
  if (basename(pluginDataDir) !== '插件数据') {
    return { ok: false, reason: '运行数据目录不在插件数据清单范围内，不能读日志' };
  }
  // 数据文件夹分「我的」「设置」「缓存」三块：插件数据在「设置」下（打包版 数据\设置\插件数据\butler），
  // 日志在「缓存」下（数据\缓存\日志）。老布局把插件数据放在「缓存」里，两种都认。
  const section = dirname(pluginDataDir);
  const sectionName = basename(section);
  if (sectionName === '缓存') {
    return { ok: true, dir: join(section, '日志') };
  }
  if (sectionName === '设置') {
    return { ok: true, dir: join(dirname(section), '缓存', '日志') };
  }
  return { ok: false, reason: '插件数据不在数据文件夹的「设置」或「缓存」里，不能定位日志目录' };
}

function scopedFs(options, allow) {
  if (typeof options.ctx?.fs !== 'function') {
    return { ok: false, reason: '文件能力 ctx.fs 不可用，读不到运行日志' };
  }
  let scoped;
  try {
    scoped = options.ctx.fs({ allow });
  } catch (error) {
    return { ok: false, reason: `取不到文件能力：${reasonOf(error)}` };
  }
  if (
    scoped === null ||
    typeof scoped !== 'object' ||
    typeof scoped.list !== 'function' ||
    typeof scoped.readText !== 'function'
  ) {
    return { ok: false, reason: '文件能力缺 list/readText，读不到运行日志' };
  }
  return { ok: true, scoped };
}

async function readLogTool(options) {
  const target = resolveLogDir(options);
  if (!target.ok) {
    return errorResult(target.reason, { ok: false, toolId: 'BUTLER-001' });
  }
  const fs = scopedFs(options, [target.dir]);
  if (!fs.ok) {
    return errorResult(fs.reason, { ok: false, toolId: 'BUTLER-001' });
  }
  let names;
  try {
    names = await fs.scoped.list(target.dir);
  } catch (error) {
    return errorResult(`读日志目录失败：${reasonOf(error)}`, {
      ok: false,
      toolId: 'BUTLER-001',
    });
  }
  const candidates = names
    .filter(
      (name) =>
        typeof name === 'string' &&
        name !== '' &&
        name !== '.' &&
        name !== '..' &&
        !name.includes('/') &&
        !name.includes('\\'),
    )
    .filter((name) => name.toLowerCase().endsWith('.log'));
  // 「最新」按文件最后改动时刻挑：按名字排会把 gemini-… 这类英文名的旧日志排到「基座-今天.log」前面，
  // 读出来的是前几天的日志。拿不到时刻（文件能力没给 modifiedAt）才退回按名字排。
  const ranked = [];
  for (const name of candidates) {
    let modifiedAt = 0;
    try {
      if (typeof fs.scoped.modifiedAt === 'function') {
        modifiedAt = await fs.scoped.modifiedAt(join(target.dir, name));
      }
    } catch {
      modifiedAt = 0;
    }
    ranked.push({ name, modifiedAt });
  }
  ranked.sort((left, right) =>
    left.modifiedAt === right.modifiedAt
      ? right.name.localeCompare(left.name, 'zh-CN')
      : right.modifiedAt - left.modifiedAt,
  );
  for (const { name } of ranked) {
    let text;
    try {
      text = await fs.scoped.readText(join(target.dir, name));
    } catch {
      continue;
    }
    const tail = redactText(text).split(/\r?\n/).slice(-200);
    const content = tail.join('\n');
    return textResult(`最新日志文件：${name}\n末尾 ${tail.length} 行：\n${content}`, {
      ok: true,
      toolId: 'BUTLER-001',
      file: name,
      lines: tail.length,
      content,
    });
  }
  return textResult('日志目录里没有可读日志文件。', {
    ok: true,
    toolId: 'BUTLER-001',
    file: null,
    lines: 0,
    content: '',
  });
}

function summarizeHealth(report) {
  const rows = Array.isArray(report.rows) ? report.rows : [];
  const counts = { 正常: 0, 异常: 0, 跳过: 0, 其他: 0 };
  for (const row of rows) {
    if (!isRecord(row)) {
      counts['其他'] += 1;
      continue;
    }
    if (row.status === '正常') {
      counts['正常'] += 1;
    } else if (row.status === '异常') {
      counts['异常'] += 1;
    } else if (row.status === '跳过') {
      counts['跳过'] += 1;
    } else {
      counts['其他'] += 1;
    }
  }
  const lines = rows.map((row) => {
    if (isRecord(row) && typeof row.line === 'string') {
      return row.line;
    }
    if (isRecord(row)) {
      return `${row.label ?? row.id ?? '检查项'}：${row.status ?? '未知'}`;
    }
    return String(row);
  });
  return [
    `体检完成：正常 ${counts['正常']} 项，异常 ${counts['异常']} 项，跳过 ${counts['跳过']} 项，其他 ${counts['其他']} 项。`,
    ...lines,
  ].join('\n');
}

async function healthTool(options) {
  let service = null;
  try {
    service =
      typeof options.healthService === 'function' ? options.healthService() : options.healthService;
  } catch {
    // 可选服务取不到就按缺失处理，交给下面的中文原因。
  }
  if (!isRecord(service) || typeof service.runHealthCheck !== 'function') {
    return errorResult('体检服务 health:report 不可用，不能跑体检', {
      ok: false,
      toolId: 'BUTLER-002',
    });
  }
  let report;
  try {
    report = await service.runHealthCheck();
  } catch (error) {
    return errorResult(`体检服务调用失败：${reasonOf(error)}`, {
      ok: false,
      toolId: 'BUTLER-002',
    });
  }
  return textResult(summarizeHealth(report), {
    ok: true,
    toolId: 'BUTLER-002',
    report,
  });
}

async function trafficTool(options) {
  if (typeof options.readAcpTraffic !== 'function') {
    return errorResult('ACP 流量事件订阅不可用，读不到检查器记录', {
      ok: false,
      toolId: 'BUTLER-003',
    });
  }
  let records;
  try {
    records = await options.readAcpTraffic();
  } catch (error) {
    return errorResult(`读 ACP 流量记录失败：${reasonOf(error)}`, {
      ok: false,
      toolId: 'BUTLER-003',
    });
  }
  const recent = (Array.isArray(records) ? records : []).slice(-50);
  if (recent.length === 0) {
    return textResult('还没收到 ACP 流量记录；检查器把记录放在内存事件里，没有落盘文件。', {
      ok: true,
      toolId: 'BUTLER-003',
      count: 0,
      records: [],
    });
  }
  const lines = recent.map((item, index) => `${index + 1}. ${safeJson(item)}`);
  return textResult(`最近 ${recent.length} 条 ACP 流量记录：\n${lines.join('\n')}`, {
    ok: true,
    toolId: 'BUTLER-003',
    count: recent.length,
    records: recent,
  });
}

function readSettingKey(params) {
  const key = params?.key;
  if (typeof key !== 'string' || !ALLOWED_SETTING_KEYS.includes(key)) {
    return { ok: false, reason: `设置项不在管家清单范围内，拒绝读取` };
  }
  return { ok: true, key };
}

async function settingTool(options, params) {
  const target = readSettingKey(params);
  if (!target.ok) {
    return errorResult(target.reason, { ok: false, toolId: 'BUTLER-004' });
  }
  const settings = options.settings;
  if (
    !isRecord(settings) ||
    (typeof settings.get !== 'function' && typeof settings.all !== 'function')
  ) {
    return errorResult('设置服务 settings:service 不可用，不能读设置', {
      ok: false,
      toolId: 'BUTLER-004',
    });
  }
  try {
    const value = typeof settings.get === 'function' ? settings.get(target.key) : settings.all();
    return textResult(`设置 ${target.key} 当前值：${safeJson(value)}`, {
      ok: true,
      toolId: 'BUTLER-004',
      key: target.key,
      value,
    });
  } catch (error) {
    return errorResult(`读设置失败：${reasonOf(error)}`, {
      ok: false,
      toolId: 'BUTLER-004',
    });
  }
}

function makeReadTool(id, name, description, execute) {
  const parameters = { type: 'object', properties: {} };
  return {
    name: id,
    label: name,
    description,
    parameters,
    execute: (_toolCallId, params) => execute(params),
  };
}

function makePluginToggleTool(options) {
  const id = 'BUTLER-006';
  const name = id;
  const label = '开关一个插件';
  const description =
    '开或关清单内的一个插件；先读停用清单当前值并生成待确认卡，确认后写入设置，立即生效。';
  const parameters = {
    type: 'object',
    properties: {
      pluginId: { type: 'string' },
      enabled: { type: 'boolean' },
      oldEnabled: { type: 'boolean' },
    },
    required: ['pluginId', 'enabled'],
  };
  async function execute(_toolCallId, params) {
    const pluginId = params?.pluginId;
    const enabled = params?.enabled;
    if (typeof pluginId !== 'string' || !ALLOWED_PLUGIN_IDS.includes(pluginId)) {
      return errorResult('插件不在管家清单范围内，拒绝开关', { ok: false, toolId: id });
    }
    if (typeof enabled !== 'boolean') {
      return errorResult('enabled 必须是布尔值，拒绝开关插件', { ok: false, toolId: id });
    }
    if (!enabled && PROTECTED_PLUGIN_IDS.includes(pluginId)) {
      return errorResult('基础插件不能被停用', { ok: false, toolId: id });
    }
    const settings = options.settings;
    if (
      !isRecord(settings) ||
      typeof settings.get !== 'function' ||
      typeof settings.set !== 'function'
    ) {
      return errorResult('设置服务 settings:service 不可用，不能判断插件当前开关', {
        ok: false,
        toolId: id,
      });
    }
    let current;
    try {
      current = normalizeDisabledPluginIds(settings.get(DISABLED_PLUGINS_SETTING_KEY));
    } catch (error) {
      return errorResult(`读插件当前开关失败：${reasonOf(error)}`, {
        ok: false,
        toolId: id,
      });
    }
    const next = enabled
      ? current.filter((item) => item !== pluginId)
      : [...new Set([...current, pluginId])];
    const card = planConfirmation(id, {
      pluginId,
      enabled,
      oldDisabled: current,
      newDisabled: next,
    });
    if (!card?.ok) {
      return errorResult(`生成待确认卡失败：${card?.reason ?? '未知原因'}`, {
        ok: false,
        toolId: id,
      });
    }
    setPendingConfirmation(options.state, card);
    options.emitState?.();
    return textResult(
      `已生成待确认卡：${card.summary}\n旧值由管家从设置服务读取；确认后才写入停用清单，立即生效。`,
      { ok: true, toolId: id, confirmation: card },
    );
  }
  return { name, label, description, parameters, execute };
}

function makeWriteSettingTool(options) {
  const id = 'BUTLER-005';
  const name = id;
  const label = '改一项设置';
  const description = '改管家清单内的一项设置；先读当前值并生成待确认卡，确认后才写入设置服务。';
  const parameters = {
    type: 'object',
    properties: {
      key: { type: 'string' },
      value: {},
      newValue: {},
      oldValue: {},
    },
    required: ['key'],
  };
  async function execute(_toolCallId, params) {
    const target = readSettingKey(params);
    if (!target.ok) {
      return errorResult(target.reason, { ok: false, toolId: id });
    }
    if (!('value' in (params ?? {})) && !('newValue' in (params ?? {}))) {
      return errorResult('改设置必须提供 value 或 newValue', { ok: false, toolId: id });
    }
    const newValue = 'value' in (params ?? {}) ? params.value : params.newValue;
    const settings = options.settings;
    if (
      !isRecord(settings) ||
      typeof settings.get !== 'function' ||
      typeof settings.set !== 'function'
    ) {
      return errorResult('设置服务 settings:service 不可用，不能改设置', {
        ok: false,
        toolId: id,
      });
    }
    let current;
    try {
      current = settings.get(target.key);
    } catch (error) {
      return errorResult(`读设置当前值失败：${reasonOf(error)}`, {
        ok: false,
        toolId: id,
      });
    }
    const card = planConfirmation(id, {
      key: target.key,
      oldValue: current,
      newValue,
    });
    if (!card?.ok) {
      return errorResult(`生成待确认卡失败：${card?.reason ?? '未知原因'}`, {
        ok: false,
        toolId: id,
      });
    }
    setPendingConfirmation(options.state, card);
    options.emitState?.();
    return textResult(`已生成待确认卡：${card.summary}\n确认后才写设置服务。`, {
      ok: true,
      toolId: id,
      confirmation: card,
    });
  }
  return { name, label, description, parameters, execute };
}

/** 建固定 6 条工具；依赖都从 options 注入，工具本身不找全局状态。 */
export function createButlerTools(options) {
  return [
    makeReadTool(
      'BUTLER-001',
      'read-logs',
      '读最新一份运行日志的末尾 200 行；只认清单内的日志目录，不接收路径参数。',
      () => readLogTool(options),
    ),
    makeReadTool(
      'BUTLER-002',
      'run-health-check',
      '调用 health:report 的 runHealthCheck，返回体检结果摘要。',
      () => healthTool(options),
    ),
    makeReadTool(
      'BUTLER-003',
      'read-acp-traffic',
      '读最近 50 条 ACP 流量检查器记录；记录来自 acp/traffic 事件，不是落盘文件。',
      () => trafficTool(options),
    ),
    makeReadTool(
      'BUTLER-004',
      'read-setting',
      '通过 settings:service 读清单内的一个设置项当前值。',
      (params) => settingTool(options, params),
    ),
    makeWriteSettingTool(options),
    makePluginToggleTool(options),
  ];
}
