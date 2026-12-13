// 超时护栏：调用方不传 timeout 也按默认 120 秒停；显式传了照旧、上限不变；
// 超时要连整组子进程一起停，并把「跑了多久 / 缩小范围 / 显式传 timeout」回给模型。
// 重活还多了两条：全机名额排队、长时间没输出连子进程一起停。
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type BashOperations,
  createBashToolDefinition,
  createLocalShellOperations,
  DEFAULT_TIMEOUT_SECONDS,
  SYSTEM_RESOURCE_FAILURE_TEXT,
  systemResourceFailure,
} from './bash.ts';
import { formatSize, SHELL_MAX_BYTES, SHELL_MAX_LINES } from './truncate.ts';
import { MAX_TIMEOUT_MS } from '../ptc/types.ts';
import {
  DEFAULT_HEAVY_SILENT_MINUTES,
  isHeavyCommand,
  tryAcquireHeavySlot,
  type HeavySlotLease,
} from './heavy-command.ts';

const cwd = process.cwd();

/** 记录下发给执行后端的 timeout，不真跑命令。 */
function recordingOps() {
  const calls: { command: string; cwd: string; timeout: number | undefined }[] = [];
  const exec: BashOperations['exec'] = (command, cwd, options) => {
    calls.push({ command, cwd, timeout: options.timeout });
    return Promise.resolve({ exitCode: 0 });
  };
  return { exec, calls };
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM 表示进程还在，只是没权限发信号，不能误判成已经退出。
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

/** 等子进程真的消失（taskkill 是异步拉起的），最多等 seconds 秒。 */
async function waitUntilDead(pid: number, seconds: number): Promise<boolean> {
  const deadline = Date.now() + seconds * 1000;
  while (Date.now() < deadline) {
    if (!isAlive(pid)) return true;
    await sleep(100);
  }
  return !isAlive(pid);
}

describe('默认超时', () => {
  it('未传 timeout 时按 120 秒下发', async () => {
    const ops = recordingOps();
    const tool = createBashToolDefinition(cwd, { operations: ops });
    await tool.execute('call-default', { command: 'echo ok' }, undefined, undefined);
    expect(DEFAULT_TIMEOUT_SECONDS).toBe(120);
    expect(ops.calls[0]?.timeout).toBe(120);
  });

  it('显式传了 timeout 就照用，不被默认值覆盖', async () => {
    const ops = recordingOps();
    const tool = createBashToolDefinition(cwd, { operations: ops });
    await tool.execute('call-explicit', { command: 'echo ok', timeout: 5 }, undefined, undefined);
    expect(ops.calls[0]?.timeout).toBe(5);
  });

  it('默认值可注入：未传 timeout 时注入值生效，命令真的被停', async () => {
    const tool = createBashToolDefinition(cwd, { defaultTimeoutSeconds: 1 });
    const result = await tool
      .execute('call-injected', { command: 'sleep 30' }, undefined, undefined)
      .then(() => undefined)
      .catch((error: unknown) => error as Error);
    expect(result).toBeInstanceOf(Error);
    expect(result?.message).toMatch(/limit 1s/);
  });

  it('显式要 20 分钟的命令按 1200 秒下发，超时后已经跑出来的输出还在', async () => {
    // 名额目录隔离到临时目录：这条只验 1200 秒透传和输出保留，不该被机器上别处占着的
    // 全局名额卡在 200ms 一轮的墙钟轮询里、按 5 秒用例超时；隔离后第一次申请就拿到。
    const slotDir = await isolatedSlotDir();
    try {
      const timeouts: (number | undefined)[] = [];
      const exec: BashOperations['exec'] = (_command, _cwd, options) => {
        timeouts.push(options.timeout);
        options.onData(Buffer.from('前半段输出\n'));
        return Promise.reject(new Error(`timeout:${options.timeout}`));
      };
      const tool = createBashToolDefinition(cwd, { operations: { exec } });
      const error = await tool
        .execute(
          'call-long',
          { command: 'npx pnpm verify:e2e', timeout: 1200 },
          undefined,
          undefined,
        )
        .then(() => undefined)
        .catch((e: unknown) => e as Error);
      // 不会被别的上限截到 580 秒：下发多少就等多少。
      expect(timeouts[0]).toBe(1200);
      expect(error?.message).toContain('前半段输出');
      expect(error?.message).toMatch(/\(limit 1200s\)/);
    } finally {
      vi.unstubAllEnvs();
      await rm(slotDir, { recursive: true, force: true });
    }
  });

  it('显式超时上限不变', async () => {
    const ops = createLocalShellOperations('node', () => ({
      shell: process.execPath,
      args: ['-e'],
    }));
    const result = await ops
      .exec('0', cwd, { onData: () => undefined, timeout: 3_000_000 })
      .then(() => undefined)
      .catch((error: unknown) => error as Error);
    expect(result?.message).toMatch(/maximum is 2147483.647 seconds/);
  });
});

/** 记下的孙进程号：afterEach 对还活着的兜底强杀，不留在后台。 */
const grandchildPids: number[] = [];

afterEach(() => {
  for (const pid of grandchildPids.splice(0)) {
    if (!isAlive(pid)) continue;
    try {
      if (process.platform === 'win32') {
        spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
          stdio: 'ignore',
          windowsHide: true,
        });
      } else {
        process.kill(pid, 'SIGKILL');
      }
    } catch {
      // 已经退出了。
    }
  }
});

