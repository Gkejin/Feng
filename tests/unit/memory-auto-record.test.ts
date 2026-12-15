// 覆盖：plugins/memory
/**
 * 自动记录要求：默认关一次都不跑；按档位到点跑；换档当场重排；前一次没完不重叠；
 * 脚本不在不起进程并说清缺什么；退出码 2 不算成功；输出乱码不抛错；
 * 重启后离上次成功不到间隔不补跑、超过了才补跑；卸载后没有活着的定时器。
 * 全程假时钟，进程用假的 exec.run，脚本是临时目录里的假文件。
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MEMORY_STORE_SERVICE, createMemoryStore, openStore } from '../../packages/store/src/index';
import { findSecrets, redact } from '../../packages/redact/index.mjs';

const migrationsDir = fileURLToPath(new URL('../../packages/store/migrations', import.meta.url));
const { default: applyMemoryPlugin } = (await import('../../plugins/memory/server/index.mjs')) as {
  default: (ctx: unknown, resources: unknown) => Promise<(() => Promise<void>) | undefined>;
};

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const SCRIPT_SEGMENTS = ['技能', 'ai-memory', 'scripts', '维护', '要求账本.cjs'];
const OK_LINE = JSON.stringify({ 结果: '记了 1 条', 原话: 3, 新记: 1, 重开: 0, 失败批: 0 });

type Dict = Record<string, unknown>;
interface Answer {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
}
interface RunCall {
  readonly command: string;
  readonly args: readonly string[];
  readonly options: {
    readonly cwd?: string;
    readonly env?: Record<string, string>;
    readonly timeoutMs?: number;
  };
}

function answer(stdout: string, code: number | null = 0): Answer {
  return { code, stdout: `跑的日志\n${stdout}\n`, stderr: '', timedOut: false };
}

/** 假的 exec.run：记下每次起的命令；next 决定这次怎么回。 */
function fakeExec(next: () => Promise<Answer> | Answer = () => answer(OK_LINE)) {
  const calls: RunCall[] = [];
  return {
    calls,
    exec: {
      run(command: string, args: readonly string[], options: RunCall['options'] = {}) {
        calls.push({ command, args, options });
        return Promise.resolve(next());
      },
    },
  };
}

/** 临时目录里的记忆文件夹；withScript 为 false 时脚本不在。 */
function memoryFolder(withScript = true): string {
  const root = mkdtempSync(join(tmpdir(), 'memory-auto-record-'));
  if (withScript) {
    mkdirSync(join(root, ...SCRIPT_SEGMENTS.slice(0, -1)), { recursive: true });
    writeFileSync(join(root, ...SCRIPT_SEGMENTS), '// 假脚本，只给测试用\n', 'utf8');
  }
  return root;
}

function scriptOf(root: string): string {
  return join(root, ...SCRIPT_SEGMENTS);
}

function makeMemory() {
  const dir = mkdtempSync(join(tmpdir(), 'memory-auto-record-db-'));
  const store = openStore(join(dir, 'memory.db'), migrationsDir);
  return createMemoryStore(store, { redact, findSecrets });
}

/** 宿主定时器的形状：回 { dispose() }，记下还活着的个数，验收卸载有没有清干净。 */
function fakeTimers() {
  let live = 0;
  const wrap = (clear: () => void) => {
    live += 1;
    let done = false;
    return {
      dispose() {
        if (done) return;
        done = true;
        live -= 1;
        clear();
      },
    };
  };
  return {
    live: () => live,
    timer: {
      setTimeout(callback: () => void, ms: number) {
        let handle: { dispose(): void } | null = null;
        const id = setTimeout(() => {
          handle?.dispose();
          callback();
        }, ms);
        handle = wrap(() => clearTimeout(id));
        return handle;
      },
      setInterval(callback: () => void, ms: number) {
        const id = setInterval(callback, ms);
        return wrap(() => clearInterval(id));
      },
    },
  };
}

/** 同步实现的受控文件能力，只为假时钟下的测试：读写都在临时目录里，回的 Promise 立即落定。 */
function syncFs() {
  return () => ({
    exists: (path: string) => Promise.resolve(existsSync(path)),
    list: (path: string) => Promise.resolve(readdirSync(path)),
    readText: (path: string) => Promise.resolve(readFileSync(path, 'utf8')),
    writeTextAtomic: (path: string, text: string) =>
      Promise.resolve(writeFileSync(path, text, 'utf8')),
    mkdir: (path: string, options?: { recursive?: boolean }) =>
      Promise.resolve(mkdirSync(path, options)),
  });
}

