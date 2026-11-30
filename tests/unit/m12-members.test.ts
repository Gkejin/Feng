/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return */
import { execFile, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { removeTempDirSync } from './helpers/remove-temp-dir';
import {
  ACP_COMMAND_EVENT,
  ACP_STATE_EVENT,
  DISPATCH_COMMAND_EVENT,
  DISPATCH_NOTICE_EVENT,
  DISPATCH_STATE_EVENT,
  TASK_BOARD_COMMAND_EVENT,
  WORKTREES_COMMAND_EVENT,
  WORKTREES_STATE_EVENT,
} from '../../packages/contracts/src/index';
import { createWorktreeStore, openStore, type Store } from '../../packages/store/src/index';

const registryPromise = import('../../plugins/member-registry/registry.mjs');
const dispatchPromise = import('../../plugins/dispatch/server/index.mjs');
const worktreesPromise = import('../../plugins/worktrees/server/index.mjs');
const boardPromise = import('../../plugins/task-board/state.mjs');
const driverPromise = import('../../plugins/acp-driver/driver.mjs');

await Promise.all([
  registryPromise,
  dispatchPromise,
  worktreesPromise,
  boardPromise,
  driverPromise,
]);

const execFileAsync = promisify(execFile);
const controlledExec = {
  run: async (
    command: string,
    args: readonly string[],
    options: { cwd?: string; timeoutMs?: number } = {},
  ) => {
    try {
      const result = await execFileAsync(command, [...args], {
        cwd: options.cwd,
        env: process.env,
        timeout: options.timeoutMs ?? 30_000,
        maxBuffer: 10 * 1024 * 1024,
        windowsHide: true,
      });
      return {
        code: 0,
        stdout: String(result.stdout),
        stderr: String(result.stderr),
        timedOut: false,
      };
    } catch (error) {
      const failure = error as NodeJS.ErrnoException & {
        stdout?: string | Buffer;
        stderr?: string | Buffer;
        killed?: boolean;
      };
      return {
        code: typeof failure.code === 'number' ? failure.code : null,
        stdout: String(failure.stdout ?? ''),
        stderr: String(failure.stderr ?? failure.message ?? ''),
        timedOut: failure.killed === true || failure.code === 'ETIMEDOUT',
      };
    }
  },
};
const controlledFs = {
  mkdir: (path: string) => {
    mkdirSync(path, { recursive: true });
    return Promise.resolve();
  },
  exists: (path: string) => Promise.resolve(existsSync(path)),
  remove: (path: string) => {
    rmSync(path, { recursive: true, force: true });
    return Promise.resolve();
  },
  realpath: (path: string) => Promise.resolve(realpathSync.native(path)),
  linkDirectory: () => Promise.resolve(),
};

const root = fileURLToPath(new URL('../../', import.meta.url));
const migrationsDir = join(root, 'packages/store/migrations');
const temporaryDirs: string[] = [];
const openedStores: Store[] = [];

function makeHarness(values: Record<string, unknown> = {}) {
  const events: { event: string; payload: any }[] = [];
  const listeners = new Map<string, ((payload: any) => any)[]>();
  const ctx = {
    emit(event: string, payload: any) {
      events.push({ event, payload });
      for (const handler of [...(listeners.get(event) ?? [])]) {
        handler(payload);
      }
    },
    on(event: string, handler: (payload: any) => any) {
      const current = listeners.get(event) ?? [];
      current.push(handler);
      listeners.set(event, current);
      return () => {
        listeners.set(
          event,
          (listeners.get(event) ?? []).filter((item) => item !== handler),
        );
      };
    },
    effect(fn: () => any) {
      fn();
    },
    'settings:service': { all: () => ({ values }) },
  };
  return {
    ctx,
    events,
    fire(event: string, payload: any) {
      ctx.emit(event, payload);
    },
    async command(event: string, payload: Record<string, unknown>) {
      for (const handler of [...(listeners.get(event) ?? [])]) {
        await handler(payload);
      }
    },
  };
}

/** 本机时间 YYYY-MM-DD HH:MM，派活配置里「首次」的写法。 */
function localMinute(ms: number): string {
  const date = new Date(ms);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function latestDispatchState(events: { event: string; payload: any }[]): any {
  return events.filter((item) => item.event === DISPATCH_STATE_EVENT).at(-1)?.payload.state;
}

function startedSessions(events: { event: string; payload: any }[]): string[] {
  return events
    .filter((item) => item.event === ACP_COMMAND_EVENT && item.payload.op === 'start')
    .map((item) => item.payload.sessionId);
}

function makeRepo(): { repoPath: string; dataDir: string } {
  const scratch = mkdtempSync(
    join(tmpdir(), `pa-${process.env['FENG_TEST_RUN_MARKER'] ?? ''}m12-repo-`),
  );
  temporaryDirs.push(scratch);
  const repoPath = join(scratch, 'repo');
  mkdirSync(repoPath);
  execFileSync('git', ['init', '-q', repoPath]);
  execFileSync('git', ['symbolic-ref', 'HEAD', 'refs/heads/main'], { cwd: repoPath });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoPath });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoPath });
  writeFileSync(join(repoPath, 'README.md'), '# 模板\n');
  execFileSync('git', ['add', '.'], { cwd: repoPath });
  execFileSync(
    'git',
    ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-q', '-m', 'init'],
    { cwd: repoPath },
  );
  return { repoPath, dataDir: join(scratch, 'data') };
}