async function runTimeoutCase(tool: ReturnType<typeof createBashToolDefinition>, callId: string) {
  // Git Bash 的 $! 是 MSYS PID，Node 在 Windows 上查的是原生 PID；并发跑时两边可能指向不同进程。
  // 让 Node 后台子进程自己报 process.pid，断言才和 killProcessTree 用的是同一套 PID。
  const nodeExe = process.execPath.replaceAll('\\', '/');
  const command = `"${nodeExe}" -e "console.log('grandchild=' + process.pid); setTimeout(() => {}, 30000)" & sleep 30`;
  const startedAt = Date.now();
  const result = await tool
    .execute(callId, { command, timeout: 1 }, undefined, undefined)
    .then(() => undefined)
    .catch((error: unknown) => error as Error);
  const elapsedSeconds = (Date.now() - startedAt) / 1000;

  expect(result).toBeInstanceOf(Error);
  const message = result?.message ?? '';
  expect(message).toMatch(/Command timed out after \d+(?:\.\d)? seconds \(limit 1s\)/);
  expect(message).toContain('Narrow the search scope');
  expect(message).toContain('split the command into smaller ones');
  expect(message).toContain('pass an explicit timeout');
  expect(elapsedSeconds).toBeLessThan(20);

  const grandchild = /grandchild=(\d+)/.exec(message);
  expect(grandchild).not.toBeNull();
  const grandchildPid = Number(grandchild?.[1]);
  expect(grandchildPid).toBeGreaterThan(0);
  grandchildPids.push(grandchildPid);
  return grandchildPid;
}

describe('超时提示与整组结束', () => {
  it('超时后连后台子进程一起停，并给出缩小范围、显式传 timeout 的建议', async () => {
    const tool = createBashToolDefinition(cwd);
    const grandchildPid = await runTimeoutCase(tool, 'call-timeout');
    expect(await waitUntilDead(grandchildPid, 10)).toBe(true);
  });

  it('两份超时命令同时跑，各自的后台子进程都能收干净', async () => {
    const tool = createBashToolDefinition(cwd);
    const pids = await Promise.all([
      runTimeoutCase(tool, 'call-timeout-a'),
      runTimeoutCase(tool, 'call-timeout-b'),
    ]);
    expect(new Set(pids).size).toBe(2);
    expect(await Promise.all(pids.map((pid) => waitUntilDead(pid, 10)))).toEqual([true, true]);
  });
});

