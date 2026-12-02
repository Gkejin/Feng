import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  JOURNAL_MAX_ATTEMPTS,
  replayTaskCenterJournal,
  TASK_CENTER_JOURNAL_STUCK_FILE,
} from './task-center-journal';

const PENDING_FILE = '任务中心待写.jsonl';

/** 照 plugins/dispatch/mcp/offline.mjs 写下的形状造一条：{ at, command: { pluginId, payload } }。 */
function entryLine(requestId: string, title: string): string {
  return JSON.stringify({
    at: Date.UTC(2026, 11, 1, 8, 0, 0),
    command: {
      pluginId: 'task-board',
      payload: { op: 'center', action: 'add', requestId, input: { title } },
    },
  });
}

/** 插件回了这一条的结果。 */
function landedReply(requestId: string) {
  return {
    states: { 'task-board/state': { state: { center: { lastResult: { requestId, ok: true } } } } },
  };
}

function requestIdOf(command: Record<string, unknown>): string {
  const payload = command['payload'];
  const id =
    typeof payload === 'object' && payload !== null
      ? (payload as Record<string, unknown>)['requestId']
      : '';
  return typeof id === 'string' ? id : '';
}

function pendingLines(dir: string): string[] {
  return readFileSync(join(dir, PENDING_FILE), 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '');
}

function stuckLines(dir: string): string[] {
  const file = join(dir, TASK_CENTER_JOURNAL_STUCK_FILE);
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '');
}

