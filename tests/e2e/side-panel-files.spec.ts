// 覆盖：apps/ui/src/components/side-panel plugins/projects/server plugins/chat/client
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { launchApp, prepareShot, setWindowWidth } from './helpers/appWindow';
import { currentSessionRow, sessionRow } from './helpers/chat';

/**
 * 右栏「文件」「审阅」（走查第 31 条）：一段对话绑上临时工作区（git 仓库，一份提交后再改一份、加一份），
 * 1440 宽右栏常驻：
 * - 没绑工作区的对话里两组都不画；绑上之后「文件」列出第一层，文件夹在前，.git 不进树，node_modules 灰着收着；
 * - 键盘在树上走：↓ 到文件夹，→ 展开、再 → 进孩子，Enter 打开预览；预览带行号，能关；
 * - 树上右键「添加到会话」：文件挂进输入框的附件条；预览里选两行右键「加评论」：输入框多一块带文件名和行号的引用；
 * - 审阅「未提交」列出改过、新加的文件和加减行数，点开看差异，红绿只在加删行上；
 * - 另一段对话绑一个不是 git 仓库的文件夹：审阅只说不是 git 仓库，不给「未提交」「相对分支」。
 * Linux 云端跑不了 Electron 窗口，这份照 Windows 写好，没跑过。
 */

type TestWindow = Window & {
  fengApp: Window['fengApp'] & {
    groupsCommand(payload: Record<string, unknown>): Promise<unknown>;
  };
};

const GROUP = 'g-files';
const SESSION = 's-files';
const PLAIN = 's-files-plain';
const BLANK = 's-files-blank';
const FAKE = { id: 'fake-member', label: '假成员（M5）' };

async function groups(page: Page, payload: Record<string, unknown>): Promise<void> {
  await page.evaluate(async (body) => {
    await (window as unknown as TestWindow).fengApp.groupsCommand(body);
  }, payload);
}

function git(cwd: string, args: string[]): void {
  execFileSync('git', args, { cwd, windowsHide: true, stdio: 'ignore' });
}

/** 一个真 git 仓库：提交过 README 和 src/a.ts，之后改了 a.ts、加了 notes.md；还有一个大依赖目录。 */
function seedRepo(dir: string): void {
  mkdirSync(join(dir, 'src'), { recursive: true });
  mkdirSync(join(dir, 'node_modules', 'pkg'), { recursive: true });
  writeFileSync(join(dir, '.gitignore'), 'node_modules/\n', 'utf8');
  writeFileSync(join(dir, 'README.md'), '# 示例\n', 'utf8');
  writeFileSync(join(dir, 'src', 'a.ts'), 'const a = 1;\nconst b = 2;\nconst c = 3;\n', 'utf8');
  writeFileSync(join(dir, 'node_modules', 'pkg', 'index.js'), 'module.exports = 1;\n', 'utf8');
  git(dir, ['init', '-q']);
  git(dir, ['-c', 'user.name=测试', '-c', 'user.email=t@example.com', 'add', '.']);
  git(dir, [
    '-c',
    'user.name=测试',
    '-c',
    'user.email=t@example.com',
    'commit',
    '-q',
    '-m',
    '起点',
  ]);
  writeFileSync(join(dir, 'src', 'a.ts'), 'const a = 1;\nconst b = 20;\nconst c = 3;\n', 'utf8');
  writeFileSync(join(dir, 'notes.md'), '一行\n两行\n', 'utf8');
}

