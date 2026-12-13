import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const modulePath = String('../../plugins/session-cleanup/server/index.mjs');
const {
  AUTO_CLEANUP_FIRST_DELAY_MS,
  SESSION_CLEANUP_COMMAND_EVENT,
  default: applySessionCleanup,
} = (await import(modulePath)) as unknown as {
  AUTO_CLEANUP_FIRST_DELAY_MS: number;
  SESSION_CLEANUP_COMMAND_EVENT: string;
  default: (ctx: unknown, resources: unknown, deps: { executor: unknown }) => Promise<void> | void;
};

const receiptsModulePath = String('../../plugins/session-cleanup/receipts.mjs');
const { KEEP_RECEIPT_LINES, RECEIPT_FILE_NAME } = (await import(receiptsModulePath)) as unknown as {
  KEEP_RECEIPT_LINES: number;
  RECEIPT_FILE_NAME: string;
};

type Receipt = Record<string, unknown>;
interface ExecResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  timedOut: boolean;
}
interface Harness {
  receipts(): Receipt[];
  receiptText(): string;
  provided: Map<string, unknown>;
  states: Record<string, unknown>[];
  dispatch(payload: Record<string, unknown>): Promise<void>;
  unload(): void;
}

const SCRIPT = 'D:/临时/清理辅助蜂群会话.cjs';
const DATA_DIR = 'D:/临时/风数据/插件数据/session-cleanup';
const RECEIPT_PATH = join(DATA_DIR, RECEIPT_FILE_NAME);
const SETTINGS_SUFFIX = '设置.json';

function planLine(id: string, cli = '风'): string {
  return JSON.stringify({
    家名: cli,
    会话编号: id,
    状态: '可清理',
    动作: 'delete',
    原因: '',
    路径: ['C:/临时/会话.jsonl'],
  });
}
function keepLine(id: string, cli = '风', reason = '最近 15 分钟有改动，还在跑'): string {
  return JSON.stringify({
    家名: cli,
    会话编号: id,
    状态: '在跑',
    动作: 'skip',
    原因: reason,
    路径: [],
  });
}

/** 受控 fs 的内存版：设置.json 照常给脚本位置，其余文件按读写改内存里那份。 */
function makeMemoryFs(initial: Record<string, string> = {}) {
  const files = new Map<string, string>(Object.entries(initial));
  const fs = {
    exists: (path: string) => Promise.resolve(files.has(path)),
    readText: (path: string) => {
      if (path.endsWith(SETTINGS_SUFFIX))
        return Promise.resolve(JSON.stringify({ script: SCRIPT }));
      const text = files.get(path);
      return text === undefined ? Promise.reject(new Error('没有这个文件')) : Promise.resolve(text);
    },
    writeText: (path: string, text: string) => {
      files.set(path, text);
      return Promise.resolve();
    },
    writeTextAtomic: (path: string, text: string) => {
      files.set(path, text);
      return Promise.resolve();
    },
    mkdir: () => Promise.resolve(),
  };
  return { files, fs };
}

function makeHarness(
  options: {
    initial?: Record<string, string>;
    plan?: string;
    services?: Record<string, unknown>;
    executor?: (
      program: string,
      args: readonly string[],
      execOptions: { timeoutMs: number },
    ) => Promise<ExecResult>;
  } = {},
): Harness {
  const { files, fs } = makeMemoryFs(options.initial);
  const listeners = new Map<string, Set<(payload: Record<string, unknown>) => unknown>>();
  const states: Record<string, unknown>[] = [];
  const provided = new Map<string, unknown>();
  const disposers: (() => unknown)[] = [];
  const ctx: Record<string, unknown> = {
    fs: () => fs,
    on(event: string, listener: (payload: Record<string, unknown>) => unknown) {
      const set = listeners.get(event) ?? new Set();
      set.add(listener);
      listeners.set(event, set);
      return () => {
        set.delete(listener);
      };
    },
    emit(event: string, payload: Record<string, unknown>) {
      if (event === SESSION_CLEANUP_COMMAND_EVENT) return;
      states.push(payload);
    },
    effect(cb: () => (() => unknown) | void) {
      const stop = cb();
      if (typeof stop === 'function') disposers.push(stop);
      return () => undefined;
    },
    ...(options.services ?? {}),
  };
  const executor = (
    program: string,
    args: readonly string[],
    execOptions: { timeoutMs: number },
  ): Promise<ExecResult> => {
    if (options.executor) return options.executor(program, args, execOptions);
    return Promise.resolve({
      stdout: args.includes('--plan') || args.includes('--list') ? (options.plan ?? '') : '',
      stderr: '',
      exitCode: 0,
      timedOut: false,
    });
  };
  void applySessionCleanup(
    ctx,
    {
      dataDir: DATA_DIR,
      provide(name: string, value: unknown) {
        provided.set(name, value);
        return {
          dispose() {
            provided.delete(name);
          },
        };
      },
    },
    { executor },
  );
  return {
    provided,
    states,
    receipts() {
      const text = files.get(RECEIPT_PATH) ?? '';
      return text
        .split(/\r?\n/)
        .filter((line) => line.trim() !== '')
        .map((line) => JSON.parse(line) as Receipt);
    },
    receiptText() {
      return files.get(RECEIPT_PATH) ?? '';
    },
    async dispatch(payload) {
      await Promise.all(
        [...(listeners.get(SESSION_CLEANUP_COMMAND_EVENT) ?? [])].map((l) => l(payload)),
      );
    },
    unload() {
      for (const dispose of [...disposers].reverse()) void dispose();
    },
  };
}

async function advance(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
}