describe('给模型的输出上限', () => {
  it('shell 上限是 400 行 / 16KB，超了留头尾，提示里的上限和真实上限一致', async () => {
    expect(SHELL_MAX_LINES).toBe(400);
    expect(SHELL_MAX_BYTES).toBe(16 * 1024);

    // 假执行后端产出 500 行，走工具本身，确保截断参数真的传进累加器。
    const ops: BashOperations = {
      exec: (_command, _cwd, options) => {
        for (let i = 1; i <= 500; i += 1) options.onData(Buffer.from(`line-${i}\n`));
        return Promise.resolve({ exitCode: 0 });
      },
    };
    const tool = createBashToolDefinition(cwd, { operations: ops });
    const result = await tool.execute(
      'call-shell-limit',
      { command: 'emit-500-lines' },
      undefined,
      undefined,
    );
    const truncation = result.details?.truncation;
    expect(truncation?.truncated).toBe(true);
    expect(truncation?.outputLines).toBeLessThanOrEqual(SHELL_MAX_LINES);
    expect(truncation?.maxLines).toBe(400);
    expect(truncation?.maxBytes).toBe(16384);
    expect(truncation?.outputBytes).toBeLessThanOrEqual(SHELL_MAX_BYTES);

    const omissionMarker = '[' + '... middle omitted ...' + ']';
    const text = result.content.map((part) => (part.type === 'text' ? part.text : '')).join('');
    expect(text).toContain('line-1\n');
    expect(text).toContain('line-500');
    expect(text).toContain(omissionMarker);
    expect(text).toContain(`${SHELL_MAX_LINES} lines / ${formatSize(SHELL_MAX_BYTES)}`);
  });
});

describe('给模型的工具说明', () => {
  it('写明默认 120 秒，并提醒搜索先限定目录', () => {
    const tool = createBashToolDefinition(cwd);
    const description = tool.description ?? '';
    expect(description).toContain('stopped after 120 seconds');
    expect(description).toContain('参考源码/');
    expect(description).toContain('交接/');
    expect(description).toContain('node_modules/');
    // 参数说明里不再写「no default timeout」
    const parametersText = JSON.stringify(tool.parameters);
    expect(parametersText).toContain('defaults to 120');
    expect(parametersText).not.toContain('no default timeout');
  });

  it('写明静默停和单条上限的分钟数，并说明长命令怎么跑', () => {
    const tool = createBashToolDefinition(cwd);
    const description = tool.description ?? '';
    const maxMinutes = MAX_TIMEOUT_MS / 60_000;
    expect(description).toContain(`${DEFAULT_HEAVY_SILENT_MINUTES} 分钟没有输出`);
    expect(description).toContain(`最长 ${maxMinutes} 分钟`);
    expect(description).toContain(`超过 ${maxMinutes} 分钟的拆成几条`);
    expect(description).toContain('前台');
    expect(description).toContain('输出直接打到屏幕');
    expect(description).toContain('不重定向');
    expect(description).toContain('不放后台');
    expect(description).toContain('不接管道');
  });
});

async function waitFor(predicate: () => boolean, ms: number): Promise<void> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await sleep(20);
  }
  throw new Error('等待条件超时');
}

/** 每个重活用例一个独立临时目录，免得和别的测试进程共用名额。 */
async function isolatedSlotDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'feng-heavy-test-'));
  vi.stubEnv('PA_HEAVY_SLOT_DIR', dir);
  return dir;
}

async function occupy(dir: string, slots: number): Promise<HeavySlotLease> {
  const lease = await tryAcquireHeavySlot({ slots, dir });
  if (!lease) throw new Error('测试准备失败：没能占住名额');
  return lease;
}

