// 覆盖：apps/风/src/cli.ts、plugins/dispatch/center-wiring.mjs、plugins/dispatch/server/run-commands.mjs 命令行自领改码件经真派活接线建工作副本
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createAssistantMessageEventStream, type AssistantMessage } from '@earendil-works/pi-ai';
import { explainTaskMcpCommand } from '../../packages/contracts/src/mcp-bridge';
import { createCenterService } from '../../plugins/task-board/center-service.mjs';
import { wireCenterDispatcher } from '../../plugins/dispatch/center-wiring.mjs';
import { runCli, type Settings, type TaskBridge } from '../../apps/风/src/cli.ts';

type Rec = Record<string, unknown>;
function rec(value: unknown): Rec {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Rec) : {};
}
function str(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

interface Center {
  publish: (actor: Rec, input: Rec) => { task?: { id?: string } };
  act: (action: string, actor: Rec, input: Rec, requestId: string) => { ok?: boolean };
  view(): {
    tasks: {
      id?: string;
      workspace?: { path?: string };
      claim?: { worktreePath?: string };
    }[];
  };
}
interface Dispatcher {
  prepareWorkspace(
    taskId: string,
    memberId?: string,
  ): Promise<{ path?: string; cwd?: string; error?: string }>;
}
interface RunCommands {
  handleCommand(payload: Rec): Promise<unknown>;
}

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

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

interface Row {
  taskId: string;
  repoPath: string;
  worktreePath: string;
  baseRef: string;
}

/** 真 git 仓库 + 真 center-service 动作表 + 真 center-wiring + 真 run-commands 命令分发。 */
async function harness() {
  const temp = mkdtempSync(join(tmpdir(), 'feng-cli-workspace-real-'));
  tempDirs.push(temp);
  const repoPath = join(temp, 'repo');
  const worktreePath = join(temp, '工作副本', 'center-t1');
  mkdirSync(join(repoPath, 'src'), { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: repoPath });
  execFileSync('git', ['symbolic-ref', 'HEAD', 'refs/heads/main'], { cwd: repoPath });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoPath });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoPath });
  writeFileSync(join(repoPath, 'src', 'app.ts'), 'export const ok = true;\n');
  execFileSync('git', ['add', '.'], { cwd: repoPath });
  execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: repoPath });

  const center = createCenterService({ now: () => Date.now() }) as unknown as Center;
  const rows: Row[] = [];
  const states: Rec[] = [];
  const exec = {
    run: (cmd: string, args: readonly string[], opts: Rec = {}) => {
      try {
        const stdout = execFileSync(cmd, [...args], {
          cwd: typeof opts['cwd'] === 'string' ? opts['cwd'] : undefined,
          encoding: 'utf8',
        });
        return Promise.resolve({ code: 0, stdout: String(stdout), stderr: '', timedOut: false });
      } catch (error) {
        const failure = error as { stdout?: string; stderr?: string };
        return Promise.resolve({
          code: 1,
          stdout: failure.stdout ?? '',
          stderr: failure.stderr ?? String(error),
          timedOut: false,
        });
      }
    },
  };
  const dispatcher = wireCenterDispatcher({
    ctx: {
      'worktrees:store': {
        getByTask: (key: string) => rows.find((row) => row.taskId === key) ?? null,
        list: () => rows,
      },
      fs: () => ({ exists: (path: string) => Promise.resolve(existsSync(path)) }),
      on: () => () => undefined,
      reflect: { get: (name: string) => (name === 'task-board:center' ? center : undefined) },
    },
    resources: { exec, timer: { setTimeout: (fn: () => void) => setTimeout(fn, 1) } },
    plan: () => null,
    freeSlots: () => 0,
    limitOf: () => 0,
    labelOf: (id: string) => id,
    duty: () => ({}),
    resting: () => false,
    paused: () => false,
    emitAcp: () => undefined,
    emitWorktree: (op: string, payload: Rec) => {
      if (op !== 'create') return;
      const taskId = str(payload['taskId']);
      if (rows.some((row) => row.taskId === taskId)) return;
      execFileSync('git', ['worktree', 'add', '-b', 'pa/center-t1', worktreePath, 'HEAD'], {
        cwd: repoPath,
        stdio: 'pipe',
      });
      rows.push({ taskId, repoPath, worktreePath, baseRef: 'HEAD' });
    },
    promptCheckpoint: () => undefined,
    startAndPrompt: () => undefined,
    dispatchRulesService: () => null,
    runningCountsByMember: () => ({}),
    log: () => undefined,
  }) as unknown as Dispatcher;

  // run-commands 没有 d.mts：用变量路径按导出形状载入真实现，绕开源文件的隐式 any 声明。
  const runCommandsUrl = '../../plugins/dispatch/server/run-commands.mjs';
  const commandsModule: unknown = await import(runCommandsUrl);
  const { createRunCommands } = commandsModule as {
    createRunCommands: (shared: Rec) => RunCommands;
  };
  const runCommands = createRunCommands({
    ctx: { emit: () => undefined },
    centerOf: () => center,
    centerDispatcher: dispatcher,
    stateEmit: { emitState: (extra: Rec) => states.push(extra) },
  });

  const sent: Rec[] = [];
  const submits: Rec[] = [];
  const bridge: TaskBridge = {
    async sendCommand(command: unknown) {
      const record = rec(command);
      sent.push(record);
      const check = explainTaskMcpCommand({ ...record, type: 'plugin:event' });
      if (!check.ok) throw new Error(check.hint);
      const payload = rec(record['payload']);
      const requestId = str(payload['requestId']);
      const receipt = (result: Rec) => ({ ok: true, error: '', requestId, ...result });
      if (str(record['pluginId']) === 'task-board' && str(payload['op']) === 'center') {
        const result = center.act(
          str(payload['action']),
          rec(payload['actor']),
          rec(payload['input']),
          requestId,
        );
        if (str(payload['action']) === 'submit') submits.push(rec(payload['input']));
        const one = receipt(result);
        return {
          states: {
            'task-board/state': {
              state: { center: { lastResult: one, results: { [requestId]: one } } },
            },
          },
        };
      }
      if (str(record['pluginId']) === 'dispatch' && str(payload['op']) === 'prepareWorkspace') {
        await runCommands.handleCommand(payload);
        const extra =
          states
            .filter((item) => str(rec(item['workspacePrepared'])['requestId']) === requestId)
            .at(-1) ?? {};
        return { states: { 'dispatch/state': { state: { ...extra } } } };
      }
      throw new Error('测试桥没接这条命令：' + JSON.stringify(record));
    },
  };
  return { temp, repoPath, worktreePath, center, bridge, sent, submits, worktreeRows: rows };
}

