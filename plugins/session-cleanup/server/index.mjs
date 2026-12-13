/**
 * 辅助蜂群会话清理插件后端：脚本只出计划、维护清单；真删在同一条串行队列里按成员调 deleteSessions。
 * 每次真跑（每天自动、手动删、删群会话顺带清）往插件数据目录追加一行回执，只留最近 90 行；
 * 服务 session-cleanup:receipts 的 recentReceipts 供界面读最近几次。
 */
import { CLEANUP_PROCESS_TIMEOUT_MS, createProcessExecutor } from '../exec.mjs';
import {
  DEFAULT_RECENT_RECEIPT_LIMIT,
  RECEIPTS_SERVICE_NAME,
  RECEIPT_TRIGGER_AUTO,
  RECEIPT_TRIGGER_GROUP,
  appendCleanupReceipt,
  buildCleanupReceipt,
  normalizeTrigger,
  readRecentReceipts,
} from '../receipts.mjs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { execPath } from 'node:process';
import process from 'node:process';

export { createProcessExecutor };

export const PLUGIN_ID = 'session-cleanup';
export const SESSION_CLEANUP_COMMAND_EVENT = 'session-cleanup/command';
export const SESSION_CLEANUP_STATE_EVENT = 'session-cleanup/state';
export const SESSION_CLEANUP_AUTO_CLEANED_EVENT = 'session-cleanup/auto-cleaned';
export const DISPATCH_SESSION_RECORD_EVENT = 'dispatch/session-record';
/** 群会话彻底删掉的事件名，和 @feng/contracts 一致；不引包，免得插件依赖多一条。 */
export const GROUPS_SESSION_DELETED_EVENT = 'groups/session-deleted';
export const SCRIPT_NOT_SET_MESSAGE = '还没设置清理脚本的位置';
export const CLEANUP_TIMEOUT_MS = CLEANUP_PROCESS_TIMEOUT_MS;
export const AUTO_CLEANUP_FIRST_DELAY_MS = 10 * 60 * 1000;
export const AUTO_CLEANUP_INTERVAL_MS = 24 * 60 * 60 * 1000;

const OPS = new Set(['list', 'cleanAll', 'cleanSome']);
const SETTINGS_FILE = '设置.json';
const MEMBER_SERVICE = {
  feng: 'member-feng:service',
  antigravity: 'member-antigravity:service',
  marvis: 'member-marvis:service',
};
const MEMBER_LABEL = { feng: '风', antigravity: 'Antigravity', marvis: 'Marvis' };

// 清理清单的位置和脚本一致：PAI_CLEAN_REGISTRY 优先，没设时是系统临时目录里那一份。
const REGISTRY_FILE_NAME = '派子代理会话目录.json';

function cleanupRegistryPath() {
  const fromEnv = asString(process.env.PAI_CLEAN_REGISTRY ?? '');
  return fromEnv !== '' ? fromEnv : join(tmpdir(), REGISTRY_FILE_NAME);
}

