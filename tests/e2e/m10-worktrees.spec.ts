// 覆盖：plugins/worktrees
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { launchApp } from './helpers/appWindow';
import { evaluateWhenBaseReady } from './helpers/baseBridge';

test.setTimeout(120_000);

type TestWindow = Window & {
  fengApp: Window['fengApp'] & {
    worktreesCommand(payload: Record<string, unknown>): Promise<unknown>;
    approvalCommand(payload: Record<string, unknown>): Promise<unknown>;
    queryAudit(taskId?: string): Promise<readonly Record<string, unknown>[]>;
  };
};

interface WorktreeRowProbe {
  readonly id: string;
  readonly taskId: string;
  readonly repoPath: string;
  readonly worktreePath: string;
  readonly branch: string;
  readonly allowedPaths: readonly string[];
  readonly status: string;
}

interface WorktreeStateProbe {
  readonly rows: readonly WorktreeRowProbe[];
  readonly op: string;
  readonly errors: readonly string[];
}

interface WorktreePathProbe {
  readonly taskId: string;
  readonly result: string;
  readonly path: string;
  readonly normalizedPath: string;
  readonly relativePath: string;
  readonly reason: string;
  readonly approvalId?: string;
}

interface ApprovalCardProbe {
  readonly approvalId: string;
  readonly category: string;
  readonly type?: string;
  readonly status: string;
  readonly command: string;
  readonly paths: readonly string[];
  readonly workCopy: string;
  readonly reversible: boolean;
  readonly why: string;
  readonly ifNot: string;
  readonly alternative: string;
}

interface ApprovalStateProbe {
  readonly sessionId: string;
  readonly queue: readonly ApprovalCardProbe[];
}

interface DebugState {
  readonly worktreeStates: readonly WorktreeStateProbe[];
  readonly worktreePaths: readonly WorktreePathProbe[];
  readonly approvalStates: readonly ApprovalStateProbe[];
}

function readDebug(electronApp: ElectronApplication): Promise<DebugState | undefined> {
  return electronApp.evaluate(
    () => (globalThis as typeof globalThis & { __fengAppDebug?: DebugState }).__fengAppDebug,
  );
}

async function worktrees(page: Page, op: string, payload: Record<string, unknown> = {}) {
  await evaluateWhenBaseReady(
    page,
    async ({ op: commandOp, payload: commandPayload }) => {
      await (window as unknown as TestWindow).fengApp.worktreesCommand({
        op: commandOp,
        ...commandPayload,
      });
    },
    { op, payload },
  );
}

async function approval(page: Page, op: string, payload: Record<string, unknown> = {}) {
  await page.evaluate(
    async ({ op: commandOp, payload: commandPayload }) => {
      await (window as unknown as TestWindow).fengApp.approvalCommand({
        op: commandOp,
        ...commandPayload,
      });
    },
    { op, payload },
  );
}

function git(repoPath: string, args: readonly string[]): string {
  return execFileSync('git', ['-c', 'core.longpaths=true', '-c', 'core.autocrlf=false', ...args], {
    cwd: repoPath,
    encoding: 'utf8',
  });
}

function makeRepo(dirs: string[]): string {
  const scratch = mkdtempSync(join(tmpdir(), 'pa-m10-e2e-repo-'));
  dirs.push(scratch);
  const repoPath = join(scratch, 'repo');
  mkdirSync(repoPath);
  execFileSync('git', ['init', '-q', repoPath]);
  execFileSync('git', ['symbolic-ref', 'HEAD', 'refs/heads/main'], { cwd: repoPath });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoPath });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoPath });
  writeFileSync(join(repoPath, 'README.md'), '# e2e 模板\n');
  mkdirSync(join(repoPath, 'src'));
  writeFileSync(join(repoPath, 'src', 'app.ts'), 'export const ok = true;\n');
  execFileSync('git', ['add', '.'], { cwd: repoPath });
  execFileSync(
    'git',
    ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-q', '-m', 'init'],
    { cwd: repoPath },
  );
  return repoPath;
}

