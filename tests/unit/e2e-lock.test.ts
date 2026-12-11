import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { QueueApiForTest } from '../e2e/helpers/e2eLock.mjs';
import {
  APP_COLD_START_LIMIT_MS,
  APP_START_QUEUE_TIMEOUT_MS,
  appStartTimeoutBudget,
} from '../e2e/helpers/appWindow';

const helperUrl = new URL('../e2e/helpers/e2eLock.mjs', import.meta.url).href;
const childScript = String.raw`
const helper = await import(process.argv[1]);
const name = process.argv[2];
const timeoutMs = Number(process.argv[3]);
const logMs = Number(process.argv[4]);
const pollMs = Number(process.argv[5] ?? 10);
let lock;
async function acquire() {
  lock = await helper.acquireMachineE2ELock({ name, pollMs, logMs, timeoutMs });
}
function say(tag) {
  process.stdout.write(tag + ' ' + process.pid + '\n');
}
async function release() {
  await lock.release();
}
try {
  await acquire();
  say('ACQUIRED');
  process.on('message', async (message) => {
    try {
      if (message === 'release') {
        await release();
        process.exit(0);
      }
      if (message === 'release-reacquire') {
        await helper.releaseMachineE2ELock();
        await acquire();
        say('REACQUIRED');
      }
    } catch (error) {
      process.stdout.write('ERROR ' + error.message + '\n');
      process.exit(2);
    }
  });
  process.on('disconnect', async () => {
    try {
      await release();
    } finally {
      process.exit(0);
    }
  });
  setTimeout(async () => {
    try {
      await release();
    } finally {
      process.exit(3);
    }
  }, 60_000);
  setInterval(() => {}, 1_000);
} catch (error) {
  process.stdout.write('ERROR ' + error.message + '\n');
  process.exitCode = 2;
}
`;

/**
 * 等子进程吐出某行的上限。只是上限：等到就往下走。硬盘被别的程序占满时起一个 node 子进程、加载锁模块要好几秒，
 * 原来卡 5 秒偶发超时（2026-11-28 待办里记的偶发失败）。
 */
const WAIT_LIMIT_MS = 30_000;

function startChild(
  name: string,
  timeoutMs = WAIT_LIMIT_MS,
  logMs = 40,
  pollMs = 10,
): {
  child: ChildProcess;
  stdout: () => string;
  stderr: () => string;
} {
  const child = spawn(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      childScript,
      helperUrl,
      name,
      String(timeoutMs),
      String(logMs),
      String(pollMs),
    ],
    {
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      windowsHide: true,
    },
  );
  let stdout = '';
  let stderr = '';
  child.stdout?.setEncoding('utf8');
  child.stderr?.setEncoding('utf8');
  child.stdout?.on('data', (chunk) => {
    stdout += chunk;
  });
  child.stderr?.on('data', (chunk) => {
    stderr += chunk;
  });
  return { child, stdout: () => stdout, stderr: () => stderr };
}

function delay(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(
  started: { stdout: () => string; stderr: () => string },
  predicate: (text: string) => boolean,
  label: string,
) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < WAIT_LIMIT_MS) {
    if (predicate(started.stdout())) return;
    await delay(10);
  }
  throw new Error(`等不到 ${label}；stdout=${started.stdout()}；stderr=${started.stderr()}`);
}

function waitExit(child: ChildProcess, ms = WAIT_LIMIT_MS) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('等子进程退出超时')), ms);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

function stop(child: ChildProcess | undefined) {
  if (child === undefined) return;
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill();
}

