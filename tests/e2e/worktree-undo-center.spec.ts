// 覆盖：plugins/worktrees
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { launchApp, setWindowWidth } from './helpers/appWindow';
import { evaluateWhenBaseReady } from './helpers/baseBridge';

test.setTimeout(180_000);

type TestWindow = Window & {
  fengApp: Window['fengApp'] & {
    worktreesCommand(payload: Record<string, unknown>): Promise<unknown>;
    approvalCommand(payload: Record<string, unknown>): Promise<unknown>;
  };
};

interface UndoProbe {
  readonly id: string;
  readonly taskId: string;
  readonly label: string;
  readonly state: string;
  readonly reason: string;
  readonly impact: string;
  readonly kind?: string;
  readonly tool?: string;
  readonly undoable?: boolean;
}

interface CheckpointProbe {
  readonly id: string;
  readonly taskId: string;
  readonly memberId: string;
  readonly tool: string;
  readonly label: string;
  readonly state: string;
}

interface UndoPreviewProbe {
  readonly checkpointId: string;
  readonly label: string;
  readonly files: readonly string[];
  readonly paths: readonly string[];
  readonly requiresApproval: boolean;
  readonly blocked: boolean;
  readonly reason: string;
  readonly expectedCurrentTree: string;
}

interface WorktreeStateProbe {
  readonly op: string;
  readonly errors: readonly string[];
  readonly notice?: string;
  readonly rows: readonly {
    readonly id: string;
    readonly taskId: string;
    readonly worktreePath: string;
    readonly status: string;
  }[];
  readonly undoHistory?: readonly UndoProbe[];
  readonly checkpoints?: readonly CheckpointProbe[];
  readonly undoPreview?: UndoPreviewProbe;
}

interface ApprovalCardProbe {
  readonly approvalId: string;
  readonly category: string;
  readonly status: string;
  readonly command: string;
}

interface ApprovalStateProbe {
  readonly sessionId: string;
  readonly queue: readonly ApprovalCardProbe[];
}

interface DebugState {
  readonly worktreeStates: readonly WorktreeStateProbe[];
  readonly approvalStates: readonly ApprovalStateProbe[];
  readonly worktreesCommand?: (payload: Record<string, unknown>) => Promise<unknown>;
}

function readDebug(electronApp: ElectronApplication): Promise<DebugState | undefined> {
  return electronApp.evaluate(
    () => (globalThis as typeof globalThis & { __fengAppDebug?: DebugState }).__fengAppDebug,
  );
}

/** 成员那头才发的命令（打撤回点、登记撤不回的动作）：界面发不了，走只在测试里挂的主进程探针。 */
async function memberWorktrees(
  electronApp: ElectronApplication,
  op: string,
  payload: Record<string, unknown> = {},
): Promise<void> {
  await electronApp.evaluate(
    async (_electron, command) => {
      const debug = (globalThis as typeof globalThis & { __fengAppDebug?: DebugState })
        .__fengAppDebug;
      if (debug?.worktreesCommand === undefined) throw new Error('主进程工作副本探针不可用');
      await debug.worktreesCommand(command);
    },
    { ...payload, op },
  );
}

async function worktrees(page: Page, op: string, payload: Record<string, unknown> = {}) {
  await evaluateWhenBaseReady(
    page,
    async ({ commandOp, commandPayload }) => {
      await (window as unknown as TestWindow).fengApp.worktreesCommand({
        op: commandOp,
        ...commandPayload,
      });
    },
    { commandOp: op, commandPayload: payload },
  );
}

async function approval(page: Page, op: string, payload: Record<string, unknown> = {}) {
  await page.evaluate(
    async ({ commandOp, commandPayload }) => {
      await (window as unknown as TestWindow).fengApp.approvalCommand({
        op: commandOp,
        ...commandPayload,
      });
    },
    { commandOp: op, commandPayload: payload },
  );
}

function fsRead(path: string): string {
  return readFileSync(path, 'utf8');
}

