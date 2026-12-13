/**
 * 风启动前把「设置/任务中心待写.jsonl」按记下的顺序直写进任务库：风没开的那套直写桥一条条发，
 * 已应用/发成的删行，回包明说没成的挪进「任务中心补不进.jsonl」，库忙抛错的留这行和后面的、停下。
 * dryRun 只算每一步计划，一个文件都不动。
 *
 * 风没开时的 MCP 会在重放途中（甚至别的进程里）接着往同一个文件追加，所以重放这么做：
 * - 开工先照一张快照当这一批，照它一条条补；重放途中追加的行都接在快照后面。
 * - 收尾在跨进程锁里合并：留下的行 + 快照后面追加的新行，按记下的先后重写回去，一行不丢。
 *   文件被别人整份改过（对不上快照）就一个字节都不动，留给下次再补。
 * - 同一条连续 JOURNAL_MAX_ATTEMPTS 次都没补进（抛错、不回结果）就挪进补不进文件，别堵住后面的。
 * - Windows 上文件被占着改名会 EBUSY/EPERM 抖一下：等一会儿再试几次。
 */
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import process from 'node:process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTaskCenterStore, openStore } from '@feng/store';
import { TASK_CENTER_JOURNAL_FILE } from '@feng/contracts';
import { createDirectBridge } from './direct.mjs';

const require = createRequire(import.meta.url);
// 和 direct.mjs 用同一份迁移目录：node 解析到 dist，vitest 里也照那份走。
const STORE_MIGRATIONS_DIR = join(dirname(require.resolve('@feng/store')), 'migrations');
/** 一直补不进的记录留在这里给人看，和在线补写同一个文件。 */
const STUCK_FILE = '任务中心补不进.jsonl';
/** 连续这么多次重放都没补进，就挪进补不进文件，别堵住后面的。 */
const JOURNAL_MAX_ATTEMPTS = 3;
/**
 * 待写文件的跨进程锁目录名：和 plugins/dispatch/mcp/offline.mjs、
 * apps/shell/src/task-center-journal.ts 用同一个，三处抢同一把锁，改名字要三处一起改。
 */
const JOURNAL_LOCK_DIR = '任务中心待写.lock';
const JOURNAL_LOCK_TIMEOUT_MS = 5_000;
const JOURNAL_LOCK_STALE_MS = 30_000;
/** Windows 上文件被占着（EBUSY/EPERM）时改名会抖一下，隔一会儿重试几次多半就成。 */
const BUSY_RETRY_ATTEMPTS = 4;
const BUSY_RETRY_MS = 20;

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value) {
  return typeof value === 'string' ? value : '';
}

/** 这条待写给人看的样子：动作、哪件任务、什么标题。坏行给空值。 */
function summaryOf(entry) {
  const command = isRecord(entry) ? entry['command'] : null;
  const payload = isRecord(command) ? command['payload'] : null;
  const input = isRecord(payload) ? payload['input'] : null;
  const action = str(payload?.['action']) || (str(payload?.['op']) === 'state' ? 'state' : '');
  return {
    at: isRecord(entry) && typeof entry['at'] === 'number' ? entry['at'] : '',
    action,
    taskId: str(input?.['taskId']),
    title: str(input?.['title']),
  };
}

function requestIdOf(entry) {
  const command = isRecord(entry) ? entry['command'] : null;
  const payload = isRecord(command) ? command['payload'] : null;
  return str(payload?.['requestId']);
}

