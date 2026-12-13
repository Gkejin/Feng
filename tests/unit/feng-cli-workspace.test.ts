// 覆盖：apps/风/src/cli.ts 命令行自领改码件经管道备工作副本（scheduler/prepareWorkspace）
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createAssistantMessageEventStream, type AssistantMessage } from '@earendil-works/pi-ai';
import { explainTaskMcpCommand } from '../../packages/contracts/src/mcp-bridge';
import { runCli, type Settings } from '../../apps/风/src/cli.ts';

const WORKTREE = 'D:/风数据/工作副本/center-t2076';

const settings: Settings = {
  模型: {
    服务: 'magpie',
    接口: 'anthropic-messages',
    地址: 'http://127.0.0.1:3425',
    模型名: 'group/group',
    密钥: 'test-key-not-real',
    上下文窗口: 200000,
    单次最多输出: 32000,
  },
  工具: {},
};

function message(text: string): AssistantMessage {
  return {
    role: 'assistant',
    content: [{ type: 'text', text }],
    api: 'anthropic-messages',
    provider: 'magpie',
    model: 'group/group',
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: 'stop',
    timestamp: Date.now(),
  };
}

function streamOf(text: string) {
  const stream = createAssistantMessageEventStream();
  queueMicrotask(() => {
    stream.push({ type: 'start', partial: message('') });
    stream.push({ type: 'done', reason: 'stop', message: message(text) });
  });
  return stream;
}

interface Sent {
  action: string;
  role: string;
}

describe('命令行自领改码件：备副本开关', () => {
  const made: string[] = [];
  const savedWorktree = process.env['FENG_CLI_WORKTREE'];
  afterEach(() => {
    if (savedWorktree === undefined) delete process.env['FENG_CLI_WORKTREE'];
    else process.env['FENG_CLI_WORKTREE'] = savedWorktree;
    for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it('prepareWorkspace 放行后 cwd 切到副本、交回照发；桥按真管道的白名单校验每条命令', async () => {
    process.env['FENG_CLI_WORKTREE'] = '1';
    const sent: Sent[] = [];
    const logs: Record<string, unknown>[] = [];
    // 假任务中心照真管道服务端那样先过 explainTaskMcpCommand：不放行就当风应用拒了这条动作。
    const bridge = {
      sendCommand(command: Record<string, unknown>): Promise<unknown> {
        const check = explainTaskMcpCommand({ ...command, type: 'plugin:event' });
        if (!check.ok) {
          return Promise.reject(new Error('不是允许的任务中心命令：' + check.hint));
        }
        const payload = command['payload'] as Record<string, unknown>;
        const action = String(payload['action']);
        const actor = payload['actor'] as Record<string, unknown>;
        sent.push({ action, role: String(actor['role']) });
        const requestId = String(payload['requestId']);
        const result: Record<string, unknown> = { ok: true, error: '', requestId };
        if (action === 'startBySelf') {
          result['task'] = {
            id: 'center-t2076',
            readOnly: false,
            repoPath: 'D:/repo',
            writeScope: ['src/a.ts'],
          };
        }
        if (action === 'prepareWorkspace') result['path'] = WORKTREE;
        return Promise.resolve({
          states: {
            'task-board/state': { state: { center: { lastResult: result } } },
          },
        });
      },
    };

    const sessions = mkdtempSync(join(tmpdir(), 'feng-cli-workspace-'));
    made.push(sessions);
    const code = await runCli(
      { task: '改一行', taskId: 'center-t2076', who: '风' },
      {
        settings,
        streamFn: () => streamOf('状态：做完'),
        sessionsDir: sessions,
        log: (line: string) => logs.push(JSON.parse(line) as Record<string, unknown>),
        taskBridge: bridge,
        gitRun: () => Promise.resolve(undefined),
      },
    );

    expect(code, JSON.stringify(logs)).toBe(0);
    const actions = sent.map((item) => item.action);
    expect(actions).toContain('startBySelf');
    expect(actions).toContain('prepareWorkspace');
    expect(actions).toContain('submit');
    // 备副本用调度角色发，交回仍是派活角色；角色没串。
    expect(sent.find((item) => item.action === 'prepareWorkspace')?.role).toBe('scheduler');
    expect(sent.find((item) => item.action === 'submit')?.role).toBe('dispatcher');
    // 拿到副本后没有落回「没拿到工作副本，照旧在原目录做」这句兜底。
    expect(
      logs.some((line) => {
        const reason = line['error'];
        return typeof reason === 'string' && reason.includes('没拿到工作副本，照旧在原目录做');
      }),
    ).toBe(false);
    expect(
      logs.some((line) => line['action'] === 'prepareWorkspace' && line['cwd'] === WORKTREE),
    ).toBe(true);
  });

  it('没开开关时不发 prepareWorkspace，交回按仓库目录算改动', async () => {
    delete process.env['FENG_CLI_WORKTREE'];
    const sent: Sent[] = [];
    const logs: Record<string, unknown>[] = [];
    let submitInput: Record<string, unknown> | undefined;
    const bridge = {
      sendCommand(command: Record<string, unknown>): Promise<unknown> {
        const check = explainTaskMcpCommand({ ...command, type: 'plugin:event' });
        if (!check.ok) return Promise.reject(new Error('不是允许的任务中心命令：' + check.hint));
        const payload = command['payload'] as Record<string, unknown>;
        const action = String(payload['action']);
        const actor = payload['actor'] as Record<string, unknown>;
        sent.push({ action, role: String(actor['role']) });
        const requestId = String(payload['requestId']);
        const result: Record<string, unknown> = { ok: true, error: '', requestId };
        if (action === 'startBySelf') {
          result['task'] = {
            id: 'center-t2076',
            readOnly: false,
            repoPath: 'D:/repo',
            writeScope: ['src/a.ts'],
          };
        }
        if (action === 'prepareWorkspace') result['path'] = WORKTREE;
        if (action === 'submit') submitInput = payload['input'] as Record<string, unknown>;
        return Promise.resolve({
          states: {
            'task-board/state': { state: { center: { lastResult: result } } },
          },
        });
      },
    };

    const sessions = mkdtempSync(join(tmpdir(), 'feng-cli-workspace-off-'));
    made.push(sessions);
    const code = await runCli(
      { task: '改一行', taskId: 'center-t2076', who: '风' },
      {
        settings,
        streamFn: () => streamOf('状态：做完，提交号：abc1234'),
        sessionsDir: sessions,
        log: (line: string) => logs.push(JSON.parse(line) as Record<string, unknown>),
        taskBridge: bridge,
        env: {},
        gitRun: () => Promise.resolve('abc1234\n'),
      },
    );

    expect(code, JSON.stringify(logs)).toBe(0);
    expect(sent.map((item) => item.action)).not.toContain('prepareWorkspace');
    expect(Object.keys(submitInput ?? {})).toEqual(
      expect.arrayContaining(['summary', 'changedFiles', 'commitNote']),
    );
    expect(submitInput?.['commitNote']).toBe('提交号：abc1234');
    expect(logs.some((line) => line['action'] === 'prepareWorkspace')).toBe(false);
  });
});
