/**
 * 体检插件入口：启动时只登记服务 health:report 和命令 runHealthCheck，不开定时器。
 * 体检只在被调用时跑一次，跑完把结果发成 health/report 事件，并把这份报告写进插件数据目录
 * （只留最近 30 份）；服务上的 recentReports 供设置页翻最近几次。
 */
import { join } from 'node:path';
import process from 'node:process';

import {
  HEALTH_COMMAND_EVENT,
  HEALTH_PROGRESS_EVENT,
  HEALTH_REPORT_EVENT,
  HEALTH_SERVICE_NAME,
  LEVEL_REQUIRED,
  memberCommandsOf,
  RUN_HEALTH_CHECK_OP,
  runHealthCheck,
  STATUS_PROBLEM,
} from '../check.mjs';
import {
  createHealthDependencies,
  bindControlledFs,
  readEnvironmentFromProcess,
} from '../exec.mjs';
import { createDataDirProbe } from '../data-dir.mjs';
import { DEFAULT_RECENT_REPORT_LIMIT, readRecentReports, saveHealthReport } from '../reports.mjs';

const PLUGIN_ID = 'health';
/** 基座启动时登记的状态服务：只读，列着没装上的插件和原因。 */
const BASE_PLUGIN_STATUS_SERVICE = 'base:plugin-status';
/** 管家模型的两条探活路都经服务拿，体检插件不 import 别家文件。 */
const DISPATCH_SERVICE = 'dispatch:service';
const MODEL_SERVICES_SERVICE = 'model-services:service';
const MEMBER_REGISTRY_COMMAND_EVENT = 'member-registry/command';
const MEMBER_REGISTRY_STATE_EVENT = 'member-registry/state';

/**
 * 成员列表由成员注册表经 `member-registry/state` 报来，不写死，也不直接取它登记的服务：
 * 没声明依赖就取会抛错，声明成依赖又会让注册表没装时体检也起不来。没收到名单就当没有成员，只查 Git。
 */
function membersOf(payload) {
  const list = Array.isArray(payload?.members) ? payload.members : [];
  return list
    .filter((member) => typeof member?.id === 'string' && member.id !== '')
    .map((member) => ({
      id: member.id,
      label: typeof member.label === 'string' && member.label !== '' ? member.label : member.id,
    }));
}

/**
 * 体检需要检查 PATH 上的可执行文件与常见安装位置。固定安装位置声明在清单的
 * fengApp.readonlyPaths，由基座展开；这里只补清单声明不了的动态目录：
 * PATH 各条目。一律走 ctx.fs 的只读放行，不给写权限；exec 走基座台账。
 */
function controlledHealthFs(ctx) {
  if (typeof ctx?.fs !== 'function') {
    return null;
  }
  const readonlyAllow = [];
  const add = (value) => {
    if (typeof value === 'string' && value !== '' && !readonlyAllow.includes(value)) {
      readonlyAllow.push(value);
    }
  };
  const rawPath = process.env['PATH'] ?? '';
  const separator = rawPath.includes(';') || /^[A-Za-z]:[\\/]/u.test(rawPath) ? ';' : ':';
  for (const entry of rawPath.split(separator)) {
    add(entry.trim().replace(/^"(.*)"$/u, '$1'));
  }
  return readonlyAllow.length === 0 ? ctx.fs() : ctx.fs({ readonlyAllow });
}

/**
 * 预热要探的命令：这次体检要查的成员（成员名册里的）在体检表里的命令，外加 Git。
 * Git 不是成员、表里没有，单独补上；成员命令按名册取，名册里没有的成员
 * （Qoder、CodeBuddy、DSH 已从名册拿掉）照旧不找，名册里加新成员不会再漏。
 */
export function prewarmCommands(members = []) {
  return [...memberCommandsOf(members), 'git'];
}

/** 基座状态服务报来的失败项，按编号、原因和时间原样取，不猜。 */
/** 纯函数：只认 status.failures 里的编号、原因、时间，坏数据不会让体检炸。 */
export function failedPluginRows(status) {
  const raw = Array.isArray(status?.failures) ? status.failures : [];
  return raw
    .filter((row) => typeof row?.id === 'string' && row.id !== '')
    .map((row) => ({
      id: row.id,
      label: typeof row.reason === 'string' && row.reason !== '' ? row.reason : row.id,
      reason: typeof row.reason === 'string' && row.reason !== '' ? row.reason : '原因未知',
      at: Number.isFinite(row.at) ? row.at : 0,
    }));
}