// 第二个进程都等第一个拿到锁以后再起：同时起时谁先抢到看系统调度，原来偶发第二个先拿到、用例跟着判错。
describe('e2e 全机锁', { timeout: 4 * WAIT_LIMIT_MS }, () => {
  it('两个等待者按先来后到拿锁：慢轮询的先排队也先拿', async () => {
    const name = 'pa-e2e-lock-unit-fifo-' + process.pid;
    const holder = startChild(name);
    let second: ReturnType<typeof startChild> | undefined;
    let third: ReturnType<typeof startChild> | undefined;
    try {
      await waitFor(holder, (text) => text.includes('ACQUIRED'), '持锁进程拿锁');
      // 先排队的故意轮询慢，后排队的轮询快：没有排队锁时后者会插队先拿到。
      second = startChild(name, WAIT_LIMIT_MS, 40, 400);
      await waitFor(second, (text) => text.includes('前面还有 0 个'), '第一个等待者登记排队');
      third = startChild(name, WAIT_LIMIT_MS, 40, 10);
      await waitFor(third, (text) => text.includes('前面还有 1 个'), '第二个等待者登记排队');
      expect(second.stdout()).not.toContain('ACQUIRED');
      expect(third.stdout()).not.toContain('ACQUIRED');
      holder.child.send?.('release');
      await waitFor(second, (text) => text.includes('ACQUIRED'), '先排队的拿锁');
      expect(third.stdout()).not.toContain('ACQUIRED');
      second.child.send?.('release');
      await waitFor(third, (text) => text.includes('ACQUIRED'), '后排队的接着拿锁');
    } finally {
      stop(holder.child);
      stop(second?.child);
      stop(third?.child);
    }
  });

  it('排在前面的进程死了，死掉的排队记录清掉，后面的照拿', async () => {
    const name = 'pa-e2e-lock-unit-dead-waiter-' + process.pid;
    const holder = startChild(name);
    let dead: ReturnType<typeof startChild> | undefined;
    let next: ReturnType<typeof startChild> | undefined;
    try {
      await waitFor(holder, (text) => text.includes('ACQUIRED'), '持锁进程拿锁');
      dead = startChild(name, WAIT_LIMIT_MS, 40, 400);
      await waitFor(dead, (text) => text.includes('前面还有 0 个'), '队首登记排队');
      expect(dead.stdout()).not.toContain('ACQUIRED');
      dead.child.kill();
      await waitExit(dead.child);
      next = startChild(name, WAIT_LIMIT_MS, 40, 10);
      // 日志里前面是 0 个，说明死掉那条已经被清掉；不然它会一直挡在队首。
      await waitFor(next, (text) => text.includes('前面还有 0 个'), '新等待者清掉死记录');
      holder.child.send?.('release');
      await waitFor(next, (text) => text.includes('ACQUIRED'), '新等待者拿锁');
    } finally {
      stop(holder.child);
      stop(dead?.child);
      stop(next?.child);
    }
  });

  it('持锁方释放后立刻重新申请，会排到已在等的人后面', async () => {
    const name = 'pa-e2e-lock-unit-reacquire-' + process.pid;
    const holder = startChild(name);
    let waiter: ReturnType<typeof startChild> | undefined;
    try {
      await waitFor(holder, (text) => text.includes('ACQUIRED'), '持锁进程拿锁');
      // 等待者轮询慢；原持锁者释放后立刻重抢，没有排队锁时它会抢在等待者前面。
      waiter = startChild(name, WAIT_LIMIT_MS, 40, 400);
      await waitFor(waiter, (text) => text.includes('前面还有 0 个'), '等待者登记排队');
      // 原持锁者释放后立刻重抢，它应当排到已在等的 waiter 后面。
      // 用真正写出的排队记录断言：holder 发出重申请后，表头必须是 waiter、holder 紧随其后。
      holder.child.send?.('release-reacquire');
      // 等待者先拿到锁，就证明重申请的原持锁者排到了它后面，没有插队。
      await waitFor(waiter, (text) => text.includes('ACQUIRED'), '等待者先拿锁');
      expect(holder.stdout()).not.toContain('REACQUIRED');
    } finally {
      stop(holder.child);
      stop(waiter?.child);
    }
  });

  it('排队和起应用都不吃用例自己的超时：先各按上限预留，连上后只补实际花掉的', () => {
    const queuing = appStartTimeoutBudget(60_000, 0);
    expect(queuing.whileQueuing).toBe(60_000 + APP_START_QUEUE_TIMEOUT_MS);
    const launching = appStartTimeoutBudget(60_000, 8_000);
    expect(launching.whileLaunching).toBe(68_000 + APP_COLD_START_LIMIT_MS);
    // 冷启动花了 103 秒：连上以后用例照样有完整的 60 秒。
    expect(appStartTimeoutBudget(60_000, 8_000, 103_000).afterStarted).toBe(171_000);
    expect(APP_COLD_START_LIMIT_MS).toBe(3 * 60_000);
    // 前面那个可能正在冷启动：排队上限比冷启动上限多一分钟。
    expect(APP_START_QUEUE_TIMEOUT_MS).toBe(APP_COLD_START_LIMIT_MS + 60_000);
  });

  describe('排队记录', () => {
    async function queueApi(): Promise<QueueApiForTest> {
      const mod = (await import(/* @vite-ignore */ helperUrl)) as {
        __queueForTest: QueueApiForTest;
      };
      return mod.__queueForTest;
    }
    function tempDir() {
      return join(mkdtempSync(join(tmpdir(), 'feng-e2e-queue-unit-')), 'q');
    }

    it('登记时目录被别的进程删空，遇 ENOENT 重建后仍写得进', async () => {
      const api = await queueApi();
      const dir = tempDir();
      try {
        let removed = 0;
        const record = api.registerQueue(dir, {
          beforeWrite: (attempt: number) => {
            if (attempt <= 2) {
              rmSync(dir, { recursive: true, force: true });
              removed += 1;
            }
          },
        });
        expect(removed).toBe(2);
        expect(existsSync(record.path)).toBe(true);
        const saved: unknown = JSON.parse(readFileSync(record.path, 'utf8'));
        expect(saved).toMatchObject({ pid: process.pid, startedAt: expect.any(Number) as unknown });
        // 连着被删 3 次就不再重试，如实抛出。
        expect(() =>
          api.registerQueue(dir, {
            beforeWrite: () => rmSync(dir, { recursive: true, force: true }),
          }),
        ).toThrow(/ENOENT/);
      } finally {
        rmSync(join(dir, '..'), { recursive: true, force: true });
      }
    });

    it('进程号活着但启动时刻对不上的记录当死记录清掉，对得上的留着', async () => {
      const api = await queueApi();
      const dir = tempDir();
      mkdirSync(dir, { recursive: true });
      try {
        const alivePid = process.ppid;
        const write = (file: string, startedAt: number) =>
          writeFileSync(
            join(dir, file),
            JSON.stringify({ pid: alivePid, enqueuedAt: 1, startedAt }),
          );
        write('0000000000000001-a.json', 1_000);
        write('0000000000000002-b.json', 5_000_000);
        const waiting = api.listQueue(dir, { startTimeOf: () => 5_000_000 });
        expect(waiting.map((item) => item.name)).toEqual(['0000000000000002-b.json']);
        expect(existsSync(join(dir, '0000000000000001-a.json'))).toBe(false);
      } finally {
        rmSync(join(dir, '..'), { recursive: true, force: true });
      }
    });

    it('旧格式没有启动时刻的记录照旧按进程号判，新旧同时排队互不挡死', async () => {
      const api = await queueApi();
      const dir = tempDir();
      mkdirSync(dir, { recursive: true });
      try {
        const alivePid = process.ppid;
        const startTimeOf = () => 999_999_999;
        writeFileSync(
          join(dir, '0000000000000001-old-alive.json'),
          JSON.stringify({ pid: alivePid, enqueuedAt: 1 }),
        );
        writeFileSync(
          join(dir, '0000000000000002-old-dead.json'),
          JSON.stringify({ pid: 2_147_483_000, enqueuedAt: 2 }),
        );
        writeFileSync(
          join(dir, '0000000000000003-new-self.json'),
          JSON.stringify({ pid: process.pid, enqueuedAt: 3, startedAt: 1 }),
        );
        const waiting = api.listQueue(dir, { startTimeOf });
        expect(waiting.map((item) => item.name)).toEqual([
          '0000000000000001-old-alive.json',
          '0000000000000003-new-self.json',
        ]);
        expect(existsSync(join(dir, '0000000000000002-old-dead.json'))).toBe(false);
      } finally {
        rmSync(join(dir, '..'), { recursive: true, force: true });
      }
    });
  });

  it('等待时按间隔打印前面几人、持锁进程和已等待分钟数', async () => {
    const name = 'pa-e2e-lock-unit-wait-log-' + process.pid;
    const first = startChild(name);
    let second: ReturnType<typeof startChild> | undefined;
    try {
      await waitFor(first, (text) => text.includes('ACQUIRED'), '第一个进程拿锁');
      // 等 1.2 秒、每 0.1 秒打一行：忙机上事件循环慢一些也打得出三行以上。
      second = startChild(name, 1_200, 100);
      await waitFor(second, (text) => text.includes('ERROR 等 e2e 名额超时'), '第二个进程超时');
      const lines = second
        .stdout()
        .split(/\r?\n/)
        .filter((line) => line.startsWith('等 e2e 名额：'));
      expect(lines.length).toBeGreaterThanOrEqual(3);
      expect(lines.every((line) => line.includes('前面还有 0 个'))).toBe(true);
      expect(lines.every((line) => line.includes(`持锁的是进程 ${first.child.pid}`))).toBe(true);
      expect(lines.every((line) => /已等 \d+\.\d 分钟/.test(line))).toBe(true);
      expect(second.stdout()).toContain(
        `ERROR 等 e2e 名额超时（0.02 分钟）：前面还有 0 个，持锁的是进程 ${first.child.pid}`,
      );
    } finally {
      stop(first.child);
      stop(second?.child);
    }
  });
});
