import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
 * 次数按「打开风的次数」算，不按一次运行里的重放次数算：插件可能比连上基座晚起来，同一次打开风里会连着重放几次，
 * 那几次都没结果只算一次没补进。每行记下最后一次算数的运行 lastRunId，runId 没变就不再加 attempts。
 */

export interface JournalReplayResult {
  readonly done: number;
  readonly left: number;
}

/** 任务中心存档里「这个请求已经应用过」的台账；由调用方注入，没给就照旧只看回包。 */
export interface TaskCenterJournalApplied {
  isApplied(requestId: string): boolean;
  markApplied(requestId: string): void;
}

/** 连续这么多次打开风都没补成，就不再挡着后面记下的改动。 */
export const JOURNAL_MAX_ATTEMPTS = 3;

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

/**
 * @param runId 这一次打开风的标识（启动时生成一个）。同一次运行里重放多少次，没补进都只算一次。
 */
export async function replayTaskCenterJournal(
  settingsDir: string,
  send: (command: Record<string, unknown>) => Promise<unknown>,
  runId: string,
  applied?: TaskCenterJournalApplied,
): Promise<JournalReplayResult> {
  const file = join(settingsDir, TASK_CENTER_JOURNAL_FILE);
  if (!existsSync(file)) return { done: 0, left: 0 };
  const lines = readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '');
  const left: string[] = [];
  const stuck: string[] = [];
  let done = 0;
  for (const line of lines) {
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
  if (left.length === 0) rmSync(file, { force: true });
  else writeFileSync(file, `${left.join('\n')}\n`, 'utf8');
  return { done, left: left.length };
}