test('右栏文件和审阅：绑了工作区才出现，树能用键盘走、预览、加进会话，未提交的改动看得到差异', async () => {
  test.setTimeout(240_000);
  const root = mkdtempSync(join(tmpdir(), 'pa-e2e-files-'));
  const repo = join(root, 'repo');
  const plain = join(root, 'plain');
  mkdirSync(repo, { recursive: true });
  mkdirSync(plain, { recursive: true });
  seedRepo(repo);
  writeFileSync(join(plain, 'todo.txt'), '只是一个文件夹\n', 'utf8');
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await setWindowWidth(electronApp, 1520);
    await prepareShot({ electronApp, page, theme: 'light', width: 1440 });
    await expect(page.locator('.app')).toHaveAttribute('data-layout', 'wide');
    const side = page.locator('.col-right');

    await groups(page, { op: 'createGroup', id: GROUP, name: '文件核对', members: [FAKE] });
    await groups(page, { op: 'createSession', id: SESSION, groupId: GROUP, appTitle: '有工作区' });
    await groups(page, { op: 'createSession', id: PLAIN, groupId: GROUP, appTitle: '普通文件夹' });
    await groups(page, { op: 'createSession', id: BLANK, groupId: GROUP, appTitle: '没工作区' });
    await groups(page, { op: 'setSessionWorkspaces', sessionId: SESSION, workspaces: [repo] });
    await groups(page, { op: 'setSessionWorkspaces', sessionId: PLAIN, workspaces: [plain] });
    // 左栏没有小组这一层：直接点会话行。
    // 没绑工作区：两组都不画。
    await sessionRow(page, '没工作区').click();
    await expect(currentSessionRow(page)).toContainText('没工作区');
    await expect(side.locator('section[data-kind="side-files"]')).toHaveCount(0);
    await expect(side.locator('section[data-kind="side-review"]')).toHaveCount(0);

    await sessionRow(page, '有工作区').click();
    await expect(currentSessionRow(page)).toContainText('有工作区');
    const files = side.locator('section[data-kind="side-files"]');
    const tree = files.getByRole('tree', { name: '工作区文件' });
    await expect(tree).toBeVisible();
    const items = tree.getByRole('treeitem');
    // 文件夹在前、按名字；.git 不进树；依赖目录灰着、收着。
    await expect(items.first()).toHaveAttribute('aria-label', /^node_modules，文件夹/);
    await expect(tree.locator('[data-ignored="true"]').first()).toBeVisible();
    await expect(tree.getByRole('treeitem', { name: /^\.git，/ })).toHaveCount(0);
    await expect(tree.getByRole('treeitem', { name: /^\.gitignore/ })).toBeVisible();
    await expect(tree.getByRole('treeitem', { name: /^src，文件夹/ })).toHaveAttribute(
      'aria-expanded',
      'false',
    );

    // 键盘：焦点进树时落在第一项（node_modules），↓ 到 src，→ 展开，→ 进 a.ts，Enter 打开预览。
    await tree.focus();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowRight');
    await expect(tree.getByRole('treeitem', { name: /^src，文件夹/ })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    await expect(tree.getByRole('treeitem', { name: /^a\.ts/ })).toBeVisible();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Enter');
    const preview = files.locator('section[data-kind="side-preview"]');
    await expect(preview).toBeVisible();
    const lines = preview.getByRole('listbox', { name: 'src/a.ts 的内容' });
    await expect(lines.getByRole('option')).toHaveCount(3);
    await expect(lines.getByRole('option').nth(1)).toHaveAttribute(
      'aria-label',
      '第 2 行：const b = 20;',
    );

    // 预览里选两行，右键「加评论」：输入框多一块引用，写着文件和行号。
    await lines.getByRole('option').nth(0).click();
    await lines
      .getByRole('option')
      .nth(1)
      .click({ modifiers: ['Shift'] });
    await lines.getByRole('option').nth(1).click({ button: 'right' });
    await page.getByRole('menuitem', { name: '加评论' }).click();
    const quotes = page.locator('[data-kind="composer-quotes"]');
    await expect(quotes).toContainText('src/a.ts 第 1–2 行');

    // 树上右键 README.md「添加到会话」：挂进附件条。
    await tree.getByRole('treeitem', { name: /^README\.md/ }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: '添加到会话' }).click();
    await expect(page.locator('[data-kind="attachment-chips"]')).toContainText('README.md');

    // 预览能关。
    await preview.getByRole('button', { name: '关闭预览' }).click();
    await expect(preview).toHaveCount(0);

    // 审阅：没有上一轮的改动，先看「未提交」：改过的 a.ts 加 1 删 1，新文件 notes.md。
    const review = side.locator('section[data-kind="side-review"]');
    await expect(review.getByRole('button', { name: '未提交' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    const changed = review.getByRole('button', { name: 'src/a.ts，改过，加 1 行，删 1 行' });
    await expect(changed).toBeVisible();
    await expect(review.getByRole('button', { name: /^notes\.md，新文件/ })).toBeVisible();
    await changed.click();
    const diff = review.getByRole('listbox', { name: 'src/a.ts 的改动' });
    await expect(diff.locator('[data-kind="added"]')).toHaveCount(1);
    await expect(diff.locator('[data-kind="removed"]')).toHaveCount(1);
    await expect(diff.locator('[data-kind="added"]')).toContainText('const b = 20;');

    // 不是 git 仓库的工作区：审阅只说一句，不给 git 那两种。
    await sessionRow(page, '普通文件夹').click();
    await expect(currentSessionRow(page)).toContainText('普通文件夹');
    const plainReview = side.locator('section[data-kind="side-review"]');
    await expect(plainReview).toContainText('这个工作区不是 git 仓库');
    await expect(plainReview.getByRole('button', { name: '未提交' })).toHaveCount(0);
    await expect(
      side.locator('section[data-kind="side-files"]').getByRole('treeitem', { name: /^todo\.txt/ }),
    ).toBeVisible();
  } finally {
    await electronApp.close();
    rmSync(root, { recursive: true, force: true });
  }
});
