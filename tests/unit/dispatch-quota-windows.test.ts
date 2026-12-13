import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

type WindowKey = 'five_hour' | 'weekly';
interface QuotaEntry {
  resetAt: number;
  source: string;
  observedAt: number;
  remainingPercent: number | null;
  exhaustedAt: number | null;
}
interface QuotaApi {
  QUOTA_WINDOWS_FILE: string;
  loadQuotaWindows: (dir: string) => Record<string, unknown>;
  saveQuotaWindows: (dir: string, data: unknown) => boolean;
  mergeQuotaWindow: (data: unknown, event: Record<string, unknown>) => Record<string, unknown>;
  markQuotaExhausted: (data: unknown, event: Record<string, unknown>) => Record<string, unknown>;
  quotaView: (data: unknown, now?: number) => Record<string, unknown>;
  createQuotaWindows: (dir: string) => {
    data: Record<string, unknown>;
    save: () => boolean;
    merge: (event: Record<string, unknown>) => Record<string, unknown>;
    view: (now?: number) => Record<string, unknown>;
  };
}

// @ts-expect-error 模块是 .mjs，没有声明文件
const api = (await import('../../plugins/dispatch/quota-windows.mjs')) as unknown as QuotaApi;
const {
  QUOTA_WINDOWS_FILE,
  loadQuotaWindows,
  saveQuotaWindows,
  mergeQuotaWindow,
  markQuotaExhausted,
  quotaView,
  createQuotaWindows,
} = api;

/** 测试自己建的临时目录，收尾时永久删掉，不放用户盘上散落。 */
const root = mkdtempSync(join(tmpdir(), 'feng-dispatch-quota-windows-'));
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

let seq = 0;
function freshDir(): string {
  const dir = join(root, `case-${++seq}`);
  return dir;
}

function entryOf(data: unknown, member: string, account: string, window: WindowKey): QuotaEntry {
  const members = data as Record<string, Record<string, Record<string, QuotaEntry>>>;
  return members[member]![account]![window]!;
}

const T0 = 1_765_000_000_000;