const FENG_OK = {
  'member-feng:service': {
    deleteSessions: () => Promise.resolve([{ id: 's-1', ok: true, error: '' }]),
  },
};

describe('清理回执：每次跑都留一行', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('每天自动跑一次记一行：时刻、触发方式、看了几条、删了几条、按成员分', async () => {
    const harness = makeHarness({
      plan: planLine('s-1', '风') + '\n' + keepLine('s-2'),
      services: FENG_OK,
    });
    await advance(AUTO_CLEANUP_FIRST_DELAY_MS);
    const rows = harness.receipts();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      trigger: 'auto',
      triggerText: '每天自动',
      op: 'cleanAll',
      ok: true,
      looked: 2,
      deleted: 1,
      deletedByMember: { feng: 1, antigravity: 0, marvis: 0 },
      notDeleted: 1,
      notDeletedReasons: [{ reason: '最近 15 分钟有改动，还在跑', count: 1 }],
    });
    expect(String(rows[0]?.['atText'])).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/u);
    expect(Number(rows[0]?.['at'])).toBeGreaterThan(0);
  });

  it('手动删记一行 manual；演示那一遍不记', async () => {
    const harness = makeHarness({ plan: planLine('s-1', '风'), services: FENG_OK });
    await harness.dispatch({ op: 'cleanAll' });
    expect(harness.receipts()).toEqual([]);
    await harness.dispatch({ op: 'cleanAll', confirm: true });
    const rows = harness.receipts();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ trigger: 'manual', triggerText: '手动清理', deleted: 1 });
  });

  it('删不掉的记条数和原因摘要，按成员分的三条路都给齐', async () => {
    const harness = makeHarness({
      plan:
        planLine('s-1', '风') +
        '\n' +
        planLine('s-9', 'Antigravity') +
        '\n' +
        planLine('s-3', 'Marvis'),
      services: {
        'member-feng:service': FENG_OK['member-feng:service'],
        'member-antigravity:service': {
          deleteSessions: () => Promise.resolve([{ id: 's-9', ok: false, error: '命令没装' }]),
        },
      },
    });
    await harness.dispatch({ op: 'cleanAll', confirm: true });
    const row = harness.receipts()[0]!;
    expect(row).toMatchObject({
      ok: true,
      looked: 3,
      deleted: 1,
      deletedByMember: { feng: 1, antigravity: 0, marvis: 0 },
      notDeleted: 2,
    });
    expect(row['notDeletedReasons']).toEqual(
      expect.arrayContaining([
        { reason: '命令没装', count: 1 },
        { reason: 'Marvis插件关着，删不了', count: 1 },
      ]),
    );
  });

  it('脚本没跑成也留一行，写明原因', async () => {
    const harness = makeHarness({
      executor: () => Promise.reject(new Error('起不来')),
    });
    await harness.dispatch({ op: 'cleanAll', confirm: true });
    const rows = harness.receipts();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      ok: false,
      trigger: 'manual',
      deleted: 0,
      notDeleted: 0,
      reason: '自动清理没跑完；稍后再点一次清理',
    });
  });

  it('超过 90 行丢掉最旧的，只留最近 90 行', async () => {
    expect(KEEP_RECEIPT_LINES).toBe(90);
    const seeded = Array.from({ length: 90 }, (_unused, index) =>
      JSON.stringify({
        at: 1000 + index,
        trigger: 'auto',
        op: 'cleanAll',
        ok: true,
        deleted: index,
      }),
    ).join('\n');
    const harness = makeHarness({
      initial: { [RECEIPT_PATH]: seeded + '\n' },
      plan: planLine('s-1', '风'),
      services: FENG_OK,
    });
    await harness.dispatch({ op: 'cleanAll', confirm: true });
    const rows = harness.receipts();
    expect(rows).toHaveLength(90);
    expect(rows[0]?.['at']).toBe(1001);
    expect(rows.at(-1)).toMatchObject({ trigger: 'manual', deleted: 1 });
  });

  it('回执里没有会话编号、路径和对话正文', async () => {
    const harness = makeHarness({ plan: planLine('s-secret-1', '风'), services: FENG_OK });
    await harness.dispatch({ op: 'cleanAll', confirm: true });
    const text = harness.receiptText();
    expect(text).not.toContain('s-secret-1');
    expect(text).not.toContain('C:/临时');
    expect(text).not.toContain('会话.jsonl');
    const row = harness.receipts()[0]!;
    expect(Object.keys(row)).not.toContain('id');
    expect(Object.keys(row)).not.toContain('paths');
    expect(Object.keys(row)).not.toContain('sessions');
  });

  it('服务 recentReceipts 按时间倒序取最近几次，坏行跳过', async () => {
    const seeded = [
      JSON.stringify({ at: 1000, trigger: 'auto', deleted: 1 }),
      '这一行坏了',
      JSON.stringify({ at: 2000, trigger: 'manual', deleted: 2 }),
      JSON.stringify({ at: 3000, trigger: 'manual', deleted: 3 }),
    ].join('\n');
    const harness = makeHarness({ initial: { [RECEIPT_PATH]: seeded + '\n' } });
    const service = harness.provided.get('receipts') as {
      recentReceipts(limit?: number): Promise<Receipt[]>;
    };
    expect(service).toBeDefined();
    const rows = await service.recentReceipts(2);
    expect(rows.map((row) => row['at'])).toEqual([3000, 2000]);
    expect(rows[0]).toMatchObject({ trigger: 'manual', triggerText: '手动清理', deleted: 3 });
    const all = await service.recentReceipts();
    expect(all.map((row) => row['at'])).toEqual([3000, 2000, 1000]);
    harness.unload();
    expect(harness.provided.has('receipts')).toBe(false);
  });
});
