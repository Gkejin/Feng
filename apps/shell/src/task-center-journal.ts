import {
  appendFileSync,
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { TASK_CENTER_JOURNAL_FILE } from '@feng/contracts';

/**
 * 风没开时主会话经任务中心 MCP 记下的改动（plugins/dispatch/mcp/offline.mjs 写进「设置/任务中心待写.jsonl」），
 * 风打开连上基座后按记下的顺序补写进任务中心。一条补成了就从文件里去掉，没补成的留着下次再补；
 * 全补完文件删掉。用户 2026-12-01：做过的事要留痕，风关着也不能丢。
 *
 * 某一条一直补不进（插件始终不回它的结果）时不能把后面的全堵死：每条记一个连续没补进次数 attempts，
 * 到 JOURNAL_MAX_ATTEMPTS 次就挪到「任务中心补不进.jsonl」留着给人看，后面的照旧补。
 *
 * 覆盖写待写清单照 plugins/dispatch/mcp/replay-journal-direct.mjs 的写法：先写同目录临时文件、fsync，再改名盖过去。
 * 写到一半断电时要么还是原来那份、要么已经是新的一份，不会留下写了一半的行。
 *
 * 次数按「打开风的次数」算，不按一次运行里的重放次数算：插件可能比连上基座晚起来，同一次打开风里会连着重放几次，
 * 那几次都没结果只算一次没补进。每行记下最后一次算数的运行 lastRunId，runId 没变就不再加 attempts。
 *
 * 风没开时的 MCP（plugins/dispatch/mcp/offline.mjs）会在补写途中往同一个文件追加，所以补写这么做：
 * - 开工先照一张快照当这一批，照它一条条补；补写途中追加的行都接在快照后面。
 * - 收尾在跨进程锁里合并：留下的行 + 快照之后追加的新行，按记下的先后重写回去，一行不丢。
 *   文件被别人整份改过（对不上快照）或等不到锁，就一个字节都不动，留给下次打开风再补。
 */

export interface JournalReplayResult {
  readonly done: number;
  readonly left: number;
}

/** 往任务中心发命令的通道：连上后台后走后台的插件事件管道。 */
export type JournalSend = (command: Record<string, unknown>) => Promise<unknown>;

/** 任务中心存档里「这个请求已经应用过」的台账；由调用方注入，没给就照旧只看回包。 */
export interface TaskCenterJournalApplied {
  isApplied(requestId: string): boolean;
  markApplied(requestId: string): void;
}

/** 连续这么多次打开风都没补成，就不再挡着后面记下的改动。 */
export const JOURNAL_MAX_ATTEMPTS = 3;

/**
 * 待写文件的跨进程锁目录名：和 plugins/dispatch/mcp/offline.mjs、replay-journal-direct.mjs 用同一个，
 * 三处抢同一把锁，改名字要三处一起改。
 */
const JOURNAL_LOCK_DIR = '任务中心待写.lock';
const JOURNAL_LOCK_TIMEOUT_MS = 5_000;
const JOURNAL_LOCK_STALE_MS = 30_000;
/** 等锁最多转这么多圈：写盘依赖里的等待被换成空实现时也不会死转。 */
const JOURNAL_LOCK_MAX_ROUNDS = 20_000;

/** 补不进的记录挪到这里，不再反复重放，也不丢。 */
export const TASK_CENTER_JOURNAL_STUCK_FILE = '任务中心补不进.jsonl';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 回执里有这一条的结果才算补成（任务清单插件还没起来时回的状态里没有它）。 */
function landed(reply: unknown, requestId: string): boolean {
  if (!isRecord(reply) || !isRecord(reply['states'])) return false;
  const board = reply['states']['task-board/state'];
  const state = isRecord(board) ? board['state'] : null;
  const center = isRecord(state) ? state['center'] : null;
  const result = isRecord(center) ? center['lastResult'] : null;
  return isRecord(result) && result['requestId'] === requestId;
}

/** 这条连续几次没补成；老文件里没记的按 0 算。 */
function attemptsOf(entry: Record<string, unknown>): number {
  const raw = entry['attempts'];
  return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 0;
}

/** 上次算数的是哪一次打开风；老文件里没记的算没算过。 */
function lastRunIdOf(entry: Record<string, unknown>): string {
  const raw = entry['lastRunId'];
  return typeof raw === 'string' ? raw : '';
}

function withProgress(entry: Record<string, unknown>, attempts: number, lastRunId: string): string {
  return JSON.stringify({ ...entry, attempts, lastRunId });
}

/** 补写待写清单用到的文件操作；单测里换掉其中几步来模拟断电、文件被别的程序占着。 */
export interface JournalWriteFs {
  readonly openSync: (path: string, flags: string) => number;
  readonly writeFileSync: (fd: number, text: string, encoding: BufferEncoding) => void;
  readonly fsyncSync: (fd: number) => void;
  readonly closeSync: (fd: number) => void;
  readonly renameSync: (from: string, to: string) => void;
  readonly existsSync: (path: string) => boolean;
  readonly unlinkSync: (path: string) => void;
  readonly sleep: (ms: number) => Promise<void>;
  readonly warn: (message: string) => void;
  readonly pid: number;
}

const DEFAULT_JOURNAL_WRITE_FS: JournalWriteFs = {
  openSync: (path, flags) => openSync(path, flags),
  writeFileSync: (fd, text, encoding) => writeFileSync(fd, text, encoding),
  fsyncSync: (fd) => fsyncSync(fd),
  closeSync: (fd) => closeSync(fd),
  renameSync: (from, to) => renameSync(from, to),
  existsSync: (path) => existsSync(path),
  unlinkSync: (path) => unlinkSync(path),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  warn: (message) => console.warn(message),
  pid: process.pid,
};

/** Windows 上原文件正被别的程序打开时改名会被挡一下（EPERM/EBUSY），隔一小会儿再试几次。 */
const JOURNAL_RENAME_ATTEMPTS = 4;
const JOURNAL_RENAME_RETRY_MS = 20;

/** 改名被挡是因为原文件被占着（不是权限或路径根本不对），等一下多半就好了。 */
function busyError(error: unknown): boolean {
  const code =
    typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined;
  return code === 'EPERM' || code === 'EBUSY';
}

/**
 * 覆盖写待写清单：先写同目录临时文件、fsync，再改名盖过去，断电不会把文件截成半截。
 * 改名一直被占就清掉临时文件、原文件原样留着（下次打开风照旧读它补），并记一条日志。
 */
async function writeJournalFile(
  file: string,
  text: string,
  deps: JournalWriteFs = DEFAULT_JOURNAL_WRITE_FS,
): Promise<void> {
  const temp = `${file}.tmp-${deps.pid}`;
  let fd: number | null = null;
  try {
    fd = deps.openSync(temp, 'w');
    deps.writeFileSync(fd, text, 'utf8');
    deps.fsyncSync(fd);
    deps.closeSync(fd);
    fd = null;
    for (let attempt = 1; ; attempt += 1) {
      try {
        deps.renameSync(temp, file);
        return;
      } catch (error) {
        if (attempt >= JOURNAL_RENAME_ATTEMPTS || !busyError(error)) throw error;
        await deps.sleep(JOURNAL_RENAME_RETRY_MS);
      }
    }
  } catch (error) {
    if (fd !== null) {
      try {
        deps.closeSync(fd);
      } catch {
        // 关不上也照样往下清临时文件
      }
    }
    try {
      if (deps.existsSync(temp)) deps.unlinkSync(temp);
    } catch {
      // 临时文件清不掉也不动原文件，下次打开风照旧读原文件补
    }
    deps.warn(`待写清单没写成，原文件留着下次再补：${String(error)}`);
  }
}

/** 待写文件里现有的行；文件不在就当空的。 */
function readJournalLines(file: string): string[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '');
}