/** 台账里记过就别再发一遍：上次已经应用成了。 */
function applied(dataDir, requestId) {
  const dbFile = join(dataDir, '设置', 'settings.db');
  if (!existsSync(dbFile)) throw new Error('任务中心存档不存在：' + dbFile);
  const store = openStore(dbFile, STORE_MIGRATIONS_DIR);
  try {
    return createTaskCenterStore(store).isApplied(requestId);
  } finally {
    store.close();
  }
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** 文件被别的程序占着（不是权限或路径根本不对）：等一下多半就好了。 */
function busyError(error) {
  const code = typeof error === 'object' && error !== null ? error.code : undefined;
  return code === 'EPERM' || code === 'EBUSY' || code === 'EACCES';
}

/**
 * 拿跨进程锁：锁目录建成就拿到了；持锁的进程崩了没删锁，挂过 JOURNAL_LOCK_STALE_MS 就当它没了。
 * 等超时回 false，调用方一个文件都不动。
 */
function takeJournalLock(settingsDir) {
  const dir = join(settingsDir, JOURNAL_LOCK_DIR);
  const started = Date.now();
  for (;;) {
    try {
      mkdirSync(dir);
      return true;
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
      try {
        if (Date.now() - statSync(dir).mtimeMs > JOURNAL_LOCK_STALE_MS) {
          rmSync(dir, { recursive: true, force: true });
          continue;
        }
      } catch {
        // 锁刚被放掉：下一轮再建
      }
      if (Date.now() - started >= JOURNAL_LOCK_TIMEOUT_MS) return false;
      sleepSync(5 + Math.floor(Math.random() * 10));
    }
  }
}

function releaseJournalLock(settingsDir) {
  try {
    rmSync(join(settingsDir, JOURNAL_LOCK_DIR), { recursive: true, force: true });
  } catch {
    // 删不掉就等它过时，不影响这次已经合好的待写文件
  }
}

/** 改名盖过去：被占着就等一会儿再试，试到次数或别的错才抛。 */
function renameWithRetry(from, to, io) {
  const rename = io.renameSync ?? renameSync;
  const sleep = io.sleep ?? sleepSync;
  for (let attempt = 1; ; attempt += 1) {
    try {
      rename(from, to);
      return;
    } catch (error) {
      if (attempt >= BUSY_RETRY_ATTEMPTS || !busyError(error)) throw error;
      sleep(BUSY_RETRY_MS * attempt);
    }
  }
}

/** 删文件：被占着也等一会儿再试，别把没删掉的当删掉了。 */
function removeWithRetry(file, io) {
  const sleep = io.sleep ?? sleepSync;
  for (let attempt = 1; ; attempt += 1) {
    try {
      rmSync(file, { force: true });
      return;
    } catch (error) {
      if (attempt >= BUSY_RETRY_ATTEMPTS || !busyError(error)) throw error;
      sleep(BUSY_RETRY_MS * attempt);
    }
  }
}

/** 照在线补写的写法：先落同目录临时文件再改名，别写一半留个残文件；临时文件名随机，两个进程不会撞。 */
function writeLines(file, lines, io = {}) {
  const temp = `${file}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  try {
    writeFileSync(temp, `${lines.join('\n')}\n`, 'utf8');
    renameWithRetry(temp, file, io);
  } catch (error) {
    try {
      rmSync(temp, { force: true });
    } catch {
      // 临时文件清不掉也不动待写文件，下次照旧补
    }
    throw error;
  }
}

/** 待写文件里现有的行；文件不在就当空的。 */
function readLines(file) {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '');
}

/** 现在的文件还是开工那张快照打头：后面接的都是重放途中追加的新行。 */
function samePrefix(current, snapshot) {
  if (current.length < snapshot.length) return false;
  return snapshot.every((line, index) => current[index] === line);
}

/** 这条连续几次没补进、上次算数的是哪一回；老文件里没记的按 0 算。 */
function attemptsOf(entry) {
  const raw = isRecord(entry) ? entry['attempts'] : undefined;
  return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 0;
}

function lastRunIdOf(entry) {
  const raw = isRecord(entry) ? entry['lastRunId'] : undefined;
  return typeof raw === 'string' ? raw : '';
}

function withProgress(entry, attempts, lastRunId) {
  return JSON.stringify({ ...entry, attempts, lastRunId });
}

function parseLine(line) {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
}

/** 回包里这一条的结果才算数；插件没起来、状态里没带上 result 都按没成处理。 */
function resultOf(reply) {
  const board =
    isRecord(reply) && isRecord(reply['states']) ? reply['states']['task-board/state'] : null;
  const state = isRecord(board) ? board['state'] : null;
  const center = isRecord(state) ? state['center'] : null;
  const result = isRecord(center) ? center['lastResult'] : null;
  return isRecord(result) ? result : null;
}

/**
 * 按待写文件里的先后补写，返回 { done, failed, left, plan }。
 * done 是删掉的行数（含读不出的坏行），failed 是挪进补不进的行数，left 是留在待写里的行数。
 * dryRun 不算 done/failed/left，只把每行「做什么、会怎样」放进 plan。
 * bridge / io / runId 只给单测用：换掉发命令的一头、模拟 Windows 上改名抖动、把一次重放算作哪一回。
 */
export async function replayJournalDirect({
  dataDir,
  dryRun = false,
  runId = `${process.pid}-${Date.now()}`,
  bridge: injectedBridge = null,
  io = {},
} = {}) {
  const settingsDir = join(dataDir, '设置');
  const file = join(settingsDir, TASK_CENTER_JOURNAL_FILE);
  const plan = [];
  if (!existsSync(file)) return { done: 0, failed: 0, left: 0, plan };

  const warn = io.warn ?? ((message) => process.stderr.write(`${message}\n`));
  // 开工先照一张快照当这一批：重放途中追加的行都接在它后面，合并时原样留住
  const snapshot = readLines(file);
  const bridge = injectedBridge ?? createDirectBridge({ dataDir });
  const keep = [];
  const stuck = [];
  let done = 0;
  let failed = 0;
  let stopped = false;

  for (const line of snapshot) {
    const entry = parseLine(line);
    const summary = summaryOf(entry);
    if (stopped) {
      // 前面有一条抛错：保持记下时的先后，这行和后面的都留着下次再补。
      keep.push(line);
      plan.push({ ...summary, outcome: 'kept-stopped' });
      continue;
    }
    const requestId = requestIdOf(entry);
    if (!isRecord(entry) || !isRecord(entry['command']) || requestId === '') {
      // 读不出或没编号的行补不了，也不留着反复报。
      plan.push({ ...summary, outcome: dryRun ? 'drop-invalid' : 'dropped-invalid' });
      if (!dryRun) done += 1;
      continue;
    }
    if (dryRun) {
      // 只算计划：不查台账、不发命令，一个文件都不写。
      plan.push({ ...summary, outcome: 'would-send' });
      continue;
    }
    // 同一次重放里已经算过这条没补进，就不再往上加一次
    const attempts = lastRunIdOf(entry) === runId ? attemptsOf(entry) : attemptsOf(entry) + 1;
    const stored = withProgress(entry, attempts, runId);
    /** 这一次没补进：还没到次数就留着下次再补并挡住后面的，到了就挪走、后面的接着补。 */
    const holdBack = () => {
      if (attempts < JOURNAL_MAX_ATTEMPTS) {
        stopped = true;
        keep.push(stored);
        plan.push({ ...summary, outcome: 'kept-error' });
        return;
      }
      failed += 1;
      stuck.push(stored);
      plan.push({ ...summary, outcome: 'moved-stuck' });
    };
    let alreadyApplied;
    try {
      alreadyApplied = applied(dataDir, requestId);
    } catch {
      stopped = true;
      keep.push(line);
      plan.push({ ...summary, outcome: 'kept-error' });
      continue;
    }
    if (alreadyApplied) {
      done += 1;
      plan.push({ ...summary, outcome: 'deleted-applied' });
      continue;
    }
    let reply;
    try {
      reply = await bridge.sendCommand({ ...entry['command'], type: 'plugin:event' });
    } catch {
      // 库忙等瞬时问题：这行和后面的按先后留着，连着几次都不成再挪走，别一直堵着队。
      holdBack();
      continue;
    }
    const result = resultOf(reply);
    if (result !== null && result['ok'] === true) {
      done += 1;
      plan.push({ ...summary, outcome: 'deleted-ok' });
      continue;
    }
    if (result !== null && result['ok'] === false) {
      // 回包明说没成：补不了就是补不了，当场挪进补不进文件，后面的照旧补。
      failed += 1;
      stuck.push(stored);
      plan.push({ ...summary, outcome: 'moved-stuck' });
      continue;
    }
    // 插件没起来、状态里没带上结果：这一趟不算成，按次数决定留着还是挪走。
    holdBack();
  }

  if (dryRun) return { done: 0, failed: 0, left: 0, plan };

  if (stuck.length > 0) {
    try {
      appendFileSync(join(settingsDir, STUCK_FILE), `${stuck.join('\n')}\n`, 'utf8');
    } catch {
      // 挪不出去就留在待写里，别把用户的改动弄丢。
      keep.push(...stuck);
      failed -= stuck.length;
      for (const item of plan) if (item.outcome === 'moved-stuck') item.outcome = 'kept-error';
    }
  }
  // 收尾合并：留下的行在前、快照之后追加的新行在后，都在锁里做，别的进程追加不会给冲掉
  let left = keep.length;
  let merged = null;
  const locked = takeJournalLock(settingsDir);
  if (locked) {
    try {
      const current = readLines(file);
      if (samePrefix(current, snapshot)) {
        const next = [...keep, ...current.slice(snapshot.length)];
        if (next.length === 0) removeWithRetry(file, io);
        else writeLines(file, next, io);
        merged = next.length;
      } else {
        // 文件被别人整份改过：一个字节都不动，留给下次再补
        warn('待写清单在补写途中被别的程序整份改过，这次不覆盖，下次打开风再补。');
      }
    } catch (error) {
      // 写不进去就原样留着，下次照旧补；补成的那些有台账兜着，不会重复改任务中心
      warn(`待写清单没写成，原文件留着下次再补：${String(error)}`);
    } finally {
      releaseJournalLock(settingsDir);
    }
  } else {
    warn('待写清单被别的程序占着，这次先不覆盖，下次打开风再补。');
  }
  if (merged !== null) left = merged;
  return { done, failed, left, plan };
}

// 命令行：node replay-journal-direct.mjs --data-dir <目录> [--dry-run]
if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  let dataDir = '';
  let dryRun = false;
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--data-dir') {
      dataDir = args[i + 1] ?? '';
      i += 1;
    } else if (args[i] === '--dry-run') {
      dryRun = true;
    }
  }
  if (dataDir === '') {
    process.stderr.write('用法：node replay-journal-direct.mjs --data-dir <目录> [--dry-run]\n');
    process.exitCode = 1;
  } else {
    replayJournalDirect({ dataDir, dryRun })
      .then((result) => process.stdout.write(`${JSON.stringify(result, null, 2)}\n`))
      .catch((error) => {
        process.stderr.write(`${String(error)}\n`);
        process.exitCode = 1;
      });
  }
}
