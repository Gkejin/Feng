/**
 * 辅助蜂群会话清理插件后端：命令进、事件出，脚本与执行器都由外部给定。
 * 不在这里硬编码清理脚本位置；单元测试注入假执行器，永远不真删文件。
 */
import { CLEANUP_PROCESS_TIMEOUT_MS, createProcessExecutor } from '../exec.mjs';
import { execPath } from 'node:process';
import { join } from 'node:path';
import process from 'node:process';

export { createProcessExecutor };

export const PLUGIN_ID = 'session-cleanup';
export const SESSION_CLEANUP_COMMAND_EVENT = 'session-cleanup/command';
export const SESSION_CLEANUP_STATE_EVENT = 'session-cleanup/state';
export const DISPATCH_SESSION_RECORD_EVENT = 'dispatch/session-record';
export const SCRIPT_NOT_SET_MESSAGE = '还没设置清理脚本的位置';
export const CLEANUP_TIMEOUT_MS = CLEANUP_PROCESS_TIMEOUT_MS;
// 每天自动清一次：装好后先等 10 分钟（躲开启动时的会话恢复），之后每 24 小时一次。
export const AUTO_CLEANUP_FIRST_DELAY_MS = 10 * 60 * 1000;
export const AUTO_CLEANUP_INTERVAL_MS = 24 * 60 * 60 * 1000;

