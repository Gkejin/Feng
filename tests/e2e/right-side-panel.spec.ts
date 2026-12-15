// 覆盖：apps/ui/src/components/side-panel plugins/task-board/client plugins/worktrees plugins/acp-driver
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { launchApp, prepareShot, setWindowWidth } from './helpers/appWindow';

import type * as StoreApi from '@feng/store';

const require = createRequire(import.meta.url);
const { openStore, createTaskCenterStore } = require('@feng/store') as typeof StoreApi;

/**
 * 右栏三组（测试计划合套 A）：1440 宽右栏常驻，一次验完「工作环境」「改动文件」「生成文件」。
 * - 工作环境：假成员真回一句话，驱动报上它的文件夹、模型和权限档（假成员按环境变量报 acceptEdits 和模型名）；
 *   另开一段空白对话来回切，不串。
 * - 改动文件：往界面推一份 worktrees/state（两条本段对话可撤回、一条已合并、一条别的对话），
 *   点一行开撤回中心；再推一次「撤回了」的结果，那行灰着留痕后消失、计数跟着变。
 * - 生成文件：隔离库里先放一件待验收的真任务和一份真文件，点开走外壳校验、调起系统打开（换成记下调用）；
 *   再往任务中心推一份状态（一件带 2 份产物、一件已作废也带产物），再推一份 9 份产物的看截断。
 */

type TestWindow = Window & {
  fengApp: Window['fengApp'] & {
    groupsCommand(payload: Record<string, unknown>): Promise<unknown>;
  };
};

const GROUP = 'g-side';
const MODEL = 'fake-model-side';
const migrationsDir = fileURLToPath(new URL('../../packages/store/migrations', import.meta.url));

/** 设置库里放一件待验收的任务，交付里带一份工作目录里真有的文件：后端认得它，点开能走真校验。 */
function seedRealOutput(dataDir: string, repoDir: string): void {
  mkdirSync(join(repoDir, 'out'), { recursive: true });
  writeFileSync(join(repoDir, 'out', '真产物.md'), '# 真产物\n', 'utf8');
  const now = Date.now();
  const store = openStore(join(dataDir, 'settings.db'), migrationsDir);
  const result = createTaskCenterStore(store).save(
    [
      {
        id: 't-real-out',
        title: '真交付的那件',
        goal: '右栏点开存在的生成文件',
        status: 'submitted',
        repoPath: repoDir,
        writeScope: ['out'],
        createdAt: now,
        updatedAt: now,
        submission: {
          summary: '产物在 out 下',
          changedFiles: [],
          artifacts: [{ path: 'out/真产物.md', description: '真产物' }],
        },
      },
    ],
    null,
  );
  store.close();
  if (!result.ok) throw new Error(`任务没写进设置库：${result.conflicts.join('、')}`);
}
const SESSION = 's-side';
const BLANK = 's-side-blank';
const FAKE = { id: 'fake-member', label: '假成员（M5）' };

async function groups(page: Page, payload: Record<string, unknown>): Promise<void> {
  await page.evaluate(async (body) => {
    await (window as unknown as TestWindow).fengApp.groupsCommand(body);
  }, payload);
}

/** 往界面推一条插件事件，走的是外壳转给界面的同一条通道。 */
async function pushPluginEvent(
  electronApp: ElectronApplication,
  event: Record<string, unknown>,
): Promise<void> {
  await electronApp.evaluate(({ BrowserWindow }, payload) => {
    BrowserWindow.getAllWindows()[0]?.webContents.send('host:plugin-event', payload);
  }, event);
}

function change(
  id: string,
  label: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id,
    worktreeId: 'wt-side',
    taskId: 't-side',
    memberId: FAKE.id,
    path: `D:/tmp/wt-side/${id}.md`,
    relativePath: `${id}.md`,
    conversationId: SESSION,
    label,
    kind: 'overwrite',
    risk: 'danger',
    state: 'available',
    reason: '',
    impact: '',
    beforePreview: '',
    afterPreview: '',
    createdAt: Date.now(),
    deadline: Date.now() + 3_600_000,
    undoneAt: null,
    ...extra,
  };
}

function task(
  id: string,
  title: string,
  status: string,
  artifacts: readonly { path: string; description: string }[],
  updatedAt: number,
): Record<string, unknown> {
  return {
    id,
    title,
    status,
    groupId: GROUP,
    memberIds: [FAKE.id],
    memberId: FAKE.id,
    sessionIds: [SESSION],
    createdAt: updatedAt,
    updatedAt,
    // 产物挂在交付里：任务中心状态 center.tasks[].submission.artifacts。
    submission: { summary: '', artifacts },
  };
}

async function seedBoard(page: Page, tasks: readonly Record<string, unknown>[]): Promise<void> {
  await page.evaluate(
    (detail) => {
      window.dispatchEvent(new CustomEvent('task-board-test-state', { detail }));
    },
    { center: { tasks } },
  );
}

