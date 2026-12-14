import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { TASK_MCP_PROTOCOL } from '@feng/contracts';

type Rpc = Record<string, unknown>;
const waitUrl = new URL('../../plugins/dispatch/mcp/wait.mjs', import.meta.url).href;
interface WaitResult {
  kind: string;
  taskId: string;
  status: string;
  waitedMs: number;
  task: Rpc | null;
  activity: { at: number; text: string } | null;
}
interface PollOptions {
  taskId: string;
  timeoutMs: number;
  everyMs: number;
  quietMs?: number;
  sendCommand: (command: Rpc) => Promise<Rpc>;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  unreachableMs?: number;
  onTick?: (tick: { waitedMs: number; status: string; reached: boolean; error: string }) => void;
}
const { waitForTask, pollTask, describeWait } = (await import(waitUrl)) as unknown as {
  waitForTask: (options: PollOptions) => Promise<{ code: number; output: string }>;
  pollTask: (options: PollOptions) => Promise<WaitResult>;
  describeWait: (result: WaitResult) => string;
};

/** 假时钟：不真等，sleep 一次就往前走一格。 */
function fakeClock() {
  let at = 0;
  return {
    now: () => at,
    sleep: (ms: number) => {
      at += ms;
      return Promise.resolve();
    },
  };
}

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const script = join(repoRoot, 'plugins/dispatch/mcp/wait.mjs');

function stateReply(task: Rpc | null, events: Rpc[] = []) {
  return {
    plugins: [],
    states: {
      'task-board/state': {
        state: { center: { tasks: task === null ? [] : [task], events } },
      },
    },
  };
}

/** 假的本机管道：照外壳那份协议回 JSON 行，不碰用户真正开着的风。 */
async function startFakePipe(replyFor: (command: Rpc) => Rpc) {
  const path = String.raw`\\.\pipe\feng-wait-test-${process.pid}-${Math.random()
    .toString(16)
    .slice(2)}`;
  const server = createServer((socket) => {
    let buffer = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => {
      buffer += chunk;
      let index = buffer.indexOf('\n');
      while (index >= 0) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 1);
        index = buffer.indexOf('\n');
        if (line.trim() === '') continue;
        const request = JSON.parse(line) as Rpc;
        const result = replyFor(request['command'] as Rpc);
        socket.write(
          `${JSON.stringify({ protocol: TASK_MCP_PROTOCOL, id: request['id'], ok: true, result })}\n`,
        );
      }
    });
  });
  await new Promise<void>((ready) => server.listen(path, ready));
  return {
    path,
    close: () => new Promise<void>((done) => server.close(() => done())),
  };
}

/** runCli 起的子进程：afterEach 对还活着的兜底强杀，不留在后台。 */
const cliChildren: ChildProcess[] = [];

afterEach(() => {
  for (const child of cliChildren.splice(0)) {
    if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) continue;
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
      });
    } else {
      child.kill('SIGKILL');
    }
  }
});

function runCli(pipePath: string, taskId: string) {
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((done) => {
    const child = spawn(
      process.execPath,
      [script, taskId, '--every-sec', '0.1', '--timeout-min', '0.02'],
      { cwd: repoRoot, env: { ...process.env, FENG_MCP_PIPE: pipePath } },
    );
    cliChildren.push(child);
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: string) => (stdout += chunk));
    child.stderr.on('data', (chunk: string) => (stderr += chunk));
    child.on('close', (code) => done({ code, stdout, stderr }));
  });
}

