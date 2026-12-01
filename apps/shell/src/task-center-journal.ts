import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { TASK_CENTER_JOURNAL_FILE } from '@feng/contracts';

/**
 * 风没开时主会话经任务中心 MCP 记下的改动（plugins/dispatch/mcp/offline.mjs 写进「设置/任务中心待写.jsonl」），
 * 风打开连上基座后按记下的顺序补写进任务中心。一条补成了就从文件里去掉，没补成的留着下次再补；
 * 全补完文件删掉。用户 2026-12-01：做过的事要留痕，风关着也不能丢。
 */

export interface JournalReplayResult {
  readonly done: number;
  readonly left: number;
}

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

export async function replayTaskCenterJournal(
  settingsDir: string,
  send: (command: Record<string, unknown>) => Promise<unknown>,
): Promise<JournalReplayResult> {
  const file = join(settingsDir, TASK_CENTER_JOURNAL_FILE);
  if (!existsSync(file)) return { done: 0, left: 0 };
  const lines = readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '');
  const left: string[] = [];
  let done = 0;
  for (const line of lines) {
    let entry: unknown;
    try {
      entry = JSON.parse(line);
    } catch {
      continue; // 读不出的行补不了，也不留着反复报
    }
    const command = isRecord(entry) ? entry['command'] : null;
    const payload = isRecord(command) ? command['payload'] : null;
    const raw = isRecord(payload) ? payload['requestId'] : undefined;
    const requestId = typeof raw === 'string' ? raw : '';
    if (!isRecord(command) || requestId === '') continue;
    // 前面有一条没补成，后面的也先不补，保持记下时的先后（发布在前、改在后）
    if (left.length > 0) {
      left.push(line);
      continue;
    }
    try {
      const reply = await send({ ...command, type: 'plugin:event' });
      if (landed(reply, requestId)) done += 1;
      else left.push(line);
    } catch {
      left.push(line);
    }
  }
  if (left.length === 0) rmSync(file, { force: true });
  else writeFileSync(file, `${left.join('\n')}\n`, 'utf8');
  return { done, left: left.length };
}
