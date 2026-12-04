/**
 * 风没开时的任务中心：主会话照样能看任务、记进展，风打开后自动补写进去。
 * 用户 2026-12-01：做过的事要留痕，风关着时进展记不进任务中心，压缩后又把做过的事做一遍，「想办法根治」。
 * - 看（task_list）：只读打开数据文件夹「设置」里的 settings.db，读完当场关，不留长读事务、不写库。
 * - 改（发布、改、取消、验收、退回、换人、暂停领活、接着领活）：一行一条追加进「设置/任务中心待写.jsonl」，回「已记下」；
 *   风下次打开时外壳按顺序重放进任务中心（apps/shell/src/task-center-journal.ts）。
 * 数据文件夹由环境变量 FENG_DATA_DIR 给（工作库根的 .mcp.json 里写）；没给就不提供离线，照旧报连不上。
 */
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { TASK_CENTER_JOURNAL_FILE } from '@feng/contracts';
import { checkToolArgs } from './core.mjs';

/**
 * 待写文件的跨进程锁：在「设置」里建一个锁目录，谁建成了谁算拿到（两个进程同时建只有一个能成）。
 * 风没开时的 MCP（本文件）往里追加、风打开后重放（plugins/dispatch/mcp/replay-journal-direct.mjs、
 * apps/shell/src/task-center-journal.ts）覆盖写，都抢这一把锁——重放途中追加的行才不会给重放的覆盖写冲掉。
 * 三个文件用的是同一个目录名，改名字要三处一起改。
 */
const JOURNAL_LOCK_DIR = '任务中心待写.lock';
const JOURNAL_LOCK_TIMEOUT_MS = 5_000;
const JOURNAL_LOCK_STALE_MS = 30_000;

/** 同步等一小会儿：这里在同步的 MCP 回包路径上，等不了 Promise。 */
function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * 拿到锁再动待写文件：拿到回 true，等超时回 false（调用方自己决定怎么办）。
 * 持锁的进程崩了没删锁时，挂过 JOURNAL_LOCK_STALE_MS 就当它没了，清掉重来。
 */