describe('replayTaskCenterJournal', () => {
  let dir = '';
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'feng-journal-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  });

  it('正常一条一次补成，待写文件删掉', async () => {
    writeFileSync(join(dir, PENDING_FILE), `${entryLine('r1', '发布一条')}\n`, 'utf8');
    const sent: string[] = [];
    const result = await replayTaskCenterJournal(
      dir,
      (command) => {
        sent.push(requestIdOf(command));
        return Promise.resolve(landedReply(requestIdOf(command)));
      },
      'run-1',
    );
    expect(result).toEqual({ done: 1, left: 0 });
    expect(sent).toEqual(['r1']);
    expect(existsSync(join(dir, PENDING_FILE))).toBe(false);
    expect(stuckLines(dir)).toEqual([]);
  });

  it('台账里已应用的行直接删掉，不发命令', async () => {
    writeFileSync(
      join(dir, PENDING_FILE),
      `${entryLine('done', '已经应用')}\n${entryLine('r1', '还没应用')}\n`,
      'utf8',
    );
    const marked: string[] = [];
    const applied = {
      isApplied: (requestId: string) => requestId === 'done',
      markApplied: (requestId: string) => {
        marked.push(requestId);
      },
    };
    const sent: string[] = [];
    const result = await replayTaskCenterJournal(
      dir,
      (command) => {
        sent.push(requestIdOf(command));
        return Promise.resolve(landedReply(requestIdOf(command)));
      },
      'run-1',
      applied,
    );
    expect(result).toEqual({ done: 2, left: 0 });
    expect(sent).toEqual(['r1']);
    expect(marked).toEqual(['r1']);
    expect(existsSync(join(dir, PENDING_FILE))).toBe(false);
  });

  it('landed 判定补成后记进台账', async () => {
    writeFileSync(join(dir, PENDING_FILE), `${entryLine('r1', '发布一条')}\n`, 'utf8');
    const marked: string[] = [];
    const applied = {
      isApplied: () => false,
      markApplied: (requestId: string) => {
        marked.push(requestId);
      },
    };
    const result = await replayTaskCenterJournal(
      dir,
      () => Promise.resolve(landedReply('r1')),
      'run-1',
      applied,
    );
    expect(result).toEqual({ done: 1, left: 0 });
    expect(marked).toEqual(['r1']);
  });

  it('同一次打开风里连着重放 5 次都没补进：只算 1 次，不挪走', async () => {
    // 插件比连上基座晚起来时就是这样：同一条一次运行里被重放好几次
    writeFileSync(
      join(dir, PENDING_FILE),
      `${entryLine('a', '还没补进')}\n${entryLine('b', '后面一条')}\n`,
      'utf8',
    );
    const send = (command: Record<string, unknown>) => {
      const id = requestIdOf(command);
      return Promise.resolve(id === 'a' ? {} : landedReply(id));
    };
    for (let i = 0; i < 5; i += 1) {
      expect(await replayTaskCenterJournal(dir, send, 'run-1')).toEqual({ done: 0, left: 2 });
    }
    const lines = pendingLines(dir);
    expect(lines).toHaveLength(2);
    expect(JSON.parse(lines[0]!)).toMatchObject({ attempts: 1, lastRunId: 'run-1' });
    expect(lines[1]).toBe(entryLine('b', '后面一条'));
    expect(stuckLines(dir)).toEqual([]);
  });

  it('连续 3 次打开风都没补进：第 3 次挪走，后面那条补成', async () => {
    // a 永远不回结果，b 回；a 没补成时 b 不许越过它先补
    writeFileSync(
      join(dir, PENDING_FILE),
      `${entryLine('a', '永远补不进')}\n${entryLine('b', '后面一条')}\n`,
      'utf8',
    );
    const sent: string[] = [];
    const send = (command: Record<string, unknown>) => {
      const id = requestIdOf(command);
      sent.push(id);
      return Promise.resolve(id === 'a' ? {} : landedReply(id));
    };

    // 第 1 次打开风：a 没落地，记 1 次，b 原样留着不越过它
    expect(await replayTaskCenterJournal(dir, send, 'run-1')).toEqual({ done: 0, left: 2 });
    expect(sent).toEqual(['a']);
    const lines = pendingLines(dir);
    expect(lines).toHaveLength(2);
    expect(JSON.parse(lines[0]!)).toMatchObject({ attempts: 1, lastRunId: 'run-1' });
    expect(lines[1]).toBe(entryLine('b', '后面一条'));

    // 第 2 次打开风：仍是 a 没落地，记 2 次
    sent.length = 0;
    expect(await replayTaskCenterJournal(dir, send, 'run-2')).toEqual({ done: 0, left: 2 });
    expect(sent).toEqual(['a']);
    expect(JSON.parse(pendingLines(dir)[0]!)).toMatchObject({ attempts: 2, lastRunId: 'run-2' });

    // 第 3 次打开风：a 连续 3 次没补成，挪到「任务中心补不进.jsonl」，b 接着补成，待写文件删掉
    sent.length = 0;
    expect(await replayTaskCenterJournal(dir, send, 'run-3')).toEqual({ done: 1, left: 0 });
    expect(sent).toEqual(['a', 'b']);
    expect(existsSync(join(dir, PENDING_FILE))).toBe(false);
    const stuck = stuckLines(dir);
    expect(stuck).toHaveLength(1);
    expect(JSON.parse(stuck[0]!)).toMatchObject({
      attempts: JOURNAL_MAX_ATTEMPTS,
      command: { payload: { requestId: 'a' } },
    });
  });

  it('读不出的行照旧丢掉，后面的照常补', async () => {
    writeFileSync(
      join(dir, PENDING_FILE),
      `不是 JSON\n{"at":1,"command":{"payload":{}}}\n${entryLine('r1', '一条')}\n`,
      'utf8',
    );
    const sent: string[] = [];
    const result = await replayTaskCenterJournal(
      dir,
      (command) => {
        sent.push(requestIdOf(command));
        return Promise.resolve(landedReply(requestIdOf(command)));
      },
      'run-1',
    );
    expect(result).toEqual({ done: 1, left: 0 });
    expect(sent).toEqual(['r1']);
    expect(existsSync(join(dir, PENDING_FILE))).toBe(false);
  });

  it('老文件里没有 attempts 的按 0 算，第一次没补成记成 1', async () => {
    writeFileSync(join(dir, PENDING_FILE), `${entryLine('a', '老记录')}\n`, 'utf8');
    const result = await replayTaskCenterJournal(dir, () => Promise.resolve({}), 'run-1');
    expect(result).toEqual({ done: 0, left: 1 });
    expect(JSON.parse(pendingLines(dir)[0]!)).toMatchObject({ attempts: 1, lastRunId: 'run-1' });
  });
});
