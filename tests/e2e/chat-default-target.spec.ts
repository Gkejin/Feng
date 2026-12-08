// 覆盖：plugins/chat/client/ui apps/ui/src/components/settings
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { launchApp, prepareShot, themeLabel, THEMES } from './helpers/appWindow';
import { groups } from './helpers/chat';

/**
 * 帮手小组里说话没 @ 谁时交给谁（t1015）：输入框下写清这句发给谁、点「改」跳到设置「分工规则」那一行、
 * 改了默认那边框下跟着换名字。全程只用 M5 假成员，不启动真的 Claude Code、Codex。
 */

const CONNECTED = '.statusbar[data-connection="已连接"]';
/** 端到端自建的小组里放一个假成员：输入框才有人可发。 */
const FAKE = { id: 'fake', label: '假成员（M5）' };
/** 设置「分工规则」第一行：没点名时发给谁。 */
const TARGET_ROW = '[data-settings-key="dispatch.chatDefaultTarget"]';
const SHOT_WIDTH = 1440;
/** 截图交回主会话判：放系统临时目录，不往仓库里堆图。 */
const SHOT_DIR = join(tmpdir(), '风派活', '截图-没点名');
/** 排队条与不在岗点名的截图：同样放系统临时目录，交回里给人看路径。 */
const SHOT_DIR_QUEUE = join(tmpdir(), '风派活', '截图-排队条');
/** 派活配置里写着不在岗的成员：点名它时框下说清没人接。 */
const OFF_DUTY = { id: 'marvis', label: 'Marvis' };

/** 输入框下那行字：没点名时发给谁，后面跟着「改」。 */
function hintOf(page: Page): Locator {
  return page.locator('#composer-hint');
}

/**
 * 连跑多个用例时全局快捷键可能被上一个实例占住，界面会多一条「快捷键被占用」提示条，
 * 贴在状态栏上方、正好压住输入框区的按钮：点「关上」收掉再点，别让它挡点击。
 */
async function dismissShortcutNotice(page: Page): Promise<void> {
  const notice = page.locator('.app-shortcut-notice');
  if ((await notice.count()) === 0) return;
  await notice.getByRole('button', { name: '关上' }).click();
  await expect(notice).toHaveCount(0);
}

async function seed(page: Page): Promise<void> {
  await expect(page.locator(CONNECTED)).toBeVisible();
  await groups(page, {
    op: 'createGroup',
    id: 'g-default-target',
    name: '没点名测试群',
    members: [FAKE],
  });
  // 当前群是自动建的「主对话」，新建的群要切过去才看得到。
  await groups(page, { op: 'switchGroup', groupId: 'g-default-target' });
  await groups(page, {
    op: 'createSession',
    id: 's-default-target',
    groupId: 'g-default-target',
    appTitle: '没点名测试对话',
  });
  await expect(page.getByRole('heading', { name: '没点名测试群' })).toBeVisible();
}

/** 按几块的范围截一张（外扩一点，别把行切掉）；返回图内容好比对浅深两档。 */
async function shotAround(page: Page, parts: readonly Locator[], file: string): Promise<Buffer> {
  const boxes = (await Promise.all(parts.map((part) => part.boundingBox()))).filter(
    (box): box is NonNullable<typeof box> => box !== null,
  );
  expect(boxes.length).toBe(parts.length);
  const pad = 16;
  const viewport = page.viewportSize() ?? { width: SHOT_WIDTH, height: 800 };
  const x = Math.max(0, Math.min(...boxes.map((box) => box.x)) - pad);
  const y = Math.max(0, Math.min(...boxes.map((box) => box.y)) - pad);
  const width = Math.min(
    viewport.width - x,
    Math.max(...boxes.map((box) => box.x + box.width)) - x + pad,
  );
  const height = Math.min(
    viewport.height - y,
    Math.max(...boxes.map((box) => box.y + box.height)) - y + pad,
  );
  expect(width).toBeGreaterThan(0);
  expect(height).toBeGreaterThan(0);
  return page.screenshot({ path: file, clip: { x, y, width, height }, animations: 'disabled' });
}

/** 本用例自己建的临时配置目录统一送回收站，不永久删除。 */
function recycleDir(dir: string): void {
  const escaped = dir.replace(/'/g, "''");
  const script = [
    'Add-Type -AssemblyName Microsoft.VisualBasic',
    `if (Test-Path -LiteralPath '${escaped}' -PathType Container) {`,
    `  [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory('${escaped}', [Microsoft.VisualBasic.FileIO.UIOption]::OnlyErrorDialogs, [Microsoft.VisualBasic.FileIO.RecycleOption]::SendToRecycleBin)`,
    '}',
  ].join('\n');
  execFileSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
      Buffer.from(script, 'utf16le').toString('base64'),
    ],
    { stdio: 'ignore' },
  );
}