const OPS = new Set(['list', 'cleanAll', 'cleanSome']);
const SETTINGS_FILE = '设置.json';

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asString(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function asPaths(value) {
  if (Array.isArray(value)) {
    return value.map((item) => String(item));
  }
  return typeof value === 'string' && value !== '' ? [value] : [];
}

function firstString(...values) {
  for (const value of values) {
    const text = asString(value);
    if (text !== '') {
      return text;
    }
  }
  return '';
}

/** 清理脚本 --json 是一行一个 JSON；坏行跳过，不让一条坏记录挡住整张列表。 */
export function parseJsonLines(stdout) {
  const lines = typeof stdout === 'string' ? stdout.split(/\r?\n/) : [];
  const rows = [];
  for (const line of lines) {
    if (line.trim() === '') {
      continue;
    }
    try {
      const parsed = JSON.parse(line);
      if (isRecord(parsed)) {
        rows.push(parsed);
      }
    } catch {
      // 坏行只是日志噪声，当作没这一条。
    }
  }
  return rows;
}

export function normalizeRow(row) {
  const record = isRecord(row) ? row : {};
  const bytes = Number(record['字节'] ?? record.bytes ?? 0);
  return {
    id: firstString(record['会话编号'], record.sessionId, record.id),
    cli: firstString(record['家名'], record.cli),
    status: firstString(record['状态'], record.status),
    registeredAt: firstString(record['登记时间'], record.registeredAt),
    lastModified: firstString(record['最后改动时间'], record.lastModified),
    size: firstString(record['占用大小'], record.size),
    bytes: Number.isFinite(bytes) ? bytes : 0,
    action: firstString(record['动作'], record.action),
    reason: firstString(record['原因'], record.reason),
    paths: asPaths(record['路径'] ?? record.paths),
  };
}

export function buildCleanupArgs(op, sessionIds = [], confirmed = false) {
  const dryRun = confirmed === true ? [] : ['--dry-run'];
  if (op === 'list') {
    return ['--list', '--json'];
  }
  if (op === 'cleanAll') {
    return ['--clean', '--json', ...dryRun];
  }
  if (op === 'cleanSome') {
    return [...sessionIds.map((id) => String(id)), '--json', ...dryRun];
  }
  return [];
}

async function readSettingsText(ctx, resources) {
  const dataDir = String(resources?.dataDir ?? '').replace(/[\\/]+$/, '');
  const path = `${dataDir}/${SETTINGS_FILE}`;
  const scoped = typeof ctx?.fs === 'function' ? ctx.fs() : null;
  if (scoped === null || typeof scoped.readText !== 'function') {
    return null;
  }
  try {
    return await scoped.readText(path);
  } catch {
    return null;
  }
}

export async function readScriptPath(ctx, resources) {
  // 环境变量或插件数据目录里的显式配置优先，找不到自带脚本再走它们。
  const fromEnv = asString(process.env.PAI_CLEAN_SCRIPT ?? '');
  if (fromEnv !== '') {
    return fromEnv;
  }
  const text = await readSettingsText(ctx, resources);
  if (text !== null) {
    try {
      const parsed = JSON.parse(text);
      const configured = isRecord(parsed) ? asString(parsed['script']) : '';
      if (configured !== '') {
        return configured;
      }
    } catch {
      // 设置文件坏了就退回自带脚本，不让配置问题挡住列表。
    }
  }
  const bundled = join(String(resources?.pluginDir ?? ''), 'scripts', '清理辅助蜂群会话.cjs');
  if (bundled !== join('', 'scripts', '清理辅助蜂群会话.cjs') && typeof ctx?.fs === 'function') {
    try {
      if (await ctx.fs({ readonlyAllow: [String(resources.pluginDir)] }).exists(bundled))
        return bundled;
    } catch {
      return '';
    }
  }
  return '';
}

function emitState(ctx, op, fields) {
  const state = {
    type: SESSION_CLEANUP_STATE_EVENT,
    pluginId: PLUGIN_ID,
    op,
    at: new Date().toISOString(),
    ...fields,
  };
  ctx.emit(SESSION_CLEANUP_STATE_EVENT, state);
  return state;
}

/** 一次命令只跑脚本一次；确认标记只决定这次带不带 --dry-run。 */
export async function handleSessionCleanupCommand(ctx, resources, payload, dependencies = {}) {
  const record = isRecord(payload) ? payload : {};
  const op = asString(record['op']);
  const confirmed = record['confirm'] === true;
  const sessionIds = Array.isArray(record['sessionIds'])
    ? record['sessionIds']
    : Array.isArray(record['ids'])
      ? record['ids']
      : [];

  if (!OPS.has(op)) {
    return emitState(ctx, op, { ok: false, message: `不认识的 op：${op || '未命名操作'}` });
  }
  if (op === 'cleanSome' && sessionIds.length === 0) {
    return emitState(ctx, op, {
      ok: false,
      confirmed,
      message: '还没给会话编号',
    });
  }

  const scriptPath = await readScriptPath(ctx, resources);
  if (scriptPath === '') {
    return emitState(ctx, op, {
      ok: false,
      confirmed,
      message: SCRIPT_NOT_SET_MESSAGE,
    });
  }

  const args = buildCleanupArgs(op, sessionIds, confirmed);
  const executor = dependencies.executor ?? createProcessExecutor(resources?.exec);
  const program = dependencies.program ?? execPath;
  const argv = [scriptPath, ...args];

  let result;
  try {
    result = await executor(program, argv, { timeoutMs: CLEANUP_TIMEOUT_MS });
  } catch (error) {
    return emitState(ctx, op, {
      ok: false,
      confirmed,
      script: scriptPath,
      argv,
      message: `自动清理没能完成（原因：${String(error)}）`,
    });
  }

  if (result?.timedOut === true || Number(result?.exitCode ?? 0) !== 0) {
    // 界面上只写一行：报错取第一行，整段堆栈不往设置页上放
    const reason =
      result?.timedOut === true
        ? `${CLEANUP_TIMEOUT_MS / 1000} 秒没跑完`
        : asString(result?.stderr).split(/\r?\n/)[0] || `退出码 ${result?.exitCode}`;
    return emitState(ctx, op, {
      ok: false,
      confirmed,
      script: scriptPath,
      argv,
      message: `自动清理没能完成（原因：${reason}）`,
    });
  }

  const rows = parseJsonLines(result?.stdout);
  const view = rows.map(normalizeRow);
  if (op === 'list') {
    return emitState(ctx, op, {
      ok: true,
      confirmed: false,
      script: scriptPath,
      argv,
      sessions: view,
      message: `列了 ${view.length} 条会话`,
    });
  }

  const willDelete = view.filter((row) => row.action === 'delete');
  return emitState(ctx, op, {
    ok: true,
    confirmed,
    script: scriptPath,
    argv,
    sessions: view,
    plan: confirmed ? [] : willDelete,
    willDelete,
    deleted: confirmed ? willDelete : [],
    message: confirmed
      ? `已清理 ${willDelete.length} 个会话`
      : `只演示不删：会清 ${willDelete.length} 个会话；确认后重发同一个命令`,
  });
}

/** 把派活开会话那条事件转成脚本 --register 的一条 JSON；缺会话号就不写清单。 */
export async function registerDispatchSession(ctx, resources, payload, dependencies = {}) {
  const record = isRecord(payload) ? payload : {};
  const sessionId = asString(record.sessionId);
  if (sessionId === '') return undefined;
  const scriptPath = await readScriptPath(ctx, resources);
  if (scriptPath === '') return undefined;
  const item = {
    sessionId,
    cli: asString(record.memberId),
    cwd: typeof record.cwd === 'string' ? record.cwd : '',
    at: typeof record.at === 'number' && Number.isFinite(record.at) ? record.at : 0,
    task: asString(record.taskId),
    groupSessionId: typeof record.groupSessionId === 'string' ? record.groupSessionId : '',
  };
  const executor = dependencies.executor ?? createProcessExecutor(resources?.exec);
  const program = dependencies.program ?? execPath;
  const argv = [scriptPath, '--register', JSON.stringify(item)];
  await executor(program, argv, { timeoutMs: CLEANUP_TIMEOUT_MS });
  return argv;
}

export default function apply(ctx, resources, dependencies = {}) {
  const boundDependencies = {
    ...dependencies,
    executor: dependencies.executor ?? createProcessExecutor(resources?.exec),
  };
  // 自动清理和手动确认走同一条串行队列：同一时刻只跑一份，后到的排在前一份后面。
  let queue = Promise.resolve();
  const enqueue = (task) => {
    const next = queue.then(task, task);
    queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  };
  const stopCommand = ctx.on(SESSION_CLEANUP_COMMAND_EVENT, (payload) =>
    enqueue(() => handleSessionCleanupCommand(ctx, resources, payload, boundDependencies)),
  );
  // 派活开的帮手会话记进清理清单；和手动/自动清理共用同一条串行队列。
  const stopSessionRecord = ctx.on(DISPATCH_SESSION_RECORD_EVENT, (payload) =>
    enqueue(() => registerDispatchSession(ctx, resources, payload, boundDependencies)),
  );
  ctx.effect(
    () => () => {
      if (typeof stopCommand === 'function') stopCommand();
      if (typeof stopSessionRecord === 'function') stopSessionRecord();
    },
    'session-cleanup:command',
  );

  // 每天自动清一次：跑的就是界面上点「确认清理」的 cleanAll，删不删全由脚本里的规则说了算。
  // 定时器记在这里，卸载时由下面那个 effect 清掉；清掉以后再推进时间也不会再跑。
  let firstTimer = null;
  let dailyTimer = null;

  async function runAutoCleanup() {
    try {
      // 和手动命令共用同一条串行队列；跑完（成功或脚本自己报错）都由这条命令发
      // session-cleanup/state，这里只兜住意外的抛出。
      await enqueue(() =>
        handleSessionCleanupCommand(
          ctx,
          resources,
          { op: 'cleanAll', confirm: true },
          boundDependencies,
        ),
      );
    } catch (error) {
      // 自动清理失败只留一条状态事件当日志，不往装载流程里抛。
      try {
        emitState(ctx, 'cleanAll', {
          ok: false,
          confirmed: true,
          message: `每天自动清理没能跑完（原因：${error instanceof Error ? error.message : String(error)}）`,
        });
      } catch {
        // 卸载后宿主已经收回事件通道，没什么可记的了，也不再往外抛。
      }
    }
  }

  firstTimer = globalThis.setTimeout(() => {
    firstTimer = null;
    void runAutoCleanup();
    // 第一次跑过之后再按 24 小时一拍，避免和启动那一次错开成两个节拍。
    dailyTimer = globalThis.setInterval(() => void runAutoCleanup(), AUTO_CLEANUP_INTERVAL_MS);
  }, AUTO_CLEANUP_FIRST_DELAY_MS);

  ctx.effect(
    () => () => {
      if (firstTimer !== null) globalThis.clearTimeout(firstTimer);
      if (dailyTimer !== null) globalThis.clearInterval(dailyTimer);
      firstTimer = null;
      dailyTimer = null;
    },
    'session-cleanup:auto-cleanup',
  );

  return undefined;
}