async function start(values: Dict, { exec, dataDir }: { exec: unknown; dataDir: string }) {
  const states: Dict[] = [];
  const logs: Dict[] = [];
  const timers = fakeTimers();
  const settings = { all: () => ({ values }) };
  const dispose = await applyMemoryPlugin(
    {
      [MEMORY_STORE_SERVICE]: makeMemory(),
      'settings:service': settings,
      fs: syncFs(),
      on: () => () => undefined,
      effect: (register: () => () => void) => register(),
      emit: (type: string, payload: Dict) => {
        if (type === 'memory/state') states.push(payload['state'] as Dict);
        else logs.push(payload);
      },
    },
    { timer: timers.timer, exec, dataDir },
  );
  const lastAuto = (): Dict | undefined => {
    const found = states.filter((state) => state['op'] === 'autoRecord');
    return found.at(-1)?.['autoRecord'] as Dict | undefined;
  };
  return { states, logs, timers, dispose, lastAuto };
}

/** 把「现在」定在测试开始的那一刻；之后只用相对时间推。 */
function pinNow() {
  vi.useFakeTimers();
  vi.setSystemTime(new Date());
}

afterEach(() => {
  vi.useRealTimers();
});

describe('自动记录要求', () => {
  it('默认关：三天过去一次都不起进程', async () => {
    pinNow();
    const folder = memoryFolder();
    const { calls, exec } = fakeExec();
    const h = await start(
      { 'memory.rulesPath': folder },
      { exec, dataDir: mkdtempSync(join(tmpdir(), 'auto-data-')) },
    );
    try {
      await vi.advanceTimersByTimeAsync(3 * 24 * HOUR);
      expect(calls).toHaveLength(0);
    } finally {
      await h.dispose?.();
    }
  });

  it('没成功过：两分钟后先跑一次，之后每小时一次；命令、环境、目录、超时都照约定', async () => {
    pinNow();
    const folder = memoryFolder();
    const { calls, exec } = fakeExec();
    const h = await start(
      { 'memory.autoRecord': '1h', 'memory.rulesPath': folder },
      { exec, dataDir: mkdtempSync(join(tmpdir(), 'auto-data-')) },
    );
    try {
      await vi.advanceTimersByTimeAsync(2 * MINUTE - 1);
      expect(calls).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(1);
      expect(calls).toHaveLength(1);
      const [first] = calls;
      expect(first?.command).toBe(process.execPath);
      expect(first?.args).toEqual([scriptOf(folder), '抽', '--自动']);
      expect(first?.options.cwd).toBe(folder);
      expect(first?.options.env).toEqual({ ELECTRON_RUN_AS_NODE: '1' });
      expect(first?.options.timeoutMs).toBe(15 * MINUTE);
      await vi.advanceTimersByTimeAsync(HOUR);
      expect(calls).toHaveLength(2);
    } finally {
      await h.dispose?.();
    }
  });

  it('每小时换成 15 分钟：当场重排，不等原来的整点', async () => {
    pinNow();
    const folder = memoryFolder();
    const values: Dict = { 'memory.autoRecord': '1h', 'memory.rulesPath': folder };
    const { calls, exec } = fakeExec();
    const h = await start(values, { exec, dataDir: mkdtempSync(join(tmpdir(), 'auto-data-')) });
    try {
      await vi.advanceTimersByTimeAsync(30 * MINUTE);
      expect(calls).toHaveLength(1);
      values['memory.autoRecord'] = '15m';
      // 设置没有变更通知：轮询现读一次就发现改了，当场按 15 分钟重排。
      // 离上次成功已过 15 分钟，重排后两分钟就跑，不等到满一小时。
      await vi.advanceTimersByTimeAsync(10_000);
      await vi.advanceTimersByTimeAsync(2 * MINUTE);
      expect(calls).toHaveLength(2);
    } finally {
      await h.dispose?.();
    }
  });

  it('前一次没跑完，到点的这一次跳过，不重叠', async () => {
    pinNow();
    const folder = memoryFolder();
    let release: () => void = () => undefined;
    const { calls, exec } = fakeExec(
      () =>
        new Promise<Answer>((resolve) => {
          release = () => resolve(answer(OK_LINE));
        }),
    );
    const h = await start(
      { 'memory.autoRecord': '15m', 'memory.rulesPath': folder },
      { exec, dataDir: mkdtempSync(join(tmpdir(), 'auto-data-')) },
    );
    try {
      await vi.advanceTimersByTimeAsync(15 * MINUTE);
      expect(calls).toHaveLength(1);
      // 第一次还挂着：30 分钟那次到点，不再起第二个进程。
      await vi.advanceTimersByTimeAsync(15 * MINUTE);
      expect(calls).toHaveLength(1);
      release();
      await vi.advanceTimersByTimeAsync(0);
      // 跑完之后照常排下一次。
      await vi.advanceTimersByTimeAsync(15 * MINUTE);
      expect(calls).toHaveLength(2);
    } finally {
      await h.dispose?.();
    }
  });

  it('脚本不在：不起进程，状态里说清找不到脚本', async () => {
    pinNow();
    const folder = memoryFolder(false);
    const { calls, exec } = fakeExec();
    const h = await start(
      { 'memory.autoRecord': '1h', 'memory.rulesPath': folder },
      { exec, dataDir: mkdtempSync(join(tmpdir(), 'auto-data-')) },
    );
    try {
      await vi.advanceTimersByTimeAsync(HOUR);
      expect(calls).toHaveLength(0);
      expect(String(h.lastAuto()?.['note'])).toContain('找不到');
      expect(String(h.lastAuto()?.['note'])).toContain('要求账本.cjs');
    } finally {
      await h.dispose?.();
    }
  });

  it('退出码 2：有几批没拿到，不算成功，不存「上次成功」，下次照排', async () => {
    pinNow();
    const folder = memoryFolder();
    const dataDir = mkdtempSync(join(tmpdir(), 'auto-data-'));
    const partial = JSON.stringify({ 结果: '有批没拿到', 原话: 0, 新记: 0, 重开: 0, 失败批: 2 });
    const { calls, exec } = fakeExec(() => answer(partial, 2));
    const h = await start(
      { 'memory.autoRecord': '1h', 'memory.rulesPath': folder },
      { exec, dataDir },
    );
    try {
      await vi.advanceTimersByTimeAsync(HOUR);
      expect(calls).toHaveLength(1);
      expect(h.lastAuto()?.['lastOkAt']).toBeNull();
      expect(String(h.lastAuto()?.['note'])).toContain('2 批');
      expect(existsSync(join(dataDir, 'auto-record.json'))).toBe(false);
      await vi.advanceTimersByTimeAsync(HOUR);
      expect(calls).toHaveLength(2);
    } finally {
      await h.dispose?.();
    }
  });

  it('输出乱码：解析不出来也不抛错，按退出码算成功', async () => {
    pinNow();
    const folder = memoryFolder();
    const { calls, exec } = fakeExec(() => answer('这不是 JSON {{{', 0));
    const h = await start(
      { 'memory.autoRecord': '1h', 'memory.rulesPath': folder },
      { exec, dataDir: mkdtempSync(join(tmpdir(), 'auto-data-')) },
    );
    try {
      await vi.advanceTimersByTimeAsync(HOUR);
      expect(calls).toHaveLength(1);
      expect(h.lastAuto()?.['lastOkAt']).not.toBeNull();
      expect(String(h.lastAuto()?.['note'])).toContain('看不懂');
    } finally {
      await h.dispose?.();
    }
  });

  it('重启后：照上次成功的时刻接着数，不重新数；早过了的两分钟后补跑一次', async () => {
    pinNow();
    const folder = memoryFolder();
    const dataDir = mkdtempSync(join(tmpdir(), 'auto-data-'));
    const settingsValues = { 'memory.autoRecord': '1h', 'memory.rulesPath': folder };

    // 第一次开着：第 2 分钟跑成功，「上次成功」存进数据文件夹。
    const first = fakeExec();
    const a = await start(settingsValues, { exec: first.exec, dataDir });
    await vi.advanceTimersByTimeAsync(3 * MINUTE);
    expect(first.calls).toHaveLength(1);
    await a.dispose?.();
    expect(existsSync(join(dataDir, 'auto-record.json'))).toBe(true);

    // 第 33 分钟重启：两分钟后不跑，到第 62 分钟（离上次成功满一小时）才跑。
    await vi.advanceTimersByTimeAsync(30 * MINUTE);
    const second = fakeExec();
    const b = await start(settingsValues, { exec: second.exec, dataDir });
    await vi.advanceTimersByTimeAsync(3 * MINUTE);
    expect(second.calls).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(27 * MINUTE);
    expect(second.calls).toHaveLength(1);
    await b.dispose?.();

    // 再过一个半小时重启：离上次成功已超过一小时，两分钟后补跑一次。
    await vi.advanceTimersByTimeAsync(90 * MINUTE);
    const third = fakeExec();
    const c = await start(settingsValues, { exec: third.exec, dataDir });
    await vi.advanceTimersByTimeAsync(2 * MINUTE + 1000);
    expect(third.calls).toHaveLength(1);
    await c.dispose?.();
  });

  it('卸载后没有活着的定时器', async () => {
    pinNow();
    const folder = memoryFolder();
    const { exec } = fakeExec();
    const h = await start(
      { 'memory.autoRecord': '1h', 'memory.rulesPath': folder },
      { exec, dataDir: mkdtempSync(join(tmpdir(), 'auto-data-')) },
    );
    expect(h.timers.live()).toBeGreaterThan(0);
    await h.dispose?.();
    expect(h.timers.live()).toBe(0);
  });
});