/** 没装上的插件各出一行体检结果，排在成员前面，时间和原文都带进说明。 */
/** 没装上的插件排在最前面；失败时间进原文，修法只给一般性提示。 */
export function pluginStatusRows(status) {
  return failedPluginRows(status).map((row) => {
    const when =
      row.at > 0 ? new Date(row.at).toLocaleString('zh-CN', { hour12: false }) : '时间未知';
    return {
      id: `plugin-${row.id}`,
      label: `没装上的插件：${row.id}`,
      level: LEVEL_REQUIRED,
      status: STATUS_PROBLEM,
      line: `${row.label}（${when}）`,
      fix: '重开风后再看；一直没装上就把这一行反馈给维护者',
      checks: [],
    };
  });
}

/** 预热安装目录列表和 PATH 候选文件，让同步的 PATH 解析、Marvis 版本比较保持原行为。 */
export async function prewarmInstallDirectories(fs, env, members = []) {
  const cache = new Map();
  const fileCache = new Map();
  if (fs === null || typeof fs.list !== 'function') {
    return { cache, fileCache };
  }
  const dirs = [];
  const add = (value) => {
    if (typeof value === 'string' && value !== '' && !dirs.includes(value)) {
      dirs.push(value);
    }
  };
  const rawPath = typeof env.PATH === 'string' ? env.PATH : '';
  const separator = rawPath.includes(';') || /^[A-Za-z]:[\\/]/u.test(rawPath) ? ';' : ':';
  const pathDirs = rawPath
    .split(separator)
    .map((entry) => entry.trim().replace(/^"(.*)"$/u, '$1'))
    .filter((dir) => dir !== '');
  for (const dir of pathDirs) {
    add(dir);
  }
  add(env.LOCALAPPDATA);
  add(env.PROGRAMFILES);
  add(env['PROGRAMFILES(X86)']);
  for (const root of [env.PROGRAMFILES, env['PROGRAMFILES(X86)']]) {
    if (typeof root === 'string' && root !== '') {
      add(join(root, 'Tencent', 'Marvis', 'Application'));
    }
  }
  await Promise.all(
    dirs.map(async (dir) => {
      try {
        cache.set(dir, await fs.list(dir));
      } catch {
        cache.set(dir, []);
      }
    }),
  );
  if (typeof fs.exists === 'function') {
    // 预热命令按这次体检要查的成员取（见 prewarmCommands），不写死成员；名册加成员不会再漏。
    const commands = prewarmCommands(members);
    const extensions = [''];
    for (const ext of (env.PATHEXT ?? '.EXE;.CMD;.BAT;.COM').split(';')) {
      const value = ext.trim();
      if (value !== '') {
        extensions.push(value, value.toLowerCase());
      }
    }
    const candidates = [];
    for (const dir of pathDirs) {
      for (const command of commands) {
        for (const extension of extensions) {
          candidates.push(join(dir, command + extension));
        }
      }
    }
    for (const root of [env.PROGRAMFILES, env['PROGRAMFILES(X86)']]) {
      if (typeof root === 'string' && root !== '') {
        for (const version of cache.get(join(root, 'Tencent', 'Marvis', 'Application')) ?? []) {
          candidates.push(join(root, 'Tencent', 'Marvis', 'Application', version, 'Marvis.exe'));
        }
      }
    }
    await Promise.all(
      candidates.map(async (path) => {
        try {
          fileCache.set(path, await fs.exists(path));
        } catch {
          fileCache.set(path, false);
        }
      }),
    );
  }
  return { cache, fileCache };
}

/**
 * 应用本体连通探针：向基座要一份设置快照（settings:service.snapshotBestValid）。
 * 这是插件上下文里现成的基座口子，和管家取 health:report 一样先直接取属性、取不到再走 reflect，
 * 不新增基座接口。快照要得回来就说明应用本体和它的数据都通；要不到口子记「查不了」；
 * 请求抛错不在这里吞，交给 checkApp 记「有问题」并带上原因和修法。
 */
