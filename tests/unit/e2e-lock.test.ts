import { spawn, type ChildProcess } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import {
  APP_COLD_START_LIMIT_MS,
  APP_START_QUEUE_TIMEOUT_MS,
  appStartTimeoutBudget,
} from '../e2e/helpers/appWindow';

const helperUrl = new URL('../e2e/helpers/e2eLock.mjs', import.meta.url).href;
const childScript = String.raw`
const helper = await import(process.argv[1]);
const name = process.argv[2];
try {
  const lock = await helper.acquireMachineE2ELock({
    name,
    pollMs: 10,
    logMs: Number(process.argv[4]),
    timeoutMs: Number(process.argv[3]),
  });
  process.stdout.write('ACQUIRED ' + process.pid + '\n');
  process.on('message', async (message) => {
    if (message === 'release') {
      await lock.release();
      process.exit(0);
    }
  });
  process.on('disconnect', async () => {
    try {
      await lock.release();
    } finally {
      process.exit(0);
    }
  });
  setTimeout(async () => {
    try {
      await lock.release();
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
): {
  child: ChildProcess;
  stdout: () => string;
  stderr: () => string;
} {
  const child = spawn(
    process.execPath,
    ['--input-type=module', '-e', childScript, helperUrl, name, String(timeoutMs), String(logMs)],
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

function stop(child: ChildProcess | undefined) {
  if (child === undefined) return;
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill();
}

// 第二个进程都等第一个拿到锁以后再起：同时起时谁先抢到看系统调度，原来偶发第二个先拿到、用例跟着判错。
describe('e2e 全机锁', { timeout: 3 * WAIT_LIMIT_MS }, () => {
  it('两个进程抢锁时只有一个先跑，释放后另一个接着跑', async () => {
    const name = 'pa-e2e-lock-unit-contention-' + process.pid;
    const first = startChild(name);
    let second: ReturnType<typeof startChild> | undefined;
    try {
      await waitFor(first, (text) => text.includes('ACQUIRED'), '第一个进程拿锁');
      second = startChild(name);
      // 第二个进程打出排队的那行，说明它已经在抢了：这时候它没拿到。
      await waitFor(second, (text) => text.includes('等 e2e 名额：'), '第二个进程开始排队');
      expect(second.stdout()).not.toContain('ACQUIRED');
      first.child.send?.('release');
      await waitFor(second, (text) => text.includes('ACQUIRED'), '第二个进程拿锁');
    } finally {
      stop(first.child);
      stop(second?.child);
    }
  });

  it('持锁进程被强制结束后，下一个进程马上接管', async () => {
    const name = 'pa-e2e-lock-unit-crash-' + process.pid;
    const first = startChild(name);
    let second: ReturnType<typeof startChild> | undefined;
    try {
      await waitFor(first, (text) => text.includes('ACQUIRED'), '第一个进程拿锁');
      second = startChild(name);
      await waitFor(second, (text) => text.includes('等 e2e 名额：'), '第二个进程开始排队');
      expect(second.stdout()).not.toContain('ACQUIRED');
      const killedAt = Date.now();
      first.child.kill();
      await waitFor(second, (text) => text.includes('ACQUIRED'), '第二个进程接管');
      // 「马上」是不等锁过期：看到持锁进程没了就接管。10 秒给忙机留余量，远小于锁过期要等的时间。
      expect(Date.now() - killedAt).toBeLessThan(10_000);
    } finally {
      stop(first.child);
      stop(second?.child);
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

  it('等待时按间隔打印持锁进程和已等待分钟数', async () => {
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
      expect(lines.every((line) => line.includes(`前面是进程 ${first.child.pid}`))).toBe(true);
      expect(lines.every((line) => /已等 \d+\.\d 分钟/.test(line))).toBe(true);
      expect(second.stdout()).toContain(
        `ERROR 等 e2e 名额超时（0.02 分钟）：前面是进程 ${first.child.pid}`,
      );
    } finally {
      stop(first.child);
      stop(second?.child);
    }
  });
});