function git(repoPath: string, args: readonly string[]): string {
  return execFileSync('git', ['-c', 'core.longpaths=true', '-c', 'core.autocrlf=false', ...args], {
    cwd: repoPath,
    encoding: 'utf8',
  });
}

function makeRepo(dirs: string[]): string {
  const scratch = mkdtempSync(join(tmpdir(), 'pa-wtu-e2e-repo-'));
  dirs.push(scratch);
  const repoPath = join(scratch, 'repo');
  mkdirSync(repoPath);
  git(repoPath, ['init', '-q']);
  git(repoPath, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
  git(repoPath, ['config', 'user.name', 'Test']);
  git(repoPath, ['config', 'user.email', 'test@example.com']);
  mkdirSync(join(repoPath, 'src'));
  writeFileSync(join(repoPath, 'src', 'app.ts'), 'export const ok = true;\n');
  git(repoPath, ['add', '.']);
  git(repoPath, ['commit', '-q', '-m', 'init']);
  return repoPath;
}

async function openUndoCenter(page: Page) {
  await page.keyboard.press('Control+k');
  await page.getByRole('combobox', { name: '搜你想做的事' }).fill('撤回中心');
  await page.getByRole('option', { name: '打开撤回中心' }).click();
  await expect(page.getByTestId('undo-center')).toBeVisible();
}

test('工作副本撤回进统一面板：1440 宽就地确认、审批、撤回，已并回原项目的条目不能撤回', async () => {
  const dirs: string[] = [];
  let launched: Awaited<ReturnType<typeof launchApp>> | undefined;
  try {
    const repoPath = makeRepo(dirs);
    launched = await launchApp();
    const { electronApp, page } = launched;
    await setWindowWidth(electronApp, 1440);

    await worktrees(page, 'state');
    await expect
      .poll(async () => (await readDebug(electronApp))?.worktreeStates?.length ?? 0)
      .toBeGreaterThan(0);
    await worktrees(page, 'create', {
      taskId: 'e2e-wtu-one',
      memberId: '陈默',
      repoPath,
      allowedPaths: ['src/**'],
    });
    await expect
      .poll(async () => (await readDebug(electronApp))?.worktreeStates?.at(-1)?.rows.length ?? 0)
      .toBe(1);
    const row = (await readDebug(electronApp))?.worktreeStates?.at(-1)?.rows[0];
    expect(row).toBeDefined();

    const created = join(row!.worktreePath, 'src', 'created.ts');
    await worktrees(page, 'write', {
      taskId: 'e2e-wtu-one',
      path: created,
      text: '成员写的第一版\n',
    });
    await expect
      .poll(
        async () =>
          (await readDebug(electronApp))?.worktreeStates
            ?.at(-1)
            ?.undoHistory?.find((item) => item.label === '新建 src/created.ts')?.state ?? '',
      )
      .toBe('available');

    await openUndoCenter(page);
    const panel = page.getByTestId('undo-center');
    const item = panel.getByTestId('worktree-undo-item').filter({ hasText: 'src/created.ts' });
    await expect(item).toContainText('影响：撤回会删除本次新建的文件，回到没有这个文件的状态');
    await expect(item).toContainText('可撤回 · 需审批');
    // 撤回前先就地确认：点「撤回…」露出后果和「确认撤回」，不再有单独的「选中」。
    await item.getByRole('button', { name: /^撤回「/u }).click();
    await item.getByTestId('worktree-undo-run').click();
    await expect(panel).toContainText('撤回已发出');

    await expect
      .poll(async () => {
        const states = (await readDebug(electronApp))?.approvalStates ?? [];
        return states
          .filter((state) => state.sessionId === 'worktrees')
          .at(-1)
          ?.queue.find((card) => card.category === 'delete' && card.status === 'pending');
      })
      .toMatchObject({ category: 'delete', status: 'pending' });
    const card = (await readDebug(electronApp))?.approvalStates
      ?.filter((state) => state.sessionId === 'worktrees')
      .at(-1)
      ?.queue.find((entry) => entry.category === 'delete' && entry.status === 'pending');
    expect(card?.command).toContain('src/created.ts');
    await approval(page, 'approve', {
      sessionId: 'worktrees',
      approvalId: card!.approvalId,
      reason: 'e2e 批准撤回',
    });
    await expect.poll(() => existsSync(created)).toBe(false);
    await expect
      .poll(
        async () =>
          (await readDebug(electronApp))?.worktreeStates
            ?.at(-1)
            ?.undoHistory?.find((entry) => entry.label === '新建 src/created.ts')?.state ?? '',
      )
      .toBe('undone');
    await page
      .getByRole('dialog', { name: '撤回中心' })
      .getByRole('button', { name: '关闭' })
      .click();

    // 同一副本再做一次写入，提交后合并：合并结果要明确标成不可回滚。
    const mergedFile = join(row!.worktreePath, 'src', 'merged.ts');
    await worktrees(page, 'write', {
      taskId: 'e2e-wtu-one',
      path: mergedFile,
      text: 'export const merged = true;\n',
    });
    // 命令发出去就返回；插件先打撤回点再写，等文件真落下来再提交。
    await expect.poll(() => existsSync(mergedFile)).toBe(true);
    git(row!.worktreePath, ['add', '.']);
    git(row!.worktreePath, ['commit', '-q', '-m', 'e2e task']);
    await worktrees(page, 'merge', { taskId: 'e2e-wtu-one', targetBranch: 'main' });
    await expect
      .poll(
        async () =>
          (await readDebug(electronApp))?.worktreeStates
            ?.at(-1)
            ?.rows.find((entry) => entry.taskId === 'e2e-wtu-one')?.status ?? '',
      )
      .toBe('merged');
    await expect
      .poll(
        async () =>
          (await readDebug(electronApp))?.worktreeStates
            ?.at(-1)
            ?.undoHistory?.find((entry) => entry.label === '新建 src/merged.ts')?.state ?? '',
      )
      .toBe('merged');

    await openUndoCenter(page);
    const mergedItem = page
      .getByTestId('undo-center')
      .getByTestId('worktree-undo-item')
      .filter({ hasText: 'src/merged.ts' });
    await expect(mergedItem).toContainText('已并回原项目 · 不能在这里撤回');
    await expect(mergedItem.getByTestId('worktree-undo-run')).toHaveCount(0);
  } finally {
    await launched?.electronApp.close();
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  }
});

test('撤回中心检查点：不同成员不同工具可回退、筛选、冲突拒绝、不可撤回标出', async () => {
  const dirs: string[] = [];
  let launched: Awaited<ReturnType<typeof launchApp>> | undefined;
  try {
    const repoPath = makeRepo(dirs);
    launched = await launchApp();
    const { electronApp, page } = launched;
    await setWindowWidth(electronApp, 1440);

    await worktrees(page, 'state');
    await expect
      .poll(async () => (await readDebug(electronApp))?.worktreeStates?.length ?? 0)
      .toBeGreaterThan(0);
    await worktrees(page, 'create', {
      taskId: 'e2e-wtu-cp',
      memberId: '陈默',
      repoPath,
      allowedPaths: ['src/**'],
    });
    await expect
      .poll(async () => (await readDebug(electronApp))?.worktreeStates?.at(-1)?.rows.length ?? 0)
      .toBe(1);
    const row = (await readDebug(electronApp))?.worktreeStates?.at(-1)?.rows[0];
    expect(row).toBeDefined();
    const appFile = join(row!.worktreePath, 'src', 'app.ts');
    const original = 'export const ok = true;\n';

    // bash（陈默）与 git（梁书）各打一个检查点，各自用文件系统改工作副本。
    // 打检查点要跑 git，命令发出去就返回：等这一条记下来再改文件，不然检查点会拍到改过的内容。
    const checkpointLabels = async (): Promise<readonly string[]> =>
      ((await readDebug(electronApp))?.worktreeStates?.at(-1)?.checkpoints ?? []).map(
        (item) => item.label,
      );
    await memberWorktrees(electronApp, 'checkpoint', {
      taskId: 'e2e-wtu-cp',
      memberId: '陈默',
      tool: 'bash',
      label: 'bash 前',
    });
    await expect.poll(checkpointLabels).toContain('bash 前');
    writeFileSync(join(row!.worktreePath, 'src', 'bash.ts'), 'bash 新建的文件\n', 'utf8');
    await memberWorktrees(electronApp, 'checkpoint', {
      taskId: 'e2e-wtu-cp',
      memberId: '梁书',
      tool: 'git',
      label: 'git 前',
    });
    await expect.poll(checkpointLabels).toContain('git 前');
    writeFileSync(appFile, 'git 改的版本\n', 'utf8');

    await expect
      .poll(
        async () =>
          (await readDebug(electronApp))?.worktreeStates?.at(-1)?.checkpoints?.length ?? 0,
      )
      .toBe(3);

    // 面板筛选：按成员过滤检查点，按时间过滤后清空。
    await openUndoCenter(page);
    const panel = page.getByTestId('undo-center');
    await expect(panel.getByTestId('worktree-checkpoint-item')).toHaveCount(3);
    await page.getByTestId('undo-filter-member').selectOption('陈默');
    await expect(panel.getByTestId('worktree-checkpoint-item')).toHaveCount(2);
    await expect(
      panel.getByTestId('worktree-checkpoint-item').filter({ hasText: 'git 前' }),
    ).toHaveCount(0);
    await page.getByTestId('undo-filter-member').selectOption('梁书');
    await expect(
      panel.getByTestId('worktree-checkpoint-item').filter({ hasText: 'git 前' }),
    ).toHaveCount(1);
    await page.getByTestId('undo-filter-member').selectOption('');
    await page.getByTestId('undo-filter-from').fill('2030-01-01T00:00');
    await expect(panel.getByTestId('worktree-checkpoint-item')).toHaveCount(0);
    await page.getByTestId('undo-filter-from').fill('');
    await page.keyboard.press('Escape');

    // 冲突拒绝：预览后又有人改文件，撤回必须拒绝且不覆盖新内容。
    const gitCheckpoint = (await readDebug(electronApp))?.worktreeStates
      ?.at(-1)
      ?.checkpoints?.find((item) => item.tool === 'git');
    expect(gitCheckpoint).toBeDefined();
    await worktrees(page, 'previewUndoCheckpoint', { id: gitCheckpoint!.id });
    await expect
      .poll(
        async () =>
          (await readDebug(electronApp))?.worktreeStates?.at(-1)?.undoPreview?.checkpointId ?? '',
      )
      .toBe(gitCheckpoint!.id);
    const conflictPreview = (await readDebug(electronApp))?.worktreeStates?.at(-1)?.undoPreview;
    // bash.ts 在「git 前」之前就建好了，回到这个点只撤 git 那步改的 app.ts。
    expect(conflictPreview?.files).toEqual(['src/app.ts']);
    expect(conflictPreview?.requiresApproval).toBe(true);
    writeFileSync(appFile, '预览后别人又改\n', 'utf8');
    await worktrees(page, 'undoCheckpoint', {
      id: gitCheckpoint!.id,
      expectedCurrentTree: conflictPreview!.expectedCurrentTree,
    });
    await expect
      .poll(async () => {
        const states = (await readDebug(electronApp))?.worktreeStates ?? [];
        return (
          states
            .filter((state) => state.op === 'undoCheckpoint')
            .at(-1)
            ?.errors.join('\n') ?? ''
        );
      })
      .toContain('文件后来又被改过');
    await expect.poll(() => fsRead(appFile)).toBe('预览后别人又改\n');

    // 回到 bash 检查点：git 与 bash 两步一起撤，审批通过后文件恢复。
    writeFileSync(appFile, 'git 改的版本\n', 'utf8');
    const bashCheckpoint = (await readDebug(electronApp))?.worktreeStates
      ?.at(-1)
      ?.checkpoints?.find((item) => item.tool === 'bash');
    await worktrees(page, 'previewUndoCheckpoint', { id: bashCheckpoint!.id });
    await expect
      .poll(
        async () =>
          (await readDebug(electronApp))?.worktreeStates?.at(-1)?.undoPreview?.checkpointId ?? '',
      )
      .toBe(bashCheckpoint!.id);
    const restorePreview = (await readDebug(electronApp))?.worktreeStates?.at(-1)?.undoPreview;
    expect(restorePreview?.blocked).toBe(false);
    expect(restorePreview?.files).toEqual(['src/app.ts', 'src/bash.ts']);
    await worktrees(page, 'undoCheckpoint', {
      id: bashCheckpoint!.id,
      expectedCurrentTree: restorePreview!.expectedCurrentTree,
    });
    await expect
      .poll(async () => {
        const states = (await readDebug(electronApp))?.approvalStates ?? [];
        return (
          states
            .filter((state) => state.sessionId === 'worktrees')
            .at(-1)
            ?.queue.find((card) => card.category === 'delete' && card.status === 'pending') ?? null
        );
      })
      .not.toBeNull();
    const checkpointCard = (await readDebug(electronApp))?.approvalStates
      ?.filter((state) => state.sessionId === 'worktrees')
      .at(-1)
      ?.queue.find((card) => card.category === 'delete' && card.status === 'pending');
    expect(checkpointCard?.command).toContain('回到工作副本恢复点');
    await approval(page, 'approve', {
      sessionId: 'worktrees',
      approvalId: checkpointCard!.approvalId,
      reason: 'e2e 批准回到检查点',
    });
    await expect.poll(() => fsRead(appFile)).toBe(original);
    await expect.poll(() => existsSync(join(row!.worktreePath, 'src', 'bash.ts'))).toBe(false);
    await expect
      .poll(async () => {
        const states = (await readDebug(electronApp))?.worktreeStates ?? [];
        return (
          states
            .filter((state) => state.op === 'undoCheckpoint')
            .at(-1)
            ?.errors.join('\n') ?? ''
        );
      })
      .toBe('');

    // 回到「bash 前」，它之后打的「git 前」一起标成撤过。
    await expect
      .poll(
        async () =>
          (await readDebug(electronApp))?.worktreeStates
            ?.at(-1)
            ?.checkpoints?.find((item) => item.id === gitCheckpoint!.id)?.state ?? '',
      )
      .toBe('undone');

    // 推送登记成不可撤回；面板标出且不给撤回按钮，更早恢复点的回退被挡下。
    await memberWorktrees(electronApp, 'recordNonUndoable', {
      taskId: 'e2e-wtu-cp',
      memberId: '梁书',
      tool: 'git-push',
      label: '推送 main 到远端',
      reason: '不可撤回：远端提交已经发送',
      paths: [join(repoPath, '.git')],
    });
    await expect
      .poll(
        async () =>
          (await readDebug(electronApp))?.worktreeStates
            ?.at(-1)
            ?.undoHistory?.find((item) => item.tool === 'git-push')?.kind ?? '',
      )
      .toBe('external');
    await openUndoCenter(page);
    const pushItem = page
      .getByTestId('undo-center')
      .getByTestId('worktree-undo-item')
      .filter({ hasText: '推送 main 到远端' });
    await expect(pushItem).toContainText('不可撤回');
    await expect(pushItem.getByTestId('worktree-undo-run')).toHaveCount(0);

    // 回到「bash 前」时，它之后的「git 前」已标成撤过；推送之前还能回的只剩「bash 前」，它要被挡下。
    await worktrees(page, 'previewUndoCheckpoint', { id: bashCheckpoint!.id });
    await expect
      .poll(
        async () =>
          (await readDebug(electronApp))?.worktreeStates?.at(-1)?.undoPreview?.blocked ?? false,
      )
      .toBe(true);
    await expect
      .poll(
        async () =>
          (await readDebug(electronApp))?.worktreeStates?.at(-1)?.undoPreview?.reason ?? '',
      )
      .toContain('远端提交已经发送');
    await page
      .getByRole('dialog', { name: '撤回中心' })
      .getByRole('button', { name: '关闭' })
      .click();
  } finally {
    await launched?.electronApp.close();
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  }
});