describe('重活识别', () => {
  it('认 vitest/playwright/tsc/eslint 和 pnpm、npm 的常用脚本，不认普通命令', () => {
    expect(isHeavyCommand('vitest run apps/风/src/tools/bash.test.ts')).toBe(true);
    expect(isHeavyCommand('pnpm exec playwright test visual.spec.ts')).toBe(true);
    expect(isHeavyCommand('pnpm --filter x run typecheck')).toBe(true);
    expect(isHeavyCommand('npm run build:ui')).toBe(true);
    expect(isHeavyCommand('./node_modules/.bin/eslint .')).toBe(true);
    expect(isHeavyCommand('bash -c "pnpm test"')).toBe(true);
    expect(isHeavyCommand("sh -c 'npx vitest run'")).toBe(true);
    expect(isHeavyCommand('powershell -Command "pnpm test"')).toBe(true);
    expect(isHeavyCommand('cmd /c "pnpm verify"')).toBe(true);
    expect(isHeavyCommand('git status --short')).toBe(false);
    expect(isHeavyCommand('echo pnpm test')).toBe(false);
  });
});

describe('重活并发名额', () => {
  it('两个重活占着时第三个排队，放出一个名额后放行', async () => {
    const dir = await isolatedSlotDir();
    vi.stubEnv('PA_HEAVY_SLOTS', '2');
    const first = await occupy(dir, 2);
    const second = await occupy(dir, 2);
    let started = false;
    const updates: string[] = [];
    const ops: BashOperations = {
      exec: (_command, _cwd, options) => {
        started = true;
        options.onData(Buffer.from('第三个跑完\n'));
        return Promise.resolve({ exitCode: 0 });
      },
    };
    const tool = createBashToolDefinition(cwd, { operations: ops });
    const pending = tool.execute(
      'queued',
      { command: 'vitest run' },
      undefined,
      (update) => {
        updates.push(
          update.content.map((part) => (part.type === 'text' ? part.text : '')).join(''),
        );
      },
      undefined,
    );
    try {
      await waitFor(
        () => updates.some((text) => text.includes('等重活名额：前面还有 2 个')),
        3_000,
      );
      expect(started).toBe(false);
      await first.release();
      const result = await pending;
      expect(started).toBe(true);
      const output = JSON.stringify(result.content);
      expect(output).toContain('等重活名额：前面还有 2 个');
      expect(output).toContain('第三个跑完');
    } finally {
      await second.release();
      await pending.catch(() => undefined);
      vi.unstubAllEnvs();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('普通命令不排队，也不受重活名额和静默时限影响', async () => {
    const dir = await isolatedSlotDir();
    vi.stubEnv('PA_HEAVY_SLOTS', '1');
    vi.stubEnv('PA_HEAVY_SILENT_MINUTES', '0.005');
    const lease = await occupy(dir, 1);
    let started = false;
    const ops: BashOperations = {
      exec: (_command, _cwd, options) => {
        started = true;
        setTimeout(() => options.onData(Buffer.from('普通命令也输出\n')), 300);
        return new Promise((resolve) => setTimeout(() => resolve({ exitCode: 0 }), 600));
      },
    };
    const tool = createBashToolDefinition(cwd, { operations: ops });
    const startedAt = Date.now();
    try {
      const result = await tool.execute('normal', { command: 'echo ok' }, undefined, undefined);
      expect(started).toBe(true);
      expect(JSON.stringify(result.content)).not.toContain('等重活名额');
      expect(JSON.stringify(result.content)).toContain('普通命令也输出');
      expect(Date.now() - startedAt).toBeLessThan(3_000);
    } finally {
      await lease.release();
      vi.unstubAllEnvs();
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('重活静默看门狗', () => {
  it('静默超过设定分钟数就连子进程停掉，并带上最后几行输出', async () => {
    const dir = await isolatedSlotDir();
    vi.stubEnv('PA_HEAVY_SLOTS', '2');
    // 测试里把 5 分钟调小到 0.01 分钟（600 毫秒）。
    vi.stubEnv('PA_HEAVY_SILENT_MINUTES', '0.01');
    const exec: BashOperations['exec'] = (_command, _cwd, options) => {
      options.onData(Buffer.from('倒数第二行\n最后一行\n'));
      return new Promise((_resolve, reject) => {
        options.signal?.addEventListener('abort', () => reject(new Error('aborted')), {
          once: true,
        });
      });
    };
    const tool = createBashToolDefinition(cwd, { operations: { exec } });
    const startedAt = Date.now();
    try {
      const error = await tool
        .execute('silent', { command: 'vitest run' }, undefined, undefined)
        .then(() => undefined)
        .catch((e: unknown) => e as Error);
      expect(error).toBeInstanceOf(Error);
      expect(error?.message).toMatch(/分钟没有输出，可能卡死，已停/);
      expect(error?.message).toContain('最后一行');
      expect(Date.now() - startedAt).toBeLessThan(5_000);
    } finally {
      vi.unstubAllEnvs();
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('nul 重定向改写', () => {
  // Windows 上 Git Bash 不认 nul 这个设备名，重定向到 nul 会真的建一个叫 nul 的文件。
  const rewrites: [string, string][] = [
    ['find . >nul', 'find . >/dev/null'],
    ['find . 2>nul', 'find . 2>/dev/null'],
    ['find . &>nul', 'find . &>/dev/null'],
    ['find . >>nul', 'find . >>/dev/null'],
    ['find . 2>>nul', 'find . 2>>/dev/null'],
    ['find . &>>nul', 'find . &>>/dev/null'],
    ['find . 2>NUL', 'find . 2>/dev/null'],
    ['find . >NuL', 'find . >/dev/null'],
    ['find . > nul', 'find . > /dev/null'],
    ['find . 2> nul', 'find . 2> /dev/null'],
    ['find . &> nul', 'find . &> /dev/null'],
    ['echo "keep nul 2>nul >nul" 2>nul', 'echo "keep nul 2>nul >nul" 2>/dev/null'],
    ["echo 'keep nul >nul null.txt' >nul", "echo 'keep nul >nul null.txt' >/dev/null"],
    ['echo null.txt >nul', 'echo null.txt >/dev/null'],
    ['echo hi >null.txt', 'echo hi >null.txt'],
    ['echo nul && find . 2>nul', 'echo nul && find . 2>/dev/null'],
  ];

  it.each(rewrites)('执行前把 %s 改写成 %s', async (input, expected) => {
    const ops = recordingOps();
    const tool = createBashToolDefinition(cwd, { operations: ops });
    await tool.execute('nul-rewrite', { command: input }, undefined, undefined);
    expect(ops.calls[0]?.command).toBe(expected);
  });
});

describe('上级接入：预警不擅杀、叫停带指导', () => {
  it('alert_only 静默到点只上报预警，不中止命令，命令自然结束后正常返回', async () => {
    const dir = await isolatedSlotDir();
    vi.stubEnv('PA_HEAVY_SILENT_MINUTES', '0.01');
    const alerts: {
      kind: string;
      command: string;
      elapsedMs: number;
      tailOutput: string;
      pid: number | undefined;
    }[] = [];
    let finish: (() => void) | undefined;
    const exec: BashOperations['exec'] = (_command, _cwd, options) => {
      options.onPid?.(4242);
      options.onData(Buffer.from('倒数第二行\n尾行输出\n'));
      return new Promise((resolve) => {
        finish = () => resolve({ exitCode: 0 });
      });
    };
    const tool = createBashToolDefinition(cwd, {
      operations: { exec },
      watchMode: 'alert_only',
      onCommandAlert: (alert) => {
        alerts.push(alert);
        finish?.();
      },
    });
    try {
      const result = await tool.execute(
        'alert-silent',
        { command: 'vitest run' },
        undefined,
        undefined,
      );
      // 预警内容看得见：类型、命令、尾输出、进程号都上报了。
      expect(alerts.length).toBeGreaterThan(0);
      expect(alerts[0]?.kind).toBe('silent');
      expect(alerts[0]?.command).toBe('vitest run');
      expect(alerts[0]?.tailOutput).toContain('尾行输出');
      expect(alerts[0]?.pid).toBe(4242);
      expect(alerts[0]?.elapsedMs).toBeGreaterThan(0);
      // 没被擅自中止：命令自然结束后正常返回，不是报错。
      expect(result.isError).toBeFalsy();
    } finally {
      vi.unstubAllEnvs();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('alert_only 到 timeout 只上报 timeout 预警，不 kill，命令跑完后正常返回', async () => {
    const alerts: { kind: string; elapsedMs: number }[] = [];
    let finish: (() => void) | undefined;
    let receivedTimeout: number | undefined = -1;
    const exec: BashOperations['exec'] = (_command, _cwd, options) => {
      receivedTimeout = options.timeout;
      options.onPid?.(777);
      options.onData(Buffer.from('进度输出\n'));
      return new Promise((resolve) => {
        finish = () => resolve({ exitCode: 0 });
      });
    };
    const tool = createBashToolDefinition(cwd, {
      operations: { exec },
      watchMode: 'alert_only',
      defaultTimeoutSeconds: 0.05,
      onCommandAlert: (alert) => {
        alerts.push(alert);
        finish?.();
      },
    });
    const result = await tool.execute(
      'alert-timeout',
      { command: 'echo long' },
      undefined,
      undefined,
    );
    // alert_only 不把超时下发给会 killProcessTree 的底层后端。
    expect(receivedTimeout).toBeUndefined();
    expect(alerts.length).toBeGreaterThan(0);
    expect(alerts[0]?.kind).toBe('timeout');
    expect(alerts[0]?.elapsedMs).toBeGreaterThan(0);
    expect(result.isError).toBeFalsy();
  });

  it('外部带指导意见叫停当前命令：中止进程并拼上「禁止原样重跑」与指导意见', async () => {
    const commandControl: { stopCurrent?: (options?: { guidance?: string }) => void } = {};
    let abortSeen = false;
    let execStarted = false;
    const exec: BashOperations['exec'] = (_command, _cwd, options) =>
      new Promise((_resolve, reject) => {
        execStarted = true;
        if (options.signal?.aborted) {
          abortSeen = true;
          reject(new Error('aborted'));
          return;
        }
        options.signal?.addEventListener(
          'abort',
          () => {
            abortSeen = true;
            reject(new Error('aborted'));
          },
          { once: true },
        );
      });
    const tool = createBashToolDefinition(cwd, {
      operations: { exec },
      watchMode: 'alert_only',
      commandControl,
    });
    const pending = tool
      .execute('stopped', { command: 'echo stopped' }, undefined, undefined)
      .then(() => undefined)
      .catch((error: unknown) => error as Error);
    await waitFor(() => execStarted && commandControl.stopCurrent !== undefined, 2_000);
    commandControl.stopCurrent?.({ guidance: '先把搜索范围缩到 apps/风 再重跑' });
    const error = await pending;
    expect(abortSeen).toBe(true);
    expect(error).toBeInstanceOf(Error);
    expect(error?.message).toContain('此命令已由上级叫停，禁止原样重跑同一命令');
    expect(error?.message).toContain('上级指导意见：先把搜索范围缩到 apps/风 再重跑');
    expect(commandControl.stopCurrent).toBeUndefined();
  });

  it('abort 模式超时报错也提醒禁止原样重跑同一命令', async () => {
    const exec: BashOperations['exec'] = (_command, _cwd, options) => {
      options.onData(Buffer.from('已有输出\n'));
      return Promise.reject(new Error(`timeout:${options.timeout}`));
    };
    const tool = createBashToolDefinition(cwd, { operations: { exec } });
    const error = await tool
      .execute('abort-timeout', { command: 'echo x', timeout: 1 }, undefined, undefined)
      .then(() => undefined)
      .catch((e: unknown) => e as Error);
    expect(error?.message).toContain('禁止原样重跑同一命令');
  });
});

describe('本机系统资源故障', () => {
  it('起不了新进程的退出码、ENOMEM 认作系统故障，普通退出码 1 不算', () => {
    expect(systemResourceFailure({ exitCode: -1073741502 })).toContain('起不了新进程');
    expect(systemResourceFailure({ exitCode: 3221225794 })).toContain('起不了新进程');
    expect(systemResourceFailure({ exitCode: -1073741523 })).toContain('内存不足');
    expect(
      systemResourceFailure({
        error: Object.assign(new Error('spawn ENOMEM'), { code: 'ENOMEM' }),
      }),
    ).toContain('ENOMEM');
    expect(systemResourceFailure({ exitCode: 1, output: 'FAIL  1 个测试没过' })).toBeUndefined();
    expect(systemResourceFailure({ exitCode: 0, output: 'Reached heap limit' })).toBeUndefined();
    expect(systemResourceFailure({ exitCode: 134, output: 'Reached heap limit' })).toContain(
      '内存用完',
    );
  });

  it('退出码 -1073741502：报错开头写明不是代码问题，并报一条 system 预警', async () => {
    const alerts: { kind: string; tailOutput: string }[] = [];
    const exec: BashOperations['exec'] = (_command, _cwd, options) => {
      options.onData(Buffer.from('一些输出\n'));
      return Promise.resolve({ exitCode: -1073741502 });
    };
    const tool = createBashToolDefinition(cwd, {
      operations: { exec },
      onCommandAlert: (alert) => alerts.push(alert),
    });
    const result = await tool.execute(
      'sys-exit',
      { command: 'npx vitest run' },
      undefined,
      undefined,
    );
    const part = result.content[0];
    const text = part?.type === 'text' ? part.text : '';
    expect(result.isError).toBe(true);
    expect(text.startsWith(SYSTEM_RESOURCE_FAILURE_TEXT)).toBe(true);
    expect(text).toContain('Command exited with code -1073741502');
    expect(alerts.map((alert) => alert.kind)).toEqual(['system']);
    expect(alerts[0]?.tailOutput).toContain('不是代码或测试的错');
  });

  it('起进程报 ENOMEM：抛出的错误开头写明不是代码问题，并报 system 预警', async () => {
    const alerts: string[] = [];
    const exec: BashOperations['exec'] = () =>
      Promise.reject(Object.assign(new Error('spawn ENOMEM'), { code: 'ENOMEM' }));
    const tool = createBashToolDefinition(cwd, {
      operations: { exec },
      onCommandAlert: (alert) => alerts.push(alert.kind),
    });
    await expect(
      tool.execute('sys-spawn', { command: 'echo hi' }, undefined, undefined),
    ).rejects.toThrow(SYSTEM_RESOURCE_FAILURE_TEXT);
    expect(alerts).toEqual(['system']);
  });

  it('普通退出码 1 照旧，不报 system 预警', async () => {
    const alerts: string[] = [];
    const exec: BashOperations['exec'] = () => Promise.resolve({ exitCode: 1 });
    const tool = createBashToolDefinition(cwd, {
      operations: { exec },
      onCommandAlert: (alert) => alerts.push(alert.kind),
    });
    const result = await tool.execute('plain-exit', { command: 'false' }, undefined, undefined);
    const part = result.content[0];
    const text = part?.type === 'text' ? part.text : '';
    expect(result.isError).toBe(true);
    expect(text).not.toContain(SYSTEM_RESOURCE_FAILURE_TEXT);
    expect(alerts).toEqual([]);
  });
});