function createAppProbe(ctx) {
  return async () => {
    let settings;
    try {
      settings = ctx?.['settings:service'];
    } catch {
      // 没 inject 时直接取属性会抛，继续走 reflect。
      settings = undefined;
    }
    if (settings === undefined || settings === null) {
      try {
        settings =
          typeof ctx?.reflect?.get === 'function'
            ? ctx.reflect.get('settings:service', false)
            : undefined;
      } catch {
        settings = undefined;
      }
    }
    if (
      settings === undefined ||
      settings === null ||
      typeof settings.snapshotBestValid !== 'function'
    ) {
      return {
        ok: false,
        unavailable: true,
        detail: '基座没给设置快照口子，应用本体连没连上没查到',
      };
    }
    settings.snapshotBestValid();
    return { ok: true, detail: '基座快照请求通了' };
  };
}

/** 可选服务：直接取属性会抛就走 reflect，取不到返回 null，由调用方如实报「查不了」。 */
function optionalService(ctx, name) {
  try {
    const direct = ctx?.[name];
    if (direct !== undefined && direct !== null) return direct;
  } catch {
    // 没 inject 时直接取会抛，继续走 reflect。
  }
  try {
    const value =
      typeof ctx?.reflect?.get === 'function' ? ctx.reflect.get(name, false) : undefined;
    return value === undefined || value === null ? null : value;
  } catch {
    return null;
  }
}

/**
 * 主会话的模型连通探针：先问派活插件管家走不走本机 Magpie，走了探那个地址；
 * 没走 Magpie 就用模型服务插件的 list/test 测管家选用的那条自建服务。
 * 两个服务都拿不到（或模型服务没给测连通的口子、管家没选用服务）只报「查不了」，
 * 连不上报原因，交给 checkButlerModel 写修法。
 */
function createButlerModelProbe(ctx) {
  return async () => {
    const dispatch = optionalService(ctx, DISPATCH_SERVICE);
    const models = optionalService(ctx, MODEL_SERVICES_SERVICE);
    if (dispatch === null && models === null) {
      return {
        ok: false,
        unavailable: true,
        detail: '派活和模型服务都没给检查口子，主会话用的模型连没连上没查到',
      };
    }
    if (dispatch !== null && typeof dispatch.probeButlerModel === 'function') {
      let magpie;
      try {
        magpie = await dispatch.probeButlerModel();
      } catch (error) {
        return { ok: false, reason: error instanceof Error ? error.message : String(error) };
      }
      if (magpie?.magpie === true) {
        const address = typeof magpie.address === 'string' ? magpie.address : '';
        const where = address === '' ? '本机 Magpie' : `本机 Magpie（${address}）`;
        return magpie.up === true
          ? { ok: true, where, detail: `${where} 连得上` }
          : { ok: false, reason: `${where} 连不上，主会话这会儿派不出活` };
      }
    }
    if (models === null || typeof models.list !== 'function' || typeof models.test !== 'function') {
      return {
        ok: false,
        unavailable: true,
        detail: '模型服务没给测连通的口子，主会话用的模型连没连上没查到',
      };
    }
    let view;
    try {
      view = await models.list();
    } catch (error) {
      return {
        ok: false,
        unavailable: true,
        detail: error instanceof Error ? error.message : String(error),
      };
    }
    const choice = typeof view?.butlerModel === 'string' ? view.butlerModel.trim() : '';
    const services = Array.isArray(view?.services) ? view.services : [];
    const slash = choice.indexOf('/');
    const serviceId = slash < 0 ? choice : choice.slice(0, slash);
    const service =
      serviceId === ''
        ? null
        : (services.find((item) => item?.id === serviceId && item.enabled !== false) ?? null);
    if (service === null) {
      return {
        ok: false,
        unavailable: true,
        detail: '主会话没选用可用的模型服务，连没连上没查到',
      };
    }
    const name = typeof service.name === 'string' && service.name !== '' ? service.name : serviceId;
    const where = `模型服务「${name}」`;
    try {
      const tested = await models.test(
        slash < 0 ? { id: serviceId } : { id: serviceId, model: choice.slice(slash + 1) },
      );
      if (tested?.ok === true) {
        return { ok: true, where, detail: `${where} 连得上` };
      }
      return {
        ok: false,
        reason:
          typeof tested?.reason === 'string' && tested.reason !== ''
            ? `${where}连不上：${tested.reason}`
            : `${where}连不上`,
      };
    } catch (error) {
      return {
        ok: false,
        reason: `${where}连不上：${error instanceof Error ? error.message : String(error)}`,
      };
    }
  };
}