describe('额度窗口按账号落盘', () => {
  it('写临时文件再改名，落盘后能原样读回（重启读回）', () => {
    const dir = freshDir();
    const data = mergeQuotaWindow(
      {},
      {
        memberId: 'claude',
        account: 'abc123def456',
        display: 'ab***@example.com',
        window: 'five_hour',
        resetAt: T0 + 3_600_000,
        source: 'auto_status',
        usedPercent: 75,
        now: T0,
      },
    );
    expect(saveQuotaWindows(dir, data)).toBe(true);
    expect(existsSync(join(dir, QUOTA_WINDOWS_FILE))).toBe(true);
    expect(JSON.parse(readFileSync(join(dir, QUOTA_WINDOWS_FILE), 'utf8'))).toEqual(data);

    // 换个实例重新读：这就是插件重启后的路子。
    const reopened = loadQuotaWindows(dir);
    expect(reopened).toEqual(data);
    expect(entryOf(reopened, 'claude', 'abc123def456', 'five_hour').remainingPercent).toBe(25);
  });

  it('两个账号、两档各记各的，不串', () => {
    let data = mergeQuotaWindow(
      {},
      {
        memberId: 'codex',
        account: 'acct-A',
        display: 'aa***@example.com',
        window: 'five_hour',
        resetAt: T0 + 1000,
        source: 'auto_error',
        now: T0,
      },
    );
    data = mergeQuotaWindow(data, {
      memberId: 'codex',
      account: 'acct-B',
      display: 'bb***@example.com',
      window: 'weekly',
      resetAt: T0 + 2000,
      source: 'auto_status',
      now: T0 + 10,
    });
    expect(entryOf(data, 'codex', 'acct-A', 'five_hour').resetAt).toBe(T0 + 1000);
    expect(entryOf(data, 'codex', 'acct-A', 'weekly')).toBeUndefined();
    expect(entryOf(data, 'codex', 'acct-B', 'weekly').resetAt).toBe(T0 + 2000);
    expect(entryOf(data, 'codex', 'acct-B', 'five_hour')).toBeUndefined();
  });

  it('人工填的那档不被更早的自动值盖掉；同一档每次看到都刷新 observedAt', () => {
    let data = mergeQuotaWindow(
      {},
      {
        memberId: 'claude',
        account: 'acct-A',
        window: 'five_hour',
        resetAt: T0 + 5000,
        source: 'manual',
        now: T0,
      },
    );
    data = mergeQuotaWindow(data, {
      memberId: 'claude',
      account: 'acct-A',
      window: 'five_hour',
      resetAt: T0 + 4000,
      source: 'auto_error',
      now: T0 + 1000,
    });
    const manual = entryOf(data, 'claude', 'acct-A', 'five_hour');
    expect(manual.resetAt).toBe(T0 + 5000);
    expect(manual.source).toBe('manual');
    expect(manual.observedAt).toBe(T0 + 1000);

    // 晚于人工值的自动值照常接管，重置时刻没变也更新 observedAt。
    data = mergeQuotaWindow(data, {
      memberId: 'claude',
      account: 'acct-A',
      window: 'five_hour',
      resetAt: T0 + 9000,
      source: 'auto_status',
      now: T0 + 2000,
    });
    expect(entryOf(data, 'claude', 'acct-A', 'five_hour').resetAt).toBe(T0 + 9000);
    data = mergeQuotaWindow(data, {
      memberId: 'claude',
      account: 'acct-A',
      window: 'five_hour',
      resetAt: T0 + 9000,
      source: 'auto_status',
      now: T0 + 3000,
    });
    expect(entryOf(data, 'claude', 'acct-A', 'five_hour').observedAt).toBe(T0 + 3000);
  });

  it('剩余拿不到是 null；耗尽到点自动清，没到点是 exhausted', () => {
    let data = mergeQuotaWindow(
      {},
      {
        memberId: 'feng',
        account: 'unknown',
        window: 'five_hour',
        resetAt: T0 + 10_000,
        source: 'auto_error',
        now: T0,
      },
    );
    expect(entryOf(data, 'feng', 'unknown', 'five_hour').remainingPercent).toBeNull();
    data = markQuotaExhausted(data, {
      memberId: 'feng',
      account: 'unknown',
      window: 'five_hour',
      now: T0 + 1000,
    });
    expect(entryOf(data, 'feng', 'unknown', 'five_hour').exhaustedAt).toBe(T0 + 1000);
    const before = quotaView(data, T0 + 5000) as Record<
      string,
      Record<string, Record<string, unknown>>
    >;
    expect(before['feng']!['unknown']!['five_hour']).toMatchObject({ exhausted: true });
    const after = quotaView(data, T0 + 10_000) as Record<
      string,
      Record<string, Record<string, unknown>>
    >;
    expect(after['feng']!['unknown']!['five_hour']).toMatchObject({ exhausted: false });
  });

  it('同一重置时刻的普通观察不清已用完，换到更晚的新窗口才清', () => {
    const resetAt = T0 + 60_000;
    let data = mergeQuotaWindow(
      {},
      {
        memberId: 'claude',
        account: 'acct-A',
        window: 'five_hour',
        resetAt,
        source: 'auto_error',
        usedPercent: 100,
        now: T0,
      },
    );
    // 照 recordQuotaFailure 的写法记下耗尽。
    data = mergeQuotaWindow(data, {
      memberId: 'claude',
      account: 'acct-A',
      window: 'five_hour',
      resetAt,
      source: 'auto_error',
      now: T0 + 1000,
      exhaustedAt: T0 + 1000,
    });
    const view = () =>
      quotaView(data, T0 + 3000) as Record<
        string,
        Record<string, Record<string, { exhausted: boolean }>>
      >;

    // 同一窗口又来一条不带 exhaustedAt 的状态观察，仍判已用完。
    data = mergeQuotaWindow(data, {
      memberId: 'claude',
      account: 'acct-A',
      window: 'five_hour',
      resetAt,
      source: 'auto_status',
      usedPercent: 100,
      now: T0 + 2000,
    });
    expect(entryOf(data, 'claude', 'acct-A', 'five_hour').exhaustedAt).toBe(T0 + 1000);
    expect(view()['claude']!['acct-A']!['five_hour']!.exhausted).toBe(true);

    // 重置时刻换成更晚的新窗口，才把耗尽清掉。
    data = mergeQuotaWindow(data, {
      memberId: 'claude',
      account: 'acct-A',
      window: 'five_hour',
      resetAt: resetAt + 3_600_000,
      source: 'auto_status',
      usedPercent: 5,
      now: T0 + 4000,
    });
    expect(entryOf(data, 'claude', 'acct-A', 'five_hour').exhaustedAt).toBeNull();
    expect(view()['claude']!['acct-A']!['five_hour']!.exhausted).toBe(false);
  });

  it('unknown 行：剩余反涨或重置时刻提前都标可能换号，读到真实账号清回', () => {
    let data = mergeQuotaWindow(
      {},
      {
        memberId: 'claude',
        account: 'unknown',
        window: 'five_hour',
        resetAt: T0 + 20_000,
        source: 'auto_status',
        remainingPercent: 10,
        now: T0,
      },
    );
    expect(
      (data as Record<string, Record<string, { suspectSwitched: boolean }>>)['claude']!['unknown']!
        .suspectSwitched,
    ).toBe(false);

    data = mergeQuotaWindow(data, {
      memberId: 'claude',
      account: 'unknown',
      window: 'five_hour',
      resetAt: T0 + 20_000,
      source: 'auto_status',
      remainingPercent: 80,
      now: T0 + 1000,
    });
    expect(
      (data as Record<string, Record<string, { suspectSwitched: boolean }>>)['claude']!['unknown']!
        .suspectSwitched,
    ).toBe(true);
    expect(entryOf(data, 'claude', 'unknown', 'five_hour').remainingPercent).toBe(80);

    // 新重置时刻比没到的旧时刻还早，也算疑点。
    data = mergeQuotaWindow(data, {
      memberId: 'claude',
      account: 'unknown',
      window: 'weekly',
      resetAt: T0 + 10_000,
      source: 'auto_error',
      now: T0 + 2000,
    });
    data = mergeQuotaWindow(data, {
      memberId: 'claude',
      account: 'unknown',
      window: 'weekly',
      resetAt: T0 + 5000,
      source: 'auto_error',
      now: T0 + 3000,
    });
    expect(
      (data as Record<string, Record<string, { suspectSwitched: boolean }>>)['claude']!['unknown']!
        .suspectSwitched,
    ).toBe(true);

    // 之后读到真实账号：疑点清掉，数字照常落在新账号上。
    data = mergeQuotaWindow(data, {
      memberId: 'claude',
      account: 'real-acct',
      display: 're***@example.com',
      window: 'five_hour',
      resetAt: T0 + 30_000,
      source: 'auto_status',
      now: T0 + 4000,
    });
    expect(
      (data as Record<string, Record<string, { suspectSwitched: boolean }>>)['claude']![
        'real-acct'
      ]!.suspectSwitched,
    ).toBe(false);
  });

  it('store 形式的 load/save/merge/view 跟单函数一致', () => {
    const dir = freshDir();
    const store = createQuotaWindows(dir);
    store.merge({
      memberId: 'claude',
      account: 'acct-A',
      display: 'ac***@example.com',
      window: 'weekly',
      resetAt: T0 + 100,
      source: 'manual',
      now: T0,
    });
    expect(store.save()).toBe(true);
    const reopened = createQuotaWindows(dir);
    const view = reopened.view(T0 + 50) as Record<string, Record<string, Record<string, unknown>>>;
    expect(view['claude']!['acct-A']).toMatchObject({
      display: 'ac***@example.com',
      suspectSwitched: false,
    });
    expect(view['claude']!['acct-A']!['weekly']).toMatchObject({
      resetAt: T0 + 100,
      exhausted: false,
    });
  });
});