test('输入框下写清没点名时发给谁，点「改」跳到设置那一行，改了默认框下跟着换名字', async () => {
  test.setTimeout(240_000);
  const { electronApp, page } = await launchApp();
  try {
    await seed(page);
    const composer = page.getByRole('textbox', { name: '消息输入框' });
    const dialog = page.getByRole('dialog', { name: '设置' });
    const row = page.locator(TARGET_ROW);
    const select = page.locator('#dispatch-chat-default');

    // 打一句话：框下写清这句交给谁，带「改」
    await composer.fill('你好');
    await expect(hintOf(page)).toContainText('没点名，发给 风');
    await expect(hintOf(page).getByRole('button', { name: '改' })).toBeVisible();

    // 清空后这句就不写了
    await composer.fill('');
    await expect(hintOf(page)).toHaveCount(0);

    // @ 了谁就不写：挑一个在岗成员放进框里
    await composer.fill('@');
    await expect(page.getByRole('listbox', { name: '点名谁' })).toBeVisible();
    await composer.press('Enter');
    await expect(composer).toHaveValue(/^@\S+ $/u);
    await expect(hintOf(page)).toHaveCount(0);

    // 再打字、不 @ 时点「改」：设置打开，分工规则第一行「没点名时发给」在视口里
    await composer.fill('你好');
    await hintOf(page).getByRole('button', { name: '改' }).click();
    await expect(dialog).toBeVisible();
    await expect(row).toBeInViewport();
    const firstRow = page.locator('[data-group="分工规则"] > .settings-group-row').first();
    await expect(firstRow).toHaveAttribute('data-settings-key', 'dispatch.chatDefaultTarget');
    await expect(row.locator('.settings-field-label')).toHaveText('没点名时发给');
    await expect(select).toHaveValue('feng');

    // 改成另一个开着的成员：当场存上，回到对话框下换成新名字
    await select.selectOption('marvis');
    await expect(select).toHaveValue('marvis');
    // 存的时候下拉先禁用，等它又能点说明这一趟存完了
    await expect(select).toBeEnabled();
    await expect(row.locator('.settings-field-error')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(hintOf(page)).toContainText('没点名，发给 Marvis');

    // 改回风
    await hintOf(page).getByRole('button', { name: '改' }).click();
    await expect(dialog).toBeVisible();
    await expect(row).toBeInViewport();
    await expect(select).toHaveValue('marvis');
    await select.selectOption('feng');
    await expect(select).toHaveValue('feng');
    await expect(select).toBeEnabled();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(hintOf(page)).toContainText('没点名，发给 风');

    // 浅深各两张：设置「分工规则」第一行、输入框下「没点名，发给 风 改」
    mkdirSync(SHOT_DIR, { recursive: true });
    const groupTitle = page.locator('[data-group="分工规则"] > .settings-group-title');
    const shots = new Map<string, Buffer>();
    for (const theme of THEMES) {
      const label = themeLabel(theme);
      await prepareShot({ electronApp, page, theme, width: SHOT_WIDTH });
      await hintOf(page).getByRole('button', { name: '改' }).click();
      await expect(dialog).toBeVisible();
      await expect(row).toBeInViewport();
      await expect(select).toHaveValue('feng');
      shots.set(
        '设置' + theme,
        await shotAround(
          page,
          [groupTitle, row],
          join(SHOT_DIR, '设置分工规则-' + label + '-' + SHOT_WIDTH + '.png'),
        ),
      );
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
      await expect(hintOf(page)).toContainText('没点名，发给 风');
      shots.set(
        '框下' + theme,
        await shotAround(
          page,
          [page.locator('.composer')],
          join(SHOT_DIR, '没点名发给风-' + label + '-' + SHOT_WIDTH + '.png'),
        ),
      );
      console.log('[截图] ' + join(SHOT_DIR, '设置分工规则-' + label + '-' + SHOT_WIDTH + '.png'));
      console.log('[截图] ' + join(SHOT_DIR, '没点名发给风-' + label + '-' + SHOT_WIDTH + '.png'));
    }
    // 浅深两档拍出来得不一样，不然截错了主题
    expect(shots.get('设置light')?.equals(shots.get('设置dark') ?? Buffer.alloc(0))).toBe(false);
    expect(shots.get('框下light')?.equals(shots.get('框下dark') ?? Buffer.alloc(0))).toBe(false);
  } finally {
    await electronApp.close();
  }
});

test('没成员回话时不出现排队条', async () => {
  test.setTimeout(240_000);
  const { electronApp, page } = await launchApp();
  try {
    await seed(page);
    const composer = page.getByRole('textbox', { name: '消息输入框' });
    const queue = page.locator('[data-kind="queue"]');

    // 没成员在回话：一条也没排着，排队条不出现
    await expect(queue).toHaveCount(0);

    // 打一句话也只直接发，不排队：排队条还是不出现
    await composer.fill('没成员回话时发一句');
    await expect(queue).toHaveCount(0);

    // 浅深各一张：1440 宽，输入框上方没有排队条
    mkdirSync(SHOT_DIR_QUEUE, { recursive: true });
    for (const theme of THEMES) {
      const label = themeLabel(theme);
      await prepareShot({ electronApp, page, theme, width: SHOT_WIDTH });
      await expect(queue).toHaveCount(0);
      const shotPath = join(
        SHOT_DIR_QUEUE,
        '没成员回话-不出现排队条-' + label + '-' + SHOT_WIDTH + '.png',
      );
      await shotAround(page, [page.locator('.composer')], shotPath);
      console.log('[截图] ' + shotPath);
    }
  } finally {
    await electronApp.close();
  }
});

test('点名不在岗成员时框下说清没人接，带去分工规则，不提示成员还在回话', async () => {
  test.setTimeout(240_000);
  const root = mkdtempSync(join(tmpdir(), 'chat-offduty-'));
  const file = join(root, '派活配置.json');
  writeFileSync(
    file,
    JSON.stringify({
      说明: '不在岗点名测试配置：Marvis 不在岗',
      成员注册表: { 在岗: { feng: true, marvis: false } },
    }),
    'utf8',
  );
  let app: Awaited<ReturnType<typeof launchApp>>['electronApp'] | undefined;
  try {
    const launched = await launchApp({ env: { FENG_DISPATCH_CONFIG: file } });
    app = launched.electronApp;
    const { page } = launched;
    await expect(page.locator(CONNECTED)).toBeVisible();
    await groups(page, {
      op: 'createGroup',
      id: 'g-offduty',
      name: '不在岗点名群',
      members: [FAKE, OFF_DUTY],
    });
    await groups(page, { op: 'switchGroup', groupId: 'g-offduty' });
    await groups(page, {
      op: 'createSession',
      id: 's-offduty',
      groupId: 'g-offduty',
      appTitle: '不在岗点名对话',
    });
    await expect(page.getByRole('heading', { name: '不在岗点名群' })).toBeVisible();

    const composer = page.getByRole('textbox', { name: '消息输入框' });
    const dialog = page.getByRole('dialog', { name: '设置' });

    // 点名不在岗成员：框下写清没人接，带去分工规则，不提示「成员还在回话」
    await composer.fill('@Marvis');
    await expect(hintOf(page)).toContainText('@Marvis 不在岗，发出去没人接');
    await expect(hintOf(page).getByRole('button', { name: '去分工规则' })).toBeVisible();
    await expect(hintOf(page)).not.toContainText('成员还在回话');

    // 点「去分工规则」：设置打开，分工规则那一行在视口里
    await dismissShortcutNotice(page);
    await hintOf(page).getByRole('button', { name: '去分工规则' }).click();
    await expect(dialog).toBeVisible();
    const rulesRow = page.locator('[data-settings-key="dispatch.rules"]');
    await expect(rulesRow).toBeInViewport();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();

    // 浅深各一张：1440 宽，输入框下「@Marvis 不在岗，发出去没人接 去分工规则」
    mkdirSync(SHOT_DIR_QUEUE, { recursive: true });
    for (const theme of THEMES) {
      const label = themeLabel(theme);
      await prepareShot({ electronApp: launched.electronApp, page, theme, width: SHOT_WIDTH });
      // 关掉点名浮层再拍：只留框下这句
      await composer.press('Escape');
      await expect(hintOf(page)).toContainText('@Marvis 不在岗，发出去没人接');
      const shotPath = join(
        SHOT_DIR_QUEUE,
        '不在岗点名-没人接-' + label + '-' + SHOT_WIDTH + '.png',
      );
      await shotAround(page, [page.locator('.composer')], shotPath);
      console.log('[截图] ' + shotPath);
    }
  } finally {
    if (app) await app.close();
    recycleDir(root);
  }
});