export default function apply(ctx, resources) {
  let members = [];
  const pluginDataDir =
    typeof resources?.dataDir === 'string' && resources.dataDir !== '' ? resources.dataDir : null;
  // 报告写插件自己的数据目录：用默认作用域的受控 fs（插件私有目录可写），不掺体检只读白名单。
  const reportFs = (() => {
    if (typeof ctx?.fs !== 'function') return null;
    try {
      return ctx.fs();
    } catch {
      return null;
    }
  })();
  const stopRoster = ctx.on(MEMBER_REGISTRY_STATE_EVENT, (payload) => {
    members = membersOf(payload);
  });
  // 比体检先装好的注册表已经报过一次名单，这里再要一份；注册表后装好时会自己报。
  ctx.emit(MEMBER_REGISTRY_COMMAND_EVENT, { op: 'list' });
  const controlledFs = controlledHealthFs(ctx);
  bindControlledFs(controlledFs);
  const controlledExec = resources?.exec ?? null;
  const emitReport = (report) => {
    ctx.emit(HEALTH_REPORT_EVENT, {
      type: HEALTH_REPORT_EVENT,
      pluginId: PLUGIN_ID,
      report,
      at: report.checkedAt,
    });
  };
  const emitProgress = (row, done, total) => {
    ctx.emit(HEALTH_PROGRESS_EVENT, {
      type: HEALTH_PROGRESS_EVENT,
      pluginId: PLUGIN_ID,
      done,
      total,
      row,
      at: Date.now(),
    });
  };

  const service = {
    /** 最近几次体检的报告摘要，按时间倒序；没有报告或读不了时给空数组。 */
    async recentReports(limit = DEFAULT_RECENT_REPORT_LIMIT) {
      return readRecentReports({ fs: reportFs, dataDir: pluginDataDir, limit });
    },

    async runHealthCheck(overrides = {}) {
      const readEnvironment = overrides.readEnvironment ?? readEnvironmentFromProcess;
      const env = await readEnvironment();
      const { cache: listCache, fileCache } = await prewarmInstallDirectories(
        controlledFs,
        env,
        members,
      );
      const dependencies = {
        ...createHealthDependencies({
          fs: controlledFs,
          exec: controlledExec,
          listCache,
          fileCache,
          env,
          ...overrides,
          readEnvironment,
        }),
        members: [...members],
        // 测试用假时钟把「现在」固定住，报告文件名和 checkedAt 才可预期。
        ...(typeof overrides.now === 'function' ? { now: overrides.now } : {}),
        probeApp: overrides.probeApp ?? createAppProbe(ctx),
        probeDataDir: overrides.probeDataDir ?? createDataDirProbe(ctx, resources),
        probeButlerModel: overrides.probeButlerModel ?? createButlerModelProbe(ctx),
        onRow: emitProgress,
      };
      const report = await runHealthCheck(dependencies);
      const status = optionalService(ctx, BASE_PLUGIN_STATUS_SERVICE);
      const pluginRows = pluginStatusRows(typeof status === 'function' ? status() : status);
      if (pluginRows.length > 0) {
        report.rows = [...pluginRows, ...report.rows];
      }
      // 每次体检（启动自动跑、手动重检、管家调用）都留一份；写盘失败不挡报告照常发出去。
      const saved = await saveHealthReport({ fs: reportFs, dataDir: pluginDataDir, report });
      report.reportFile = saved.saved ? saved.file : null;
      emitReport(report);
      return report;
    },
  };

  const provided = resources.provide(HEALTH_SERVICE_NAME, service);
  const stopCommand = ctx.on(HEALTH_COMMAND_EVENT, (payload) => {
    if (payload?.op !== RUN_HEALTH_CHECK_OP) {
      return undefined;
    }
    return service.runHealthCheck(payload.options ?? {});
  });

  return () => {
    if (typeof stopCommand === 'function') {
      stopCommand();
    }
    if (typeof stopRoster === 'function') {
      stopRoster();
    }
    if (
      provided !== null &&
      typeof provided === 'object' &&
      typeof provided.dispose === 'function'
    ) {
      provided.dispose();
    }
  };
}
