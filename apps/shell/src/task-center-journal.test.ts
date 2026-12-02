import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  JOURNAL_MAX_ATTEMPTS,
  replayJournalOnStartup,
  replayTaskCenterJournal,
  TASK_CENTER_JOURNAL_STUCK_FILE,
  type JournalWriteFs,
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

/** 照真实文件系统造一份写盘依赖，单测里换掉其中一步来模拟断电、改名被占。 */
function writeFs(overrides: Partial<JournalWriteFs> = {}): JournalWriteFs {
  return {
    openSync: (path, flags) => openSync(path, flags),
    writeFileSync: (fd, text, encoding) => writeFileSync(fd, text, encoding),
    fsyncSync: (fd) => fsyncSync(fd),
    closeSync: (fd) => closeSync(fd),
    renameSync: (from, to) => renameSync(from, to),
    existsSync: (path) => existsSync(path),
    unlinkSync: (path) => unlinkSync(path),
    sleep: () => Promise.resolve(),
    warn: () => undefined,
    pid: process.pid,
    ...overrides,
  };
}

/** Windows 上原文件被别的程序占着时改名抛的错。 */
function busyRenameError(): NodeJS.ErrnoException {
  return Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' });
}

/** 目录里还剩哪些临时文件（正常写完不该有）。 */
function tempFiles(dir: string): string[] {
  return readdirSync(dir).filter((name) => name.includes('.tmp'));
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

describe('覆盖写待写清单：先写临时文件再改名', () => {
  let dir = '';
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'feng-journal-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  });

  // a 永远不回结果、b 回：留下的就是两行（a 记了次数，b 原样）
  const sendPartial = (command: Record<string, unknown>) => {
    const id = requestIdOf(command);
    return Promise.resolve(id === 'a' ? {} : landedReply(id));
  };

  it('正常补写：留下的行照旧写进待写文件，不留临时文件', async () => {
    writeFileSync(
      join(dir, PENDING_FILE),
      `${entryLine('a', '还没补进')}\n${entryLine('b', '后面一条')}\n`,
      'utf8',
    );
    const result = await replayTaskCenterJournal(dir, sendPartial, 'run-1', undefined, writeFs());
    expect(result).toEqual({ done: 0, left: 2 });
    const lines = pendingLines(dir);
    expect(lines).toHaveLength(2);
    expect(JSON.parse(lines[0]!)).toMatchObject({
      attempts: 1,
      lastRunId: 'run-1',
      command: { payload: { requestId: 'a' } },
    });
    expect(lines[1]).toBe(entryLine('b', '后面一条'));
    expect(tempFiles(dir)).toEqual([]);
  });

  it('改名一直被占（EPERM）：原文件一个字不动，临时文件清掉，记一条日志', async () => {
    const original = `${entryLine('a', '还没补进')}\n${entryLine('b', '后面一条')}\n`;
    writeFileSync(join(dir, PENDING_FILE), original, 'utf8');
    const renamed: string[] = [];
    const slept: number[] = [];
    const warnings: string[] = [];
    const result = await replayTaskCenterJournal(
      dir,
      sendPartial,
      'run-1',
      undefined,
      writeFs({
        renameSync: (from) => {
          renamed.push(from);
          throw busyRenameError();
        },
        sleep: (ms) => {
          slept.push(ms);
          return Promise.resolve();
        },
        warn: (message) => {
          warnings.push(message);
        },
      }),
    );
    expect(result).toEqual({ done: 0, left: 2 });
    // 原文件一个字节都没动，下次打开风照旧读它补
    expect(readFileSync(join(dir, PENDING_FILE), 'utf8')).toBe(original);
    // 临时文件清掉了，不留在用户的设置目录里
    expect(tempFiles(dir)).toEqual([]);
    // 重试了几次才放弃，中间隔着短暂的等待
    expect(renamed.length).toBeGreaterThan(1);
    expect(slept).toHaveLength(renamed.length - 1);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('待写清单没写成');
  });

  it('写临时文件中途出错：原文件不变，临时文件清掉', async () => {
    const original = `${entryLine('a', '还没补进')}\n${entryLine('b', '后面一条')}\n`;
    writeFileSync(join(dir, PENDING_FILE), original, 'utf8');
    const warnings: string[] = [];
    let wrote = '';
    const result = await replayTaskCenterJournal(
      dir,
      sendPartial,
      'run-1',
      undefined,
      writeFs({
        writeFileSync: (fd, text, encoding) => {
          wrote = text;
          writeFileSync(fd, text.slice(0, 10), encoding); // 写了一半断电
          throw new Error('磁盘满了');
        },
        warn: (message) => {
          warnings.push(message);
        },
      }),
    );
    expect(wrote).toContain('"a"');
    expect(result).toEqual({ done: 0, left: 2 });
    expect(readFileSync(join(dir, PENDING_FILE), 'utf8')).toBe(original);
    expect(tempFiles(dir)).toEqual([]);
    expect(warnings).toHaveLength(1);
  });
});

describe('replayJournalOnStartup：启动补写只走一条路', () => {
  const replayCommand = {
    type: 'plugin:event',
    pluginId: 'task-board',
    event: 'task-board/command',
    requestId: 'startup-1',
    payload: { op: 'center', action: 'add', requestId: 'startup-1' },
  };

  it('连得上后台：不直写，把补写命令交给后台', async () => {
    const sent: Record<string, unknown>[] = [];
    let directCalls = 0;
    await replayJournalOnStartup({
      connect: () =>
        Promise.resolve((command) => {
          sent.push(command);
          return Promise.resolve({ states: {} });
        }),
      askBase: (send) => {
        void send(replayCommand);
      },
      replayDirect: () => {
        directCalls += 1;
      },
    });
    expect(sent).toEqual([replayCommand]);
    expect(directCalls).toBe(0);
  });

  it('连不上后台：照旧直写，不发补写命令', async () => {
    const sent: Record<string, unknown>[] = [];
    let directCalls = 0;
    await replayJournalOnStartup({
      connect: () => Promise.resolve(null),
      askBase: (send) => {
        void send(replayCommand);
      },
      replayDirect: () => {
        directCalls += 1;
      },
    });
    expect(sent).toEqual([]);
    expect(directCalls).toBe(1);
  });

  it('等连接期间报错也照样不直写', async () => {
    let directCalls = 0;
    await expect(
      replayJournalOnStartup({
        connect: () => Promise.reject(new Error('连接没等到')),
        askBase: () => undefined,
        replayDirect: () => {
          directCalls += 1;
        },
      }),
    ).rejects.toThrow('连接没等到');
    expect(directCalls).toBe(0);
  });
});