test('M10 工作副本第一半：建两份、白名单外拦下、删除清干净', async () => {
  const dirs: string[] = [];
  let launched: Awaited<ReturnType<typeof launchApp>> | undefined;
  try {
    const repoPath = makeRepo(dirs);
    launched = await launchApp();
    const { electronApp, page } = launched;

    await worktrees(page, 'state');
    await expect
      .poll(async () => (await readDebug(electronApp))?.worktreeStates?.length ?? 0)
      .toBeGreaterThan(0);

    const create = (taskId: string) =>
      worktrees(page, 'create', {
        taskId,
        memberId: 'e2e',
        repoPath,
        allowedPaths: ['src/**', 'README.md'],
      });

    await create('m10-e2e-one');
    await create('m10-e2e-two');
    await expect
      .poll(async () => (await readDebug(electronApp))?.worktreeStates?.at(-1)?.rows.length ?? 0)
      .toBe(2);

    const createdRows = (await readDebug(electronApp))?.worktreeStates?.at(-1)?.rows ?? [];
    expect(createdRows.map((row) => row.taskId).sort()).toEqual(['m10-e2e-one', 'm10-e2e-two']);
    expect(createdRows.map((row) => row.branch).sort()).toEqual([
      'pa/m10-e2e-one',
      'pa/m10-e2e-two',
    ]);
    const porcelain = git(repoPath, ['worktree', 'list', '--porcelain']);
    expect(porcelain.split(/\r?\n/).filter((line) => line.startsWith('worktree '))).toHaveLength(3);

    const first = createdRows.find((row) => row.taskId === 'm10-e2e-one');
    expect(first?.status).toBe('active');
    await worktrees(page, 'write', {
      taskId: 'm10-e2e-one',
      path: `${first?.worktreePath ?? ''}/secret/blocked.txt`,
      text: 'nope',
    });
    await expect
      .poll(async () => (await readDebug(electronApp))?.worktreePaths.at(-1)?.result ?? '')
      .toBe('blocked');

    await expect
      .poll(async () =>
        (
          await page.evaluate(
            async (taskId) => (window as unknown as TestWindow).fengApp.queryAudit(taskId),
            'm10-e2e-one',
          )
        ).some((row) => row['kind'] === 'worktree_blocked'),
      )
      .toBe(true);
    if (first !== undefined) {
      expect(existsSync(join(first.worktreePath, 'secret', 'blocked.txt'))).toBe(false);
    }

    await worktrees(page, 'remove', { taskId: 'm10-e2e-one' });
    await worktrees(page, 'remove', { taskId: 'm10-e2e-two' });
    await expect
      .poll(async () => (await readDebug(electronApp))?.worktreeStates?.at(-1)?.rows.length ?? -1)
      .toBe(0);

    const branches = git(repoPath, ['for-each-ref', '--format=%(refname:short)', 'refs/heads/']);
    expect(branches.split(/\r?\n/)).not.toContain('pa/m10-e2e-one');
    expect(branches.split(/\r?\n/)).not.toContain('pa/m10-e2e-two');
    const afterRemoval = git(repoPath, ['worktree', 'list', '--porcelain']);
    expect(afterRemoval.split(/\r?\n/).filter((line) => line.startsWith('worktree '))).toHaveLength(
      1,
    );
  } finally {
    await launched?.electronApp.close();
    for (const dir of dirs) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('M10 越界披露卡：先出卡，批准后才写，审计留痕', async () => {
  const dirs: string[] = [];
  let launched: Awaited<ReturnType<typeof launchApp>> | undefined;
  try {
    const repoPath = makeRepo(dirs);
    const outsidePath = join(dirname(repoPath), 'outside-disclosure.txt');
    launched = await launchApp();
    const { electronApp, page } = launched;

    await worktrees(page, 'state');
    await expect
      .poll(async () => (await readDebug(electronApp))?.worktreeStates?.length ?? 0)
      .toBeGreaterThan(0);
    await worktrees(page, 'create', {
      taskId: 'm10-e2e-disclosure',
      memberId: 'e2e',
      repoPath,
      allowedPaths: ['src/**', 'README.md'],
    });
    await expect
      .poll(async () => (await readDebug(electronApp))?.worktreeStates?.at(-1)?.rows.length ?? 0)
      .toBe(1);

    expect(existsSync(outsidePath)).toBe(false);
    await worktrees(page, 'write', {
      taskId: 'm10-e2e-disclosure',
      path: outsidePath,
      text: 'written after disclosure',
    });

    await expect
      .poll(async () => (await readDebug(electronApp))?.worktreePaths.at(-1)?.approvalId ?? '')
      .not.toBe('');
    const approvalId = (await readDebug(electronApp))?.worktreePaths.at(-1)?.approvalId ?? '';

    await expect
      .poll(async () => {
        const states = (await readDebug(electronApp))?.approvalStates ?? [];
        return states
          .filter((state) => state.sessionId === 'worktrees')
          .at(-1)
          ?.queue.find((card) => card.approvalId === approvalId);
      })
      .toMatchObject({
        category: 'disclosure',
        type: 'disclosure',
        status: 'pending',
        reversible: true,
        paths: expect.arrayContaining([outsidePath]),
      });
    expect(existsSync(outsidePath)).toBe(false);

    await approval(page, 'approve', {
      sessionId: 'worktrees',
      approvalId,
      reason: '批准披露',
    });
    await expect.poll(() => existsSync(outsidePath)).toBe(true);
    await expect
      .poll(async () => (await readDebug(electronApp))?.worktreePaths.at(-1)?.result ?? '')
      .toBe('disclosed');

    await expect
      .poll(async () =>
        (
          await page.evaluate(
            async (taskId) => (window as unknown as TestWindow).fengApp.queryAudit(taskId),
            'm10-e2e-disclosure',
          )
        ).some(
          (row) =>
            row['kind'] === 'disclosure' &&
            (row['payload'] as { allowed?: boolean })?.allowed === true,
        ),
      )
      .toBe(true);
  } finally {
    await launched?.electronApp.close();
    for (const dir of dirs) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});