/** 现在的文件还是开工那张快照打头：后面接的都是补写途中追加的新行。 */
function samePrefix(current: readonly string[], snapshot: readonly string[]): boolean {
  if (current.length < snapshot.length) return false;
  return snapshot.every((line, index) => current[index] === line);
}

/**
 * 拿待写文件的跨进程锁：锁目录建成就拿到了（风没开时的 MCP 也在同一把锁下追加）。
 * 持锁的进程崩了没删锁，挂过 JOURNAL_LOCK_STALE_MS 就当它没了；等超时回 false，调用方一个文件都不动。
 */
async function acquireJournalLock(settingsDir: string, deps: JournalWriteFs): Promise<boolean> {
  const dir = join(settingsDir, JOURNAL_LOCK_DIR);
  const started = Date.now();
  for (let round = 0; round < JOURNAL_LOCK_MAX_ROUNDS; round += 1) {
    try {
      mkdirSync(dir);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      try {
        if (Date.now() - statSync(dir).mtimeMs > JOURNAL_LOCK_STALE_MS) {
          rmSync(dir, { recursive: true, force: true });
          continue;
        }
      } catch {
        // 锁刚被放掉：下一轮再建
      }
      if (Date.now() - started >= JOURNAL_LOCK_TIMEOUT_MS) return false;
      await deps.sleep(5 + Math.floor(Math.random() * 10));
    }
  }
  return false;
}

function releaseJournalLock(settingsDir: string): void {
  try {
    rmSync(join(settingsDir, JOURNAL_LOCK_DIR), { recursive: true, force: true });
  } catch {
    // 删不掉就等它过时，不影响这次已经合好的待写文件
  }
}

/** 删待写文件：Windows 上文件被占着会抖一下，隔一会儿再试几次。 */
async function removeJournalFile(file: string, deps: JournalWriteFs): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      deps.unlinkSync(file);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') return;
      if (attempt >= JOURNAL_RENAME_ATTEMPTS || !busyError(error)) throw error;
      await deps.sleep(JOURNAL_RENAME_RETRY_MS * attempt);
    }
  }
}

