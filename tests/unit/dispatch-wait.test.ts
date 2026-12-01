import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { TASK_MCP_PROTOCOL } from '@feng/contracts';

type Rpc = Record<string, unknown>;
const waitUrl = new URL('../../plugins/dispatch/mcp/wait.mjs', import.meta.url).href;
const { waitForTask } = (await import(waitUrl)) as unknown as {
  waitForTask: (options: {
    taskId: string;
    timeoutMs: number;
    everyMs: number;
    sendCommand: (command: Rpc) => Promise<Rpc>;
  }) => Promise<{ code: number; output: string }>;
};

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

function runCli(pipePath: string, taskId: string) {
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((done) => {
    const child = spawn(
      process.execPath,
      [script, taskId, '--every-sec', '0.1', '--timeout-min', '0.02'],
      { cwd: repoRoot, env: { ...process.env, FENG_MCP_PIPE: pipePath } },
    );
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

  it('任务中心作废：打印失败原因，退出 1', async () => {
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
      expect(result.stdout.trim()).toBe('还没交回');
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
});