test('右栏工作环境、改动文件、生成文件：按当前对话列、点得开、作废和别的对话不混进来', async () => {
  test.setTimeout(240_000);
  // 自己建的数据目录：启动前往设置库里放真任务；收尾时删掉。
  const root = mkdtempSync(join(tmpdir(), 'pa-e2e-side-'));
  const dataDir = join(root, 'data');
  const repoDir = join(root, 'repo');
  mkdirSync(dataDir, { recursive: true });
  seedRealOutput(dataDir, repoDir);
  const { electronApp, page } = await launchApp({
    useTempDataDir: false,
    env: {
      FENG_DATA_DIR: dataDir,
      FAKE_AGENT_MODEL: MODEL,
      FAKE_AGENT_PERMISSION_MODE: 'acceptEdits',
    },
  });
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await setWindowWidth(electronApp, 1520);
    await prepareShot({ electronApp, page, theme: 'light', width: 1440 });
    await expect(page.locator('.app')).toHaveAttribute('data-layout', 'wide');
    const side = page.locator('.col-right');

    await groups(page, { op: 'createGroup', id: GROUP, name: '右栏核对', members: [FAKE] });
    await groups(page, { op: 'createSession', id: SESSION, groupId: GROUP, appTitle: '有回话' });
    await groups(page, { op: 'createSession', id: BLANK, groupId: GROUP, appTitle: '空白对话' });

    // 新建的小组折着：先点开它，里面的两段对话才列出来。
    await page.getByRole('button', { name: /^右栏核对/ }).click();
    // 工作环境：空白对话里整组不画（走查第 93 条：没内容的块不显示，不写「为什么空」）；
    // 有回话的对话里成员一块，文件夹缩写、悬停是完整路径，权限不露英文原值。
    await page.getByRole('button', { name: /^空白对话/ }).click();
    const env = side.locator('section[data-kind="side-env"]');
    await expect(env).toHaveCount(0);
    await expect(side.locator('section[data-kind="side-context"]')).toHaveCount(0);
    // 定时任务不属于哪段对话，不在对话右栏（走查第 83、93 条）。
    await expect(side.locator('[data-kind="side-schedules"]')).toHaveCount(0);
    await page.getByRole('button', { name: /^有回话/ }).click();
    await groups(page, { op: 'send', sessionId: SESSION, memberIds: [FAKE.id], text: '你好' });
    const card = env.locator(`.side-env[data-member="${FAKE.id}"]`);
    await expect(card).toBeVisible({ timeout: 30_000 });
    await expect(card).toContainText(FAKE.label);
    const folder = card.locator('.side-env-row', { hasText: '文件夹' }).locator('dd');
    const full = (await folder.getAttribute('title')) ?? '';
    expect(full).not.toBe('');
    const shown = (await folder.textContent()) ?? '';
    const tail = full.replace(/\\/g, '/').split('/').filter(Boolean).slice(-2).join('/');
    expect(shown.endsWith(tail)).toBe(true);
    const permission = card.locator('.side-env-row', { hasText: '权限' }).locator('dd');
    await expect(permission).not.toHaveText('');
    await expect(permission).not.toHaveText(/^(auto|ask|acceptEdits|default|plan)$/);
    await expect(permission).toHaveText('自动改文件，跑命令还问');
    await expect(card.locator('.side-env-row', { hasText: '模型' }).locator('dd')).toHaveText(
      MODEL,
    );
    // 切到空白对话再切回来：不串对话。
    await page.getByRole('button', { name: /^空白对话/ }).click();
    await expect(env).toHaveCount(0);
    // 这段对话没有改动文件：整组不画，不留标题和空状态占地方。
    await expect(side.locator('section[data-kind="side-changes"]')).toHaveCount(0);
    await page.getByRole('button', { name: /^有回话/ }).click();
    await expect(card).toBeVisible();

    // 改动文件：只列本段对话、可撤回的两条，新的在前，带增删行数；已合并、别的对话的不出现。
    const older = change('c-older', '改 docs/旧.md', {
      added: 3,
      removed: 1,
      createdAt: Date.now() - 60_000,
    });
    const newer = change('c-newer', '新建 docs/新.md', { kind: 'create', added: 12, removed: 0 });
    const merged = change('c-merged', '改 docs/已合并.md', {
      state: 'merged',
      added: 1,
      removed: 1,
    });
    const other = change('c-other', '改 docs/别处.md', {
      conversationId: 's-other',
      added: 2,
      removed: 2,
    });
    await pushPluginEvent(electronApp, {
      type: 'worktrees/state',
      pluginId: 'worktrees',
      state: {
        rows: [],
        op: 'undoHistory',
        errors: [],
        undoHistory: [older, newer, merged, other],
      },
    });
    const changes = side.locator('section[data-kind="side-changes"]');
    const changeRows = changes.locator('button.side-change');
    await expect(changeRows).toHaveCount(2);
    await expect(changes.locator('.side-head')).toContainText('2');
    await expect(changeRows.nth(0)).toContainText('新建 docs/新.md');
    await expect(changeRows.nth(1)).toContainText('改 docs/旧.md');
    await expect(changes.getByLabel('加 3 行，删 1 行', { exact: true })).toBeVisible();
    await expect(changes).not.toContainText('已合并');
    await expect(changes).not.toContainText('别处');
    // 点一行开撤回中心
    await changeRows.nth(1).click();
    await expect(page.getByTestId('undo-center')).toBeVisible();
    await page
      .getByRole('dialog', { name: '撤回中心' })
      .getByRole('button', { name: '关闭' })
      .click();
    await expect(page.getByTestId('undo-center')).toBeHidden();
    // 撤回成功的结果到了：那行灰着写「已撤回」，计数减一，过一会儿灰行消失。
    await pushPluginEvent(electronApp, {
      type: 'worktrees/state',
      pluginId: 'worktrees',
      state: {
        rows: [],
        op: 'undo',
        errors: [],
        undoHistory: [{ ...older, state: 'undone', undoneAt: Date.now() }, newer, merged, other],
        undoResult: {
          resultId: 'r-side-1',
          kind: 'done',
          entryId: 'c-older',
          relativePath: 'c-older.md',
          reason: '',
        },
      },
    });
    await expect(changes.locator('li[data-state="undone"]')).toContainText('改 docs/旧.md：已撤回');
    await expect(changeRows).toHaveCount(1);
    await expect(changes.locator('.side-head')).toContainText('1');
    await expect(changes.locator('li[data-state="undone"]')).toHaveCount(0, { timeout: 10_000 });

    // 生成文件：先点后端认得的那件真产物，外壳校验过后调起系统打开（换成记下调用，不真开窗口）。
    await electronApp.evaluate(({ shell }) => {
      const opened: string[] = [];
      (globalThis as unknown as { __opened: string[] }).__opened = opened;
      shell.openPath = (path: string) => {
        opened.push(path);
        return Promise.resolve('');
      };
    });
    const realOutputs = side.locator('section[data-kind="side-outputs"]');
    const realRow = realOutputs.locator('button.side-change', { hasText: '真产物.md' });
    await expect(realRow).toBeVisible({ timeout: 30_000 });
    await realRow.click();
    await expect
      .poll(() =>
        electronApp.evaluate(() => (globalThis as unknown as { __opened: string[] }).__opened),
      )
      .toEqual([expect.stringMatching(/[\\/]repo[\\/]out[\\/]真产物\.md$/)]);
    await expect(realOutputs.getByRole('status')).toHaveCount(0);

    // 生成文件：作废那件的产物不出现；角标是总数；悬停写相对路径和说明；打不开的那行下面原地说原因。
    const now = Date.now();
    const outTasks = [
      task(
        't-out',
        '整理导航文档',
        'done',
        [
          { path: 'docs/导航.md', description: '导航整理稿' },
          { path: 'docs/不存在.md', description: '已经被删掉的那份' },
        ],
        now,
      ),
      task('t-cancel', '作废的那件', 'cancelled', [{ path: 'docs/作废.md', description: '' }], now),
    ];
    await seedBoard(page, outTasks);
    const outputs = side.locator('section[data-kind="side-outputs"]');
    const outputRows = outputs.locator('button.side-change');
    await expect(outputRows).toHaveCount(2);
    await expect(outputs.locator('.side-head')).toContainText('2');
    await side.screenshot({ path: test.info().outputPath('右栏-1440.png') });
    await expect(outputs).not.toContainText('作废.md');
    await expect(outputRows.nth(0)).toContainText('导航.md');
    await expect(outputRows.nth(0)).toContainText('整理导航文档');
    await expect(outputRows.nth(0)).toHaveAttribute('title', 'docs/导航.md\n导航整理稿');
    await outputRows.nth(1).click();
    // 打开的回执连着任务中心的真状态一起发回来，会把上面推进去的测试任务冲掉：回执到了再推一次，
    // 那行下面的原因还在（原因记在组件里，按行认）。
    await expect
      .poll(
        async () => {
          await seedBoard(page, outTasks);
          return outputs.getByRole('status').count();
        },
        { intervals: [1_000], timeout: 40_000 },
      )
      .toBeGreaterThan(0);
    await expect(outputs.getByRole('status')).toContainText('没能打开：');
    // 超过 8 份：只列 8 份，底下说还有几份在哪。
    await seedBoard(page, [
      task(
        't-many',
        '一次交了很多份',
        'done',
        Array.from({ length: 11 }, (_, index) => ({
          path: `out/第${index + 1}份.md`,
          description: '',
        })),
        now,
      ),
    ]);
    await expect(outputRows).toHaveCount(8);
    await expect(outputs).toContainText('另有 3 份，在任务中心各项任务的「详细要求和改动」里');
  } finally {
    await electronApp.close();
    // 测试自建的临时目录收尾时删掉。
    rmSync(root, { recursive: true, force: true });
  }
});