function withJournalLock(settingsDir, run) {
  const dir = join(settingsDir, JOURNAL_LOCK_DIR);
  const started = Date.now();
  for (;;) {
    try {
      mkdirSync(dir);
      break;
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
  try {
    run();
    return true;
  } finally {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // 删不掉就等它过时（JOURNAL_LOCK_STALE_MS），别把这一行丢了
    }
  }
}

/** 一行落下就 fsync：断电也不会只写半行还当作写下过。 */
function appendLine(file, line) {
  const fd = openSync(file, 'a');
  try {
    writeFileSync(fd, line, 'utf8');
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** 离线时能记下、等风打开再补写的动作；查看走只读库，其余（领、交、报卡住）只有在跑的风能做。 */
export const JOURNAL_ACTIONS = Object.freeze([
  'publish',
  'startBySelf',
  'edit',
  'cancel',
  'accept',
  'reject',
  'reassign',
  'pause',
  'resume',
  'propose',
  'approveProposal',
]);

/** 离线动作名对到在线工具名：校验按工具的 inputSchema 走，和在线 tools/call 同一道（checkToolArgs）。 */
const JOURNAL_TOOL_NAMES = Object.freeze({
  publish: 'task_publish',
  startBySelf: 'task_start',
  edit: 'task_edit',
  cancel: 'task_cancel',
  accept: 'task_accept',
  reject: 'task_reject',
  reassign: 'task_reassign',
  pause: 'task_pause',
  resume: 'task_resume',
  propose: 'task_propose',
  approveProposal: 'task_approve',
});

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 只读读出任务中心：库不在、表不在都当空。 */
export function readTaskCenter(settingsDir) {
  const file = join(settingsDir, 'settings.db');
  if (!existsSync(file)) return { tasks: [], paused: false };
  let db;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    const tasks = [];
    for (const row of db.prepare('SELECT data FROM task_center_tasks ORDER BY rowid').all()) {
      try {
        const task = JSON.parse(String(row.data));
        if (isRecord(task)) tasks.push(task);
      } catch {
        // 读不出的那一行跳过，和风自己读库时一样
      }
    }
    let paused = false;
    const meta = db.prepare('SELECT data FROM task_center_meta WHERE slot = 1').get();
    if (meta !== undefined) {
      try {
        paused = JSON.parse(String(meta.data))?.paused === true;
      } catch {
        paused = false;
      }
    }
    return { tasks, paused };
  } catch {
    return { tasks: [], paused: false };
  } finally {
    db?.close();
  }
}

/** 还没补写进去的那几条（task_list 一起报，免得主会话以为没记上又记一遍）。 */
export function readJournal(settingsDir) {
  const file = join(settingsDir, TASK_CENTER_JOURNAL_FILE);
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .flatMap((line) => {
      try {
        const entry = JSON.parse(line);
        return isRecord(entry) ? [entry] : [];
      } catch {
        return [];
      }
    });
}

/** 待补的一条给人看的样子：哪天、做什么、哪件任务、写了什么。 */
function pendingSummary(entry) {
  const payload = isRecord(entry.command?.payload) ? entry.command.payload : {};
  const input = isRecord(payload['input']) ? payload['input'] : {};
  const text = (key) => (typeof input[key] === 'string' ? input[key] : '');
  return {
    at: typeof entry.at === 'number' ? new Date(entry.at).toISOString() : '',
    action: typeof payload['action'] === 'string' ? payload['action'] : '',
    taskId: text('taskId'),
    title: text('title'),
    note: text('note').slice(0, 200),
  };
}

/**
 * 回执照风在线时的形状造（states['task-board/state'].state.center），core.mjs 不用分两套读。
 * now 可注入，测试用。
 */
export function createOfflineBridge(dataDir, now = Date.now) {
  const settingsDir = join(dataDir, '设置');
  return {
    sendCommand(command) {
      const payload = isRecord(command?.payload) ? command.payload : {};
      const op = payload['op'];
      if (command?.pluginId !== 'task-board' || (op !== 'center' && op !== 'state')) {
        return Promise.reject(
          new Error(
            '风没开：这件只有风开着才能做（任务中心的查看和发布、改、取消、验收、退回、换人、关闭自动派给成员、打开自动派给成员风关着也能记）',
          ),
        );
      }
      // query_task 发的是 op 'state'：和看任务中心一样只读回中心快照，不记待写。
      const action = op === 'state' ? 'state' : String(payload['action'] ?? '');
      const requestId = String(payload['requestId'] ?? '');
      const { tasks, paused } = readTaskCenter(settingsDir);
      const pending = readJournal(settingsDir);
      const center = {
        tasks,
        paused,
        offline: true,
        pendingCount: pending.length,
        pending: pending.map(pendingSummary),
        lastResult: null,
      };
      if (action === 'state') {
        return Promise.resolve({ states: { 'task-board/state': { state: { center } } } });
      }
      if (!JOURNAL_ACTIONS.includes(action)) {
        return Promise.reject(new Error(`风没开：「${action}」只有风开着才能做`));
      }
      // 记下前先按工具的 inputSchema 校验参数，和在线 tools/call 是同一道：
      // 不合法的不写待写文件，回 ok:false 带原因；queued:true 只表示合法且已记下。
      const toolName = JOURNAL_TOOL_NAMES[action];
      const input = isRecord(payload['input']) ? payload['input'] : {};
      const argProblem = toolName === undefined ? '' : checkToolArgs(toolName, input);
      if (argProblem !== '') {
        center.lastResult = {
          requestId,
          ok: false,
          error: `参数不对：${argProblem}`,
          queued: false,
        };
        return Promise.resolve({ states: { 'task-board/state': { state: { center } } } });
      }
      mkdirSync(settingsDir, { recursive: true });
      const entry = { at: now(), command: { ...command, payload: { ...payload } } };
      const file = join(settingsDir, TASK_CENTER_JOURNAL_FILE);
      const line = `${JSON.stringify(entry)}\n`;
      // 锁着写：风打开后重放也在同一把锁下覆盖这份文件，不会把这一行冲掉。
      // 万一等锁超时也照旧追加——追加不动已有行，重放那边发现文件变了就不覆盖，用户的改动不能丢。
      if (!withJournalLock(settingsDir, () => appendLine(file, line))) appendLine(file, line);
      center.lastResult = { requestId, ok: true, error: '', queued: true };
      center.pendingCount = pending.length + 1;
      return Promise.resolve({ states: { 'task-board/state': { state: { center } } } });
    },
  };
}