describe('dispatch_task 交回等待脚本', () => {
  it('任务中心验收通过：打印交回正文，退出 0', async () => {
    const taskId = 'mcp-test-done';
    const pipe = await startFakePipe(() =>
      stateReply(
        {
          id: taskId,
          title: '改甲',
          status: 'accepted',
          review: { note: '成员做完，按会话结果验收（经 dispatch_task 派出）：改甲' },
        },
        [{ taskId, kind: 'accepted', text: '验收通过：改甲' }],
      ),
    );
    try {
      const result = await runCli(pipe.path, taskId);
      expect(result.code).toBe(0);
      expect(result.stdout).toContain('已交回');
      expect(result.stdout).toContain('成员做完');
      expect(result.stdout).toContain('记录：验收通过：改甲');
    } finally {
      await pipe.close();
    }
  });

  it('任务中心已交回待验收（submitted）：也算交回，退出 0', async () => {
    const taskId = 'mcp-test-submitted';
    const pipe = await startFakePipe(() =>
      stateReply({
        id: taskId,
        title: '改丙',
        status: 'submitted',
        review: { note: '成员已交回，等验收：改丙' },
      }),
    );
    try {
      const result = await runCli(pipe.path, taskId);
      expect(result.code).toBe(0);
      expect(result.stdout).toContain('已交回');
      expect(result.stdout).toContain('成员已交回');
      expect(result.stdout).toContain('状态：submitted');
    } finally {
      await pipe.close();
    }
  });

  it('任务中心取消：打印失败原因，退出 1', async () => {
    const taskId = 'mcp-test-failed';
    const pipe = await startFakePipe(() =>
      stateReply({
        id: taskId,
        title: '改乙',
        status: 'cancelled',
        failureReason: '会话中断，没交回结果',
      }),
    );
    try {
      const result = await runCli(pipe.path, taskId);
      expect(result.code).toBe(1);
      expect(result.stdout).toContain('失败');
      expect(result.stdout).toContain('会话中断，没交回结果');
    } finally {
      await pipe.close();
    }
  });

  it('一直还在做：到期打印「还没交回」，退出 2', async () => {
    const taskId = 'mcp-test-waiting';
    const pipe = await startFakePipe(() =>
      stateReply({ id: taskId, title: '还在做', status: 'claimed' }),
    );
    try {
      const result = await runCli(pipe.path, taskId);
      expect(result.code).toBe(2);
      expect(result.stdout).toContain('还没交回');
    } finally {
      await pipe.close();
    }
  });

  it('注入的 sendCommand 第一次连不上：接着重试，不报错退出', async () => {
    let calls = 0;
    const result = await waitForTask({
      taskId: 'mcp-test-retry',
      timeoutMs: 1000,
      everyMs: 1,
      sendCommand: () => {
        calls += 1;
        if (calls === 1) return Promise.reject(new Error('风没开'));
        return Promise.resolve(
          stateReply({
            id: 'mcp-test-retry',
            title: '重来',
            status: 'accepted',
            review: { note: '好了' },
          }),
        );
      },
    });
    expect(result.code).toBe(0);
    expect(calls).toBe(2);
    expect(result.output).toContain('好了');
  });

  it('连续拿不到风的回话超过 unreachableMs：带最后一次的错回来，每拍都回进度', async () => {
    const clock = fakeClock();
    const ticks: { reached: boolean; error: string }[] = [];
    const result = await pollTask({
      taskId: 'mcp-test-unreachable',
      timeoutMs: 20 * 60_000,
      everyMs: 15_000,
      unreachableMs: 3 * 60_000,
      sendCommand: () => Promise.reject(new Error('任务中心管道超时（等了 30 秒）')),
      onTick: (tick) => ticks.push({ reached: tick.reached, error: tick.error }),
      sleep: clock.sleep,
      now: clock.now,
    });
    expect(result.kind).toBe('unreachable');
    expect(result.waitedMs).toBe(3 * 60_000);
    expect(ticks.length).toBeGreaterThan(1);
    expect(ticks.every((tick) => !tick.reached && tick.error.includes('管道超时'))).toBe(true);
    const text = describeWait(result);
    expect(text).toContain('连续 3 分钟拿不到风的回话');
    expect(text).toContain('最后一次的错：任务中心管道超时');
  });

  it('中途拿到过回话就重新计时，不算连不上', async () => {
    const clock = fakeClock();
    let calls = 0;
    const result = await pollTask({
      taskId: 'mcp-test-flaky',
      timeoutMs: 6 * 60_000,
      everyMs: 60_000,
      unreachableMs: 3 * 60_000,
      sendCommand: () => {
        calls += 1;
        // 每三拍有一拍拿到回话：连续拿不到最多两分钟，到不了三分钟。
        return calls % 3 === 0
          ? Promise.resolve(stateReply({ id: 'mcp-test-flaky', title: '改戊', status: 'claimed' }))
          : Promise.reject(new Error('管道超时'));
      },
      sleep: clock.sleep,
      now: clock.now,
    });
    expect(result.kind).toBe('timeout');
  });

  it('排队件被挡超过 quietMs：先回 quiet，文案带挡着的原因', async () => {
    const clock = fakeClock();
    const result = await pollTask({
      taskId: 'mcp-test-blocked',
      timeoutMs: 60_000,
      everyMs: 1_000,
      quietMs: 10_000,
      sendCommand: () =>
        Promise.resolve(
          stateReply({
            id: 'mcp-test-blocked',
            title: '改丁',
            status: 'open',
            blocked: '等审批：改乙还没过',
          }),
        ),
      sleep: clock.sleep,
      now: clock.now,
    });
    expect(result.kind).toBe('quiet');
    expect(result.waitedMs).toBe(10_000);
    const text = describeWait(result);
    expect(text).toContain('可能卡住');
    expect(text).toContain('挡着：等审批：改乙还没过');
  });

  it('blocked 中途变了：重新计时，按新的原因报', async () => {
    let polls = 0;
    const clock = fakeClock();
    const result = await pollTask({
      taskId: 'mcp-test-blocked-change',
      timeoutMs: 60_000,
      everyMs: 1_000,
      quietMs: 5_000,
      sendCommand: () => {
        polls += 1;
        return Promise.resolve(
          stateReply({
            id: 'mcp-test-blocked-change',
            title: '改戊',
            status: 'open',
            blocked: polls <= 3 ? '等审批：甲' : '等审批：乙',
          }),
        );
      },
      sleep: clock.sleep,
      now: clock.now,
    });
    expect(result.kind).toBe('quiet');
    // 前三拍挡在甲，第四拍换成乙；从乙起算满 5 分钟才回来，不是一直按甲的 5 分钟。
    expect(polls).toBe(9);
    expect(result.waitedMs).toBe(8_000);
    expect(describeWait(result)).toContain('挡着：等审批：乙');
  });

  it('quietMs 为 0 不提前回：超时文案带挡着的原因', async () => {
    const clock = fakeClock();
    const result = await pollTask({
      taskId: 'mcp-test-timeout-blocked',
      timeoutMs: 2_000,
      everyMs: 1_000,
      quietMs: 0,
      sendCommand: () =>
        Promise.resolve(
          stateReply({
            id: 'mcp-test-timeout-blocked',
            title: '改己',
            status: 'open',
            blocked: '等审批：改乙',
          }),
        ),
      sleep: clock.sleep,
      now: clock.now,
    });
    expect(result.kind).toBe('timeout');
    const text = describeWait(result);
    expect(text).toContain('还没交回');
    expect(text).toContain('挡着：等审批：改乙');
  });

  it('命令行默认 quietMs 10 分钟：被挡到 10 分钟先回「可能卡住」和原因', async () => {
    const clock = fakeClock();
    let polls = 0;
    const result = await waitForTask({
      taskId: 'mcp-test-blocked-cli',
      timeoutMs: 3_600_000,
      everyMs: 60_000,
      sendCommand: () => {
        polls += 1;
        return Promise.resolve(
          stateReply({
            id: 'mcp-test-blocked-cli',
            title: '改庚',
            status: 'open',
            blocked: '等审批：改乙',
          }),
        );
      },
      sleep: clock.sleep,
      now: clock.now,
    });
    expect(result.code).toBe(2);
    expect(polls).toBe(11);
    expect(result.output).toContain('可能卡住');
    expect(result.output).toContain('挡着：等审批：改乙');
  });
});