/** 在清理清单里找这个群会话派出去的条目号；没登记的、坏行、别的群的、没写 groupSessionId 的都不收。 */
export async function collectGroupSessionIds(ctx, groupSessionId) {
  const file = cleanupRegistryPath();
  const scoped = typeof ctx?.fs === 'function' ? ctx.fs({ readonlyAllow: [dirname(file)] }) : null;
  if (scoped === null || typeof scoped.readText !== 'function') return [];
  let text;
  try {
    text = await scoped.readText(file);
  } catch {
    return [];
  }
  let registry;
  try {
    registry = JSON.parse(text);
  } catch {
    return [];
  }
  if (!isRecord(registry)) return [];
  const ids = [];
  for (const [id, entry] of Object.entries(registry)) {
    if (id === '' || !isRecord(entry)) continue;
    if (entry['groupSessionId'] === groupSessionId) ids.push(id);
  }
  return ids;
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function asString(value) {
  return typeof value === 'string' ? value.trim() : '';
}
function asPaths(value) {
  if (Array.isArray(value)) return value.map((item) => String(item));
  return typeof value === 'string' && value !== '' ? [value] : [];
}
function firstString(...values) {
  for (const value of values) {
    const text = asString(value);
    if (text !== '') return text;
  }
  return '';
}
function memberKey(cli) {
  const text = asString(cli);
  if (text === '风') return 'feng';
  const key = text.toLowerCase();
  return key === 'feng' || key === 'antigravity' || key === 'marvis' ? key : '';
}
function optionalService(ctx, name) {
  try {
    const direct = ctx?.[name];
    if (direct !== undefined && direct !== null) return direct;
  } catch {
    /* 没 inject 时直接取会抛 */
  }
  try {
    const value =
      typeof ctx?.reflect?.get === 'function' ? ctx.reflect.get(name, false) : undefined;
    return value === undefined || value === null ? null : value;
  } catch {
    return null;
  }
}
function deleteItemFor(key, row) {
  if (key === 'feng') return { sessionId: row.id };
  if (key === 'antigravity') return { id: row.id };
  return { conversationId: row.id };
}
function failureReason(result) {
  if (isRecord(result)) {
    const text = asString(result['error'] ?? result['原因'] ?? result['reason']);
    if (text !== '') return text;
  }
  return '成员没说为什么删不了';
}

export function parseJsonLines(stdout) {
  const lines = typeof stdout === 'string' ? stdout.split(/\r?\n/) : [];
  const rows = [];
  for (const line of lines) {
    if (line.trim() === '') continue;
    try {
      const parsed = JSON.parse(line);
      if (isRecord(parsed)) rows.push(parsed);
    } catch {
      /* 坏行跳过 */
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

export function buildCleanupArgs(op, sessionIds = []) {
  if (op === 'list') return ['--list', '--json'];
  if (op === 'cleanAll') return ['--plan', '--json'];
  if (op === 'cleanSome') return [...sessionIds.map((id) => String(id)), '--json', '--plan'];
  return [];
}

async function readSettingsText(ctx, resources) {
  const dataDir = String(resources?.dataDir ?? '').replace(/[\\/]+$/, '');
  const path = dataDir + '/' + SETTINGS_FILE;
  const scoped = typeof ctx?.fs === 'function' ? ctx.fs() : null;
  if (scoped === null || typeof scoped.readText !== 'function') return null;
  try {
    return await scoped.readText(path);
  } catch {
    return null;
  }
}

export async function readScriptPath(ctx, resources) {
  const fromEnv = asString(process.env.PAI_CLEAN_SCRIPT ?? '');
  if (fromEnv !== '') return fromEnv;
  const text = await readSettingsText(ctx, resources);
  if (text !== null) {
    try {
      const parsed = JSON.parse(text);
      const configured = isRecord(parsed) ? asString(parsed['script']) : '';
      if (configured !== '') return configured;
    } catch {
      /* 设置坏了退回自带脚本 */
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

/** 回执写插件自己的数据目录：默认作用域的受控 fs，写不了不挡这次清理。 */
async function recordReceipt(ctx, resources, receipt) {
  try {
    const scoped = typeof ctx?.fs === 'function' ? ctx.fs() : null;
    const dataDir = typeof resources?.dataDir === 'string' ? resources.dataDir : '';
    return await appendCleanupReceipt({ fs: scoped, dataDir, receipt });
  } catch {
    return { saved: false, file: null, path: null, lines: 0, dropped: 0, reason: '回执写不了' };
  }
}

/** 没跑成也要留一行：脚本没设置、跑挂、超时都算一次，回执里写明原因。 */
function failureReceipt(trigger, op, reason) {
  return buildCleanupReceipt({
    at: Date.now(),
    trigger,
    op,
    ok: false,
    looked: 0,
    deleted: 0,
    deletedByMember: {},
    notDeleted: 0,
    notDeletedReasons: [],
    reason,
  });
}

/** 真删掉的按成员数一份；认不出成员的（别人留下的）不计数。 */
function deletedByMemberOf(rows) {
  const counts = {};
  for (const row of rows) {
    const key = memberKey(row.cli);
    if (key === '') continue;
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}

/** 按成员分组调 deleteSessions；删成的交给脚本 --forget 划掉，没删成的原样回原因。 */
async function deleteByMembers(ctx, rows, executor, program, scriptPath) {
  const groups = new Map();
  const others = [];
  for (const row of rows) {
    const key = memberKey(row.cli);
    if (key === '') {
      others.push(row);
      continue;
    }
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  const deleted = [];
  const missing = [];
  const kept = [];
  const forgetIds = [];
  for (const [key, group] of groups) {
    const service = optionalService(ctx, MEMBER_SERVICE[key]);
    if (service === null || typeof service.deleteSessions !== 'function') {
      for (const row of group)
        kept.push({ ...row, action: 'skip', reason: MEMBER_LABEL[key] + '插件关着，删不了' });
      continue;
    }
    let results;
    try {
      results = await service.deleteSessions(group.map((row) => deleteItemFor(key, row)));
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      for (const row of group) kept.push({ ...row, action: 'skip', reason });
      continue;
    }
    const list = Array.isArray(results) ? results : [];
    group.forEach((row, index) => {
      const item = list[index];
      if (isRecord(item) && item.ok === true) {
        // 清单照旧划掉：文件本来就不在，说明已经处理过；但汇总只把真删的算「清掉了」。
        forgetIds.push(row.id);
        if (item.missing === true) missing.push(row);
        else deleted.push(row);
      } else {
        kept.push({ ...row, action: 'skip', reason: failureReason(item) });
      }
    });
  }
  for (const row of others)
    kept.push({ ...row, action: 'skip', reason: '没有能删这条会话的成员，删不了' });
  if (forgetIds.length > 0) {
    try {
      await executor(program, [scriptPath, '--forget', ...forgetIds], {
        timeoutMs: CLEANUP_TIMEOUT_MS,
      });
    } catch {
      /* 划清单失败不改这次结果 */
    }
  }
  return { deleted, kept, missing };
}

/** 演示只要计划；确认那遍拿计划按成员真删，仍在同一条串行队列里。 */
export async function handleSessionCleanupCommand(ctx, resources, payload, dependencies = {}) {
  const record = isRecord(payload) ? payload : {};
  const op = asString(record['op']);
  const confirmed = record['confirm'] === true;
  const sessionIds = Array.isArray(record['sessionIds'])
    ? record['sessionIds']
    : Array.isArray(record['ids'])
      ? record['ids']
      : [];
  if (!OPS.has(op))
    return emitState(ctx, op, { ok: false, message: '不认识的 op：' + (op || '未命名操作') });
  if (op === 'cleanSome' && sessionIds.length === 0)
    return emitState(ctx, op, { ok: false, confirmed, message: '还没给会话编号' });

  const trigger = normalizeTrigger(record['trigger'] ?? dependencies.trigger);
  const scriptPath = await readScriptPath(ctx, resources);
  if (scriptPath === '') {
    await recordReceipt(ctx, resources, failureReceipt(trigger, op, SCRIPT_NOT_SET_MESSAGE));
    return emitState(ctx, op, { ok: false, confirmed, message: SCRIPT_NOT_SET_MESSAGE });
  }

  const args = buildCleanupArgs(op, sessionIds);
  const executor = dependencies.executor ?? createProcessExecutor(resources?.exec);
  const program = dependencies.program ?? execPath;
  const argv = [scriptPath, ...args];
  let result;
  try {
    result = await executor(program, argv, { timeoutMs: CLEANUP_TIMEOUT_MS });
  } catch {
    await recordReceipt(
      ctx,
      resources,
      failureReceipt(trigger, op, '自动清理没跑完；稍后再点一次清理'),
    );
    return emitState(ctx, op, {
      ok: false,
      confirmed,
      script: scriptPath,
      argv,
      message: '自动清理没跑完；稍后再点一次清理',
    });
  }
  if (result?.timedOut === true || Number(result?.exitCode ?? 0) !== 0) {
    const reason =
      result?.timedOut === true
        ? CLEANUP_TIMEOUT_MS / 1000 + ' 秒没跑完'
        : asString(result?.stderr).split(/\r?\n/)[0] || '退出码 ' + result?.exitCode;
    await recordReceipt(ctx, resources, failureReceipt(trigger, op, reason));
    return emitState(ctx, op, {
      ok: false,
      confirmed,
      script: scriptPath,
      argv,
      message: '自动清理没能完成（原因：' + reason + '）',
    });
  }

  const view = parseJsonLines(result?.stdout).map(normalizeRow);
  if (op === 'list')
    return emitState(ctx, op, {
      ok: true,
      confirmed: false,
      script: scriptPath,
      argv,
      sessions: view,
      message: '列了 ' + view.length + ' 条会话',
    });

  const willDelete = view.filter((row) => row.action === 'delete');
  if (!confirmed)
    return emitState(ctx, op, {
      ok: true,
      confirmed: false,
      script: scriptPath,
      argv,
      sessions: view,
      plan: willDelete,
      willDelete,
      deleted: [],
      message: '只演示不删：会清 ' + willDelete.length + ' 个会话；确认后重发同一个命令',
    });

  const { deleted, kept, missing } = await deleteByMembers(
    ctx,
    willDelete,
    executor,
    program,
    scriptPath,
  );
  // 本来就不在的和没删成的都进「留下」那行，按原因单列，不混进「清掉了」。
  const reasons = new Map([
    ...kept.map((row) => [row.id, row.reason]),
    ...missing.map((row) => [row.id, '本来就不在']),
  ]);
  const deletedIds = new Set(deleted.map((row) => row.id));
  const sessions = view.map((row) =>
    deletedIds.has(row.id)
      ? { ...row, action: 'delete' }
      : reasons.has(row.id)
        ? { ...row, action: 'skip', reason: reasons.get(row.id) }
        : row,
  );
  for (const row of kept) if (!view.some((item) => item.id === row.id)) sessions.push(row);
  // 这一趟真删完了，回执只记条数和原因，不记会话编号、路径和对话正文。
  await recordReceipt(
    ctx,
    resources,
    buildCleanupReceipt({
      at: Date.now(),
      trigger,
      op,
      ok: true,
      looked: view.length,
      deleted: deleted.length,
      deletedByMember: deletedByMemberOf(deleted),
      // 没删成的三种都算：脚本自己判定先不删的、成员删失败的、本来就不在的。
      notDeleted: view.length - deleted.length,
      notDeletedReasons: [
        ...view
          .filter((row) => row.action !== 'delete')
          .map((row) => row.reason || '脚本判断先不删'),
        ...kept.map((row) => row.reason),
        ...missing.map(() => '本来就不在'),
      ],
      reason: '',
    }),
  );
  return emitState(ctx, op, {
    ok: true,
    confirmed: true,
    script: scriptPath,
    argv,
    sessions,
    plan: [],
    willDelete,
    deleted,
    missing,
    message:
      '已清理 ' +
      deleted.length +
      ' 个会话' +
      (missing.length > 0 ? '；本来就不在 ' + missing.length + ' 条' : ''),
  });
}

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

/** 群会话彻底删掉：拿清单里属于它的条目号，走 cleanSome 的真删路径，和手工挑几条同一串行队列。 */
export async function handleGroupSessionDeleted(ctx, resources, payload, dependencies = {}) {
  if (!isRecord(payload) || payload['type'] !== GROUPS_SESSION_DELETED_EVENT) return undefined;
  const sessionId = asString(payload['sessionId']);
  if (sessionId === '') return undefined;
  const sessionIds = await collectGroupSessionIds(ctx, sessionId);
  if (sessionIds.length === 0) return undefined;
  return handleSessionCleanupCommand(
    ctx,
    resources,
    { op: 'cleanSome', sessionIds, confirm: true, trigger: RECEIPT_TRIGGER_GROUP },
    dependencies,
  );
}

export default function apply(ctx, resources, dependencies = {}) {
  const boundDependencies = {
    ...dependencies,
    executor: dependencies.executor ?? createProcessExecutor(resources?.exec),
  };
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
  const stopSessionRecord = ctx.on(DISPATCH_SESSION_RECORD_EVENT, (payload) =>
    enqueue(() => registerDispatchSession(ctx, resources, payload, boundDependencies)),
  );
  const stopGroupDeleted = ctx.on(GROUPS_SESSION_DELETED_EVENT, (payload) =>
    enqueue(() => handleGroupSessionDeleted(ctx, resources, payload, boundDependencies)),
  );
  // 回执读法：界面经 session-cleanup:receipts 的 recentReceipts 读最近几次，知道上次几点跑的、删了几条。
  const pluginDataDir =
    typeof resources?.dataDir === 'string' && resources.dataDir !== '' ? resources.dataDir : '';
  const receiptFs = (() => {
    if (typeof ctx?.fs !== 'function') return null;
    try {
      return ctx.fs();
    } catch {
      return null;
    }
  })();
  const service = {
    /** 最近几次清理回执，按时间倒序；没有回执或读不了时给空数组。 */
    async recentReceipts(limit = DEFAULT_RECENT_RECEIPT_LIMIT) {
      return readRecentReceipts({ fs: receiptFs, dataDir: pluginDataDir, limit });
    },
  };
  const provided =
    typeof resources?.provide === 'function'
      ? resources.provide(RECEIPTS_SERVICE_NAME, service)
      : null;
  ctx.effect(
    () => () => {
      if (
        provided !== null &&
        typeof provided === 'object' &&
        typeof provided.dispose === 'function'
      )
        provided.dispose();
    },
    'session-cleanup:receipts',
  );
  ctx.effect(
    () => () => {
      if (typeof stopCommand === 'function') stopCommand();
      if (typeof stopSessionRecord === 'function') stopSessionRecord();
      if (typeof stopGroupDeleted === 'function') stopGroupDeleted();
    },
    'session-cleanup:command',
  );
  let firstTimer = null;
  let dailyTimer = null;
  async function runAutoCleanup() {
    try {
      const state = await enqueue(() =>
        handleSessionCleanupCommand(
          ctx,
          resources,
          { op: 'cleanAll', confirm: true, trigger: RECEIPT_TRIGGER_AUTO },
          boundDependencies,
        ),
      );
      const deleted = isRecord(state) && Array.isArray(state['deleted']) ? state['deleted'] : [];
      if (deleted.length > 0) {
        const members = [
          ...new Set(
            deleted
              .map((row) => (isRecord(row) ? asString(row.cli) : ''))
              .filter((name) => name !== ''),
          ),
        ];
        try {
          ctx.emit(SESSION_CLEANUP_AUTO_CLEANED_EVENT, {
            type: SESSION_CLEANUP_AUTO_CLEANED_EVENT,
            pluginId: PLUGIN_ID,
            deletedCount: deleted.length,
            members,
            summary:
              '已自动清理 ' +
              deleted.length +
              ' 个会话' +
              (members.length > 0 ? '（' + members.join('、') + '）' : ''),
            at: new Date().toISOString(),
          });
        } catch {
          /* 卸载后事件通道已收回 */
        }
      }
    } catch (error) {
      try {
        emitState(ctx, 'cleanAll', {
          ok: false,
          confirmed: true,
          message:
            '每天自动清理没能跑完（原因：' +
            (error instanceof Error ? error.message : String(error)) +
            '）',
        });
      } catch {
        /* 卸载后事件通道已收回 */
      }
    }
  }
  firstTimer = globalThis.setTimeout(() => {
    firstTimer = null;
    void runAutoCleanup();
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