/**
 * 收尾合并：留下的行在前、快照之后追加的新行在后，都在锁里做，别的进程追加的行不会给冲掉。
 * 回合并后待写里还剩几行；等不到锁、文件被别人整份改过、写不进去时原文件一个字节都不动，回留下的行数。
 */
async function mergeJournalLines(
  settingsDir: string,
  snapshot: readonly string[],
  keep: readonly string[],
  writeFs: JournalWriteFs,
): Promise<number> {
  const file = join(settingsDir, TASK_CENTER_JOURNAL_FILE);
  const locked = await acquireJournalLock(settingsDir, writeFs);
  if (!locked) {
    writeFs.warn('待写清单被别的程序占着，这次先不覆盖，下次打开风再补');
    return keep.length;
  }
  try {
    const current = readJournalLines(file);
    if (!samePrefix(current, snapshot)) {
      writeFs.warn('待写清单在补写途中被别的程序整份改过，这次不覆盖，下次打开风再补');
      return keep.length;
    }
    const next = [...keep, ...current.slice(snapshot.length)];
    if (next.length === 0) await removeJournalFile(file, writeFs);
    else await writeJournalFile(file, `${next.join('\n')}\n`, writeFs);
    return next.length;
  } finally {
    releaseJournalLock(settingsDir);
  }
}

/**
 * @param runId 这一次打开风的标识（启动时生成一个）。同一次运行里重放多少次，没补进都只算一次。
 */
export async function replayTaskCenterJournal(
  settingsDir: string,
  send: JournalSend,
  runId: string,
  applied?: TaskCenterJournalApplied,
  writeFs: JournalWriteFs = DEFAULT_JOURNAL_WRITE_FS,
): Promise<JournalReplayResult> {
  const file = join(settingsDir, TASK_CENTER_JOURNAL_FILE);
  if (!existsSync(file)) return { done: 0, left: 0 };
  // 开工先照一张快照当这一批：补写途中追加的行都接在它后面，收尾合并时原样留住
  const snapshot = readJournalLines(file);
  const left: string[] = [];
  const stuck: string[] = [];
  let done = 0;
  for (const line of snapshot) {
    let entry: unknown;
    try {
      entry = JSON.parse(line);
    } catch {
      continue; // 读不出的行补不了，也不留着反复报
    }
    if (!isRecord(entry)) continue;
    const command = entry['command'];
    const payload = isRecord(command) ? command['payload'] : null;
    const raw = isRecord(payload) ? payload['requestId'] : undefined;
    const requestId = typeof raw === 'string' ? raw : '';
    if (!isRecord(command) || requestId === '') continue;
    // 台账里记过就直接删行：这条已经应用过，再发一遍会重复改任务中心。
    if (applied?.isApplied(requestId) === true) {
      done += 1;
      continue;
    }
    // 前面有一条没补成，后面的也先不补，保持记下时的先后（发布在前、改在后）
    if (left.length > 0) {
      left.push(line);
      continue;
    }
    let ok: boolean;
    try {
      const reply = await send({ ...command, type: 'plugin:event' });
      ok = landed(reply, requestId);
    } catch {
      ok = false;
    }
    if (ok) {
      applied?.markApplied(requestId);
      done += 1;
      continue;
    }
    // 同一次打开风里已经算过这一条没补进，再重放也不加次数，免得一次运行就把正常的记录挪走
    const attempts = lastRunIdOf(entry) === runId ? attemptsOf(entry) : attemptsOf(entry) + 1;
    const stored = withProgress(entry, attempts, runId);
    // 还没到次数就留着下次打开风再补，并挡住后面的；到了就挪走，让后面的接着补
    if (attempts < JOURNAL_MAX_ATTEMPTS) left.push(stored);
    else stuck.push(stored);
  }
  if (stuck.length > 0) {
    try {
      appendFileSync(
        join(settingsDir, TASK_CENTER_JOURNAL_STUCK_FILE),
        `${stuck.join('\n')}\n`,
        'utf8',
      );
    } catch {
      left.push(...stuck); // 挪不出去就先留着，别把用户的改动弄丢
    }
  }
  return { done, left: await mergeJournalLines(settingsDir, snapshot, left, writeFs) };
}

/**
 * 启动时补写待写清单：连上后台就让后台补（用后台那条插件命令通道），连不上才退回窗口直写。
 * 连接和两条补写路径都注入，窗口启动时按现状选一条，单测不用起 Electron 就能验。
 */
export async function replayJournalOnStartup(deps: {
  /** 等这趟启动连上后台：连上给发命令的通道，没连上给 null。 */
  readonly connect: () => Promise<JournalSend | null>;
  /** 连上后台时怎么把待写清单交给后台补。 */
  readonly askBase: (send: JournalSend) => Promise<void> | void;
  /** 连不上后台时退回原来的直写。 */
  readonly replayDirect: () => Promise<void> | void;
}): Promise<void> {
  const send = await deps.connect();
  if (send === null) {
    await deps.replayDirect();
    return;
  }
  await deps.askBase(send);
}