afterEach(() => {
  for (const store of openedStores.splice(0)) {
    store.close();
  }
  for (const dir of temporaryDirs.splice(0)) {
    removeTempDirSync(dir);
  }
});

describe('M12 成员启动与并发上限', () => {
  it('Claude 默认起风自己的 ACP 端，驱动保留 PATH 并只给 Claude 加 session/new _meta', async () => {
    const { defaultRegistry } = await registryPromise;
    const { createAcpDriver } = await driverPromise;
    const registry = defaultRegistry();
    const claudeLaunch = registry.resolveLaunch('claude');
    expect(claudeLaunch?.command).toBe(process.execPath);
    expect(claudeLaunch?.args[0]).toMatch(/member-claude[\\/]agent[\\/]acp-agent\.mjs$/);

    const stdoutListeners = new Set<(chunk: unknown) => void>();
    const sessionNewParams: Record<string, unknown>[] = [];
    const stdout = {
      setEncoding(): void {
        // 测试替身：这一步不需要做事
      },
      on(event: string, listener: (chunk: unknown) => void): void {
        if (event === 'data') {
          stdoutListeners.add(listener);
        }
      },
    };
    function emitLine(line: string): void {
      for (const listener of stdoutListeners) {
        listener(`${line}\n`);
      }
    }
    const job = {
      stdin: {
        write(text: string): boolean {
          const message = JSON.parse(text) as {
            id?: number;
            method?: string;
            params?: Record<string, unknown>;
          };
          queueMicrotask(() => {
            if (typeof message.id !== 'number' || typeof message.method !== 'string') {
              return;
            }
            const id = message.id;
            if (message.method === 'initialize') {
              emitLine(JSON.stringify({ jsonrpc: '2.0', id, result: { protocolVersion: 'v2' } }));
            } else if (
              message.method === 'session/resume' ||
              message.method === 'session/new' ||
              message.method === 'session/load'
            ) {
              if (message.method === 'session/new') {
                sessionNewParams.push(message.params ?? {});
              }
              emitLine(JSON.stringify({ jsonrpc: '2.0', id, result: { sessionId: 'env-check' } }));
            } else if (message.method === 'session/close') {
              emitLine(JSON.stringify({ jsonrpc: '2.0', id, result: {} }));
            }
          });
          return true;
        },
      },
      stdout,
      dispose(): Promise<void> {
        return Promise.resolve();
      },
      killParent(): void {
        // 测试替身：这一步不需要做事
      },
    };
    const spawnOptions: { cwd: string; env: Record<string, string | undefined> }[] = [];
    const resources = {
      job: {
        spawn(
          command: string,
          args: readonly string[],
          options: { cwd: string; env: Record<string, string | undefined> },
        ): Promise<typeof job> {
          void command;
          void args;
          spawnOptions.push(options);
          return Promise.resolve(job);
        },
      },
    };
    const ctx = {
      emit(): void {
        // 测试替身：这一步不需要做事
      },
      on(): { dispose(): void } {
        return {
          dispose(): void {
            // 测试替身：这一步不需要做事
          },
        };
      },
    };
    const pathEntries = Object.entries(process.env).filter(([key]) => key.toLowerCase() === 'path');
    expect(pathEntries.length).toBeGreaterThan(0);
    const polluted: Record<string, string> = { CR4_TEST_ENV: 'yes' };
    for (const [key] of pathEntries) {
      polluted[key] = '污染';
    }
    const driver = createAcpDriver(ctx, resources, {
      cwd: process.cwd(),
      resolveLaunch: () => ({ command: process.execPath, args: ['fake.mjs'], env: polluted }),
      resolveMember: (memberId: string) => registry.get(memberId),
    });
    try {
      await driver.handle({ op: 'start', memberId: 'fake-member' });
      await driver.handle({ op: 'start', memberId: 'claude' });
      expect(spawnOptions).toHaveLength(2);
      expect(spawnOptions[0]?.env['CR4_TEST_ENV']).toBe('yes');
      for (const [key, value] of pathEntries) {
        expect(spawnOptions[0]?.env[key]).toBe(value);
      }
      expect(sessionNewParams).toHaveLength(2);
      expect(sessionNewParams[0]?.['_meta']).toBeUndefined();
      // 只读项目设置、不给跳过确认由 Claude 成员的启动参数保证（member-claude-acp 测试守），元数据只带要禁的工具。
      expect(sessionNewParams[1]?.['_meta']).toEqual({
        claudeCode: { disallowedTools: ['Task', 'Agent'] },
      });
    } finally {
      await driver.dispose();
    }
  });

  it('上限 2 时第三个会话被挡下且文案对得上，一个会话结束后自动补派', async () => {
    const { default: applyDispatch } = await dispatchPromise;
    const harness = makeHarness({ 'concurrency.marvis': 2 });
    await applyDispatch(harness.ctx, {
      pluginDir: join(root, 'plugins/dispatch'),
      dataDir: join(root, '.tmp-m12'),
    });

    harness.fire(ACP_STATE_EVENT, {
      type: ACP_STATE_EVENT,
      memberId: 'marvis',
      sessionId: 'q1',
      status: 'running',
      state: { sessionId: 'q1', round: 0, code: 'code-0', conversation: [] },
    });
    harness.fire(ACP_STATE_EVENT, {
      type: ACP_STATE_EVENT,
      memberId: 'marvis',
      sessionId: 'q2',
      status: 'running',
      state: { sessionId: 'q2', round: 0, code: 'code-0', conversation: [] },
    });
    await harness.command(DISPATCH_COMMAND_EVENT, {
      op: 'dispatch',
      taskId: 'q3',
      sessionId: 'q3',
      memberId: 'marvis',
      title: '整理交接记录',
      text: '把三家的交接记录整理成清单',
    });

    const notice = harness.events
      .filter((item) => item.event === DISPATCH_NOTICE_EVENT)
      .map((item) => item.payload)
      .find((item) => item.kind === 'concurrency');
    expect(notice?.message).toBe(
      'Marvis已经有 2 个会话在跑，等其中一个结束再派，或者到设置里调高上限。',
    );
    const state = harness.events.filter((item) => item.event === DISPATCH_STATE_EVENT).at(-1)
      ?.payload.state;
    expect(state.deferredTaskIds).toContain('q3');
    expect(
      harness.events.filter(
        (item) => item.event === ACP_COMMAND_EVENT && item.payload.op === 'start',
      ),
    ).toHaveLength(0);

    harness.fire(ACP_STATE_EVENT, {
      type: ACP_STATE_EVENT,
      memberId: 'marvis',
      sessionId: 'q1',
      status: 'closed',
      state: { sessionId: 'q1', round: 0, code: 'code-0', conversation: [] },
    });
    const started = harness.events
      .filter((item) => item.event === ACP_COMMAND_EVENT && item.payload.op === 'start')
      .map((item) => item.payload.sessionId);
    expect(started).toContain('q3');
    const after = harness.events.filter((item) => item.event === DISPATCH_STATE_EVENT).at(-1)
      ?.payload.state;
    expect(after.deferredTaskIds).not.toContain('q3');
  });

  it('派活配置交来的上限压过默认：风上限 1 时第二件排队，调到 2 马上补派；起会话时把上限交给成员', async () => {
    const { default: applyDispatch } = await dispatchPromise;
    const harness = makeHarness();
    await applyDispatch(harness.ctx, {
      pluginDir: join(root, 'plugins/dispatch'),
      dataDir: join(root, '.tmp-m12'),
    });
    expect(latestDispatchState(harness.events).quotaStamp).toBeNull();
    await harness.command(DISPATCH_COMMAND_EVENT, {
      op: 'memberQuota',
      quota: { members: { feng: { limit: 1, rest: null } }, duty: {} },
    });
    expect(latestDispatchState(harness.events).quotaStamp).toEqual(expect.any(String));

    await harness.command(DISPATCH_COMMAND_EVENT, {
      op: 'dispatch',
      taskId: 'f1',
      sessionId: 'f1',
      memberId: 'feng',
      title: '第一件',
      text: '第一件活',
    });
    const first = harness.events.find(
      (item) => item.event === ACP_COMMAND_EVENT && item.payload.op === 'start',
    );
    expect(first?.payload).toMatchObject({ sessionId: 'f1', memberId: 'feng', limit: 1 });
    harness.fire(ACP_STATE_EVENT, {
      type: ACP_STATE_EVENT,
      memberId: 'feng',
      sessionId: 'f1',
      status: 'running',
      state: { sessionId: 'f1', round: 0, code: 'code-0', conversation: [] },
    });
    await harness.command(DISPATCH_COMMAND_EVENT, {
      op: 'dispatch',
      taskId: 'f2',
      sessionId: 'f2',
      memberId: 'feng',
      title: '第二件',
      text: '第二件活',
    });
    const notice = harness.events
      .filter((item) => item.event === DISPATCH_NOTICE_EVENT)
      .map((item) => item.payload)
      .find((item) => item.kind === 'concurrency');
    expect(notice?.message).toBe(
      '风已经有 1 个会话在跑，等其中一个结束再派，或者到设置里调高上限。',
    );
    expect(latestDispatchState(harness.events).deferredTaskIds).toContain('f2');
    expect(startedSessions(harness.events)).not.toContain('f2');

    await harness.command(DISPATCH_COMMAND_EVENT, {
      op: 'memberQuota',
      quota: { members: { feng: { limit: 2, rest: null } }, duty: {} },
    });
    expect(startedSessions(harness.events)).toContain('f2');
    expect(latestDispatchState(harness.events).deferredTaskIds).not.toContain('f2');
  });

  it('休息时段里不派新活：提示休到几点、时间线带去改休息的深链；取消休息马上补派', async () => {
    const { default: applyDispatch } = await dispatchPromise;
    const harness = makeHarness();
    await applyDispatch(harness.ctx, {
      pluginDir: join(root, 'plugins/dispatch'),
      dataDir: join(root, '.tmp-m12'),
    });
    const first = localMinute(Date.now() - 5 * 60_000);
    await harness.command(DISPATCH_COMMAND_EVENT, {
      op: 'memberQuota',
      quota: {
        members: { feng: { limit: 2, rest: { first, everyMinutes: 120, restMinutes: 60 } } },
        duty: {},
      },
    });
    await harness.command(DISPATCH_COMMAND_EVENT, {
      op: 'dispatch',
      taskId: 'r1',
      sessionId: 'r1',
      memberId: 'feng',
      title: '休息时派的活',
      text: '休息时派的活',
    });
    const notice = harness.events
      .filter((item) => item.event === DISPATCH_NOTICE_EVENT)
      .map((item) => item.payload)
      .find((item) => item.kind === 'rest');
    expect(notice?.message).toMatch(
      /^风在休息，到 (\d{2}-\d{2} )?\d{2}:\d{2} 自动接着派；要改休息时段到设置里改。$/u,
    );
    const timeline = harness.events.find(
      (item) => item.event === 'groups/command' && item.payload.detail?.kind === 'rest',
    );
    expect(timeline?.payload).toMatchObject({
      op: 'message',
      sessionId: 'r1',
      role: 'concurrency',
      detail: { kind: 'rest', memberId: 'feng' },
    });
    expect(startedSessions(harness.events)).not.toContain('r1');
    expect(latestDispatchState(harness.events).deferredTaskIds).toContain('r1');

    await harness.command(DISPATCH_COMMAND_EVENT, {
      op: 'memberQuota',
      quota: { members: { feng: { limit: 2, rest: null } }, duty: {} },
    });
    expect(startedSessions(harness.events)).toContain('r1');
  });

  it('命令里没带在岗时照名额里的在岗：不在岗的不派；命令带了照命令', async () => {
    const { default: applyDispatch } = await dispatchPromise;
    const harness = makeHarness();
    await applyDispatch(harness.ctx, {
      pluginDir: join(root, 'plugins/dispatch'),
      dataDir: join(root, '.tmp-m12'),
    });
    await harness.command(DISPATCH_COMMAND_EVENT, {
      op: 'memberQuota',
      quota: { members: {}, duty: { feng: false } },
    });
    await harness.command(DISPATCH_COMMAND_EVENT, {
      op: 'dispatch',
      taskId: 'd1',
      sessionId: 'd1',
      memberId: 'feng',
      title: '不在岗',
      text: '不在岗时派的活',
    });
    expect(
      harness.events.some(
        (item) => item.event === DISPATCH_NOTICE_EVENT && item.payload.kind === 'duty_blocked',
      ),
    ).toBe(true);
    expect(startedSessions(harness.events)).not.toContain('d1');

    await harness.command(DISPATCH_COMMAND_EVENT, {
      op: 'dispatch',
      taskId: 'd2',
      sessionId: 'd2',
      memberId: 'feng',
      title: '界面派的',
      text: '界面上派、带着最新在岗的活',
      duty: { feng: true },
    });
    expect(startedSessions(harness.events)).toContain('d2');
  });

  it('双方案两份并排且三项代价齐全，选中后另一份走 discarded', async () => {
    const { default: applyDispatch } = await dispatchPromise;
    const harness = makeHarness();
    await applyDispatch(harness.ctx, {
      pluginDir: join(root, 'plugins/dispatch'),
      dataDir: join(root, '.tmp-m12'),
    });
    await harness.command(DISPATCH_COMMAND_EVENT, {
      op: 'dualDispatch',
      taskId: 'dual-1',
      memberIds: ['claude', 'codex'],
      repoPath: 'C:\\repo',
      targetBranch: 'main',
      title: '整理同一份报告',
      text: '两家各自整理一版报告',
    });
    await harness.command(DISPATCH_COMMAND_EVENT, {
      op: 'compareDualPlans',
      taskId: 'dual-1',
    });
    harness.fire(WORKTREES_STATE_EVENT, {
      type: WORKTREES_STATE_EVENT,
      pluginId: 'worktrees',
      state: {
        rows: [],
        op: 'diff',
        errors: [],
        merge: {
          taskId: 'dual-1-claude',
          targetBranch: 'main',
          branch: 'b-claude',
          clean: true,
          tree: '',
          conflicts: [],
          stat: ' src/report.md | 8 +++++---\n 1 file changed, 5 insertions(+), 3 deletions(-)',
          files: ['src/report.md'],
        },
      },
    });
    harness.fire(WORKTREES_STATE_EVENT, {
      type: WORKTREES_STATE_EVENT,
      pluginId: 'worktrees',
      state: {
        rows: [],
        op: 'diff',
        errors: [],
        merge: {
          taskId: 'dual-1-codex',
          targetBranch: 'main',
          branch: 'b-codex',
          clean: true,
          tree: '',
          conflicts: [],
          stat: ' src/report.md | 4 ++--\n 1 file changed, 2 insertions(+), 2 deletions(-)',
          files: ['src/report.md'],
        },
      },
    });

    const decision = harness.events
      .filter((item) => item.event === TASK_BOARD_COMMAND_EVENT && item.payload.op === 'decision')
      .at(-1)?.payload;
    expect(decision.options).toHaveLength(2);
    for (const option of decision.options) {
      expect(Array.isArray(option.files) && option.files.length > 0).toBe(true);
      expect(option.files[0]).toMatch(/\+\d+\/-\d+/);
      expect(typeof option.estimateMinutes).toBe('number');
      expect(typeof option.reversible).toBe('boolean');
    }
    const { validateDecision } = await boardPromise;
    expect(validateDecision(decision).ok).toBe(true);

    await harness.command(DISPATCH_COMMAND_EVENT, {
      op: 'resolveDecision',
      decisionId: decision.decisionId,
      optionId: 'claude',
    });
    const treeOps = harness.events
      .filter((item) => item.event === WORKTREES_COMMAND_EVENT)
      .map((item) => item.payload.op);
    expect(treeOps).toContain('merge');
    expect(treeOps).toContain('discard');
  });

  it('工作副本弃用后保留 discarded 记录并清理真实 worktree', async () => {
    const { default: applyWorktrees } = await worktreesPromise;
    const { repoPath, dataDir } = makeRepo();
    const scratch = mkdtempSync(
      join(tmpdir(), `pa-${process.env['FENG_TEST_RUN_MARKER'] ?? ''}m12-store-`),
    );
    temporaryDirs.push(scratch);
    const store = openStore(join(scratch, 'settings.db'), migrationsDir);
    openedStores.push(store);
    const worktrees = createWorktreeStore(store);
    const harness = makeHarness();
    await applyWorktrees(
      {
        ...harness.ctx,
        'worktrees:store': worktrees,
        fs: () => controlledFs,
      },
      {
        dataDir,
        exec: controlledExec,
        file: {
          open: (path: string) =>
            Promise.resolve({
              write: (text: string) => {
                writeFileSync(path, text);
                return Promise.resolve();
              },
              dispose: () => undefined,
            }),
        },
      },
    );
    await harness.command(WORKTREES_COMMAND_EVENT, {
      op: 'create',
      taskId: 'dual-2-codex',
      repoPath,
      targetBranch: 'main',
      memberId: 'codex',
    });
    const row = worktrees.getByTask('dual-2-codex');
    expect(row).not.toBeNull();
    expect(existsSync(row!.worktreePath)).toBe(true);
    await harness.command(WORKTREES_COMMAND_EVENT, {
      op: 'discard',
      taskId: 'dual-2-codex',
    });
    expect(worktrees.getByTask('dual-2-codex')?.status).toBe('discarded');
    expect(existsSync(row!.worktreePath)).toBe(false);
  });
});