describe('命令行自领改码件：真组件一路拿到工作副本', () => {
  const savedWorktree = process.env['FENG_CLI_WORKTREE'];
  afterEach(() => {
    if (savedWorktree === undefined) delete process.env['FENG_CLI_WORKTREE'];
    else process.env['FENG_CLI_WORKTREE'] = savedWorktree;
  });

  it('走真 center-service 动作表、真派活接线和真 git 副本，交回带副本里的改动', async () => {
    process.env['FENG_CLI_WORKTREE'] = '1';
    const env = await harness();
    const published = env.center.publish(
      { role: 'scheduler', memberId: 'main' },
      {
        title: '改一行',
        goal: '副本里能改',
        repoPath: env.repoPath,
        writeScope: ['src'],
        steps: ['在副本里写 src/note.ts'],
        verify: '看文件在不在',
      },
    );
    const taskId = str(published.task?.id);
    expect(taskId).not.toBe('');
    // 命令行领的件是 bySelf：真 center-service 的动作表记下领取人和身份。
    const start = env.center.act(
      'startBySelf',
      { role: 'scheduler', memberId: 'feng' },
      { taskId, who: 'feng', sessionId: 's-cli-1' },
      'req-start',
    );
    expect(start.ok).toBe(true);
    const logs: Rec[] = [];
    const sessions = mkdtempSync(join(env.temp, 'sessions-'));
    tempDirs.push(sessions);
    let committed = '';
    const code = await runCli(
      { task: '改一行', taskId, who: 'feng' },
      {
        settings,
        sessionsDir: sessions,
        taskBridge: env.bridge,
        log: (line: string) => logs.push(rec(JSON.parse(line) as unknown)),
        streamFn: () => {
          writeFileSync(join(env.worktreePath, 'src', 'note.ts'), 'export const note = 1;\n');
          execFileSync('git', ['add', '.'], { cwd: env.worktreePath });
          execFileSync('git', ['commit', '-q', '-m', 'note'], { cwd: env.worktreePath });
          committed = execFileSync('git', ['rev-parse', 'HEAD'], {
            cwd: env.worktreePath,
            encoding: 'utf8',
          }).trim();
          return streamOf('状态：做完，提交号：' + committed.slice(0, 7));
        },
      },
    );

    expect(code, JSON.stringify(logs)).toBe(0);
    const prepare = env.sent.find(
      (item) =>
        str(item['pluginId']) === 'dispatch' &&
        str(rec(item['payload'])['op']) === 'prepareWorkspace',
    );
    expect(prepare).toBeDefined();
    expect(rec(prepare?.['payload'])['actor']).toEqual({ role: 'scheduler', memberId: 'feng' });
    expect(rec(prepare?.['payload'])['input']).toEqual({ taskId });
    expect(
      logs.some(
        (line) =>
          str(line['action']) === 'prepareWorkspace' &&
          line['ok'] === true &&
          str(line['cwd']) === env.worktreePath,
      ),
    ).toBe(true);
    expect(logs.some((line) => str(line['error']).includes('没拿到工作副本，照旧在原目录做'))).toBe(
      false,
    );
    // 副本是真 git worktree、真建在数据目录「工作副本」下，提交和文件都在副本里。
    expect(existsSync(join(env.worktreePath, 'src', 'note.ts'))).toBe(true);
    expect(
      execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
        cwd: env.worktreePath,
        encoding: 'utf8',
      }).trim(),
    ).toBe('pa/center-t1');
    const task = env.center.view().tasks.find((item) => str(item.id) === taskId);
    expect(task?.workspace?.path).toBe(env.worktreePath);
    expect(task?.claim?.worktreePath).toBe(env.worktreePath);
    // 交回带的是副本里这次的改动和提交，不是主仓的 HEAD。
    expect(env.submits.length).toBeGreaterThan(0);
    expect(env.submits[0]?.['changedFiles']).toContain('src/note.ts');
    expect(env.submits[0]?.['commit']).toBe(committed);
  });
});
