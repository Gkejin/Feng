// 覆盖：plugins/chat
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { launchApp, prepareShot, THEMES } from './helpers/appWindow';
import { expectComposerButtonsReachable } from './helpers/notices';

type TestWindow = Window & {
  fengApp: Window['fengApp'] & {
    groupsCommand(payload: Record<string, unknown>): Promise<unknown>;
  };
};

const CONNECTED = '.statusbar[data-connection="已连接"]';
/** 在册成员里的一行：注册表报来的，这个群没拉它也要列出来。 */
const REGISTERED = 'Claude Code';
/** 只有这个群里有、在册名单里没有的成员：接在在册成员后面。 */
const GUEST = { id: 'guest', label: '临时帮手' };
const FAKE = { id: 'fake', label: '假成员（M5）' };
/** 派活配置里写着不在岗：名单里灰着、上下键跳过。 */
const OFF_DUTY = { id: 'marvis', label: 'Marvis' };
/** 一屏最多列这么多个成员，再多接着打字缩小范围（MentionList 的 SHOWN）。 */
const SHOWN = 8;
const SHOT_WIDTH = 1440;

function config(): string {
  return JSON.stringify({
    说明: '打字 @ 名单测试配置：Marvis 不在岗',
    成员注册表: { 在岗: { feng: true, marvis: false } },
  });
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

async function groups(page: Page, payload: Record<string, unknown>): Promise<void> {
  await page.evaluate(async (body) => {
    await (window as unknown as TestWindow).fengApp.groupsCommand(body);
  }, payload);
}

/**
 * 名单里每行的名字：印章是 aria-hidden，读名字时去掉；不在岗的「不在岗」字样也去掉，
 * 只看成员叫什么。最后一行名字就是「所有人」，右边不再挂「@所有人」。
 */
async function labels(scope: Locator): Promise<readonly string[]> {
  return scope.evaluateAll((nodes) =>
    nodes.map((node) => {
      const clone = node.cloneNode(true) as HTMLElement;
      for (const gone of clone.querySelectorAll('[aria-hidden="true"], .mention-duty')) {
        gone.remove();
      }
      return (clone.textContent ?? '').trim();
    }),
  );
}

async function seed(page: Page): Promise<void> {
  await expect(page.locator(CONNECTED)).toBeVisible();
  await groups(page, {
    op: 'createGroup',
    id: 'g-mention',
    name: '点名测试群',
    members: [FAKE, OFF_DUTY, GUEST],
  });
  // 当前群是自动建的「主对话」，新建的群要切过去才看得到。
  await groups(page, { op: 'switchGroup', groupId: 'g-mention' });
  await groups(page, {
    op: 'createSession',
    id: 's-mention',
    groupId: 'g-mention',
    appTitle: '点名测试对话',
  });
  // 没有小组这一层：页头写正看着的会话（切过去后跟随群里这条），不写群名。
  await expect(page.getByRole('heading', { name: '点名测试对话', level: 2 })).toBeVisible();
}

test('打字 @ 弹菜单：按字筛、上下键挑、左右换类、回车放进框里、Esc 关掉，@ 按钮弹同一份', async () => {
  test.setTimeout(240_000);
  const root = mkdtempSync(join(tmpdir(), 'chat-mention-'));
  const file = join(root, '派活配置.json');
  writeFileSync(file, config(), 'utf8');
  // 截图放系统临时目录，交回里给人看路径；不往仓库里堆图。
  const shotDir = mkdtempSync(join(tmpdir(), 'feng-mention-shots-'));
  let app: Awaited<ReturnType<typeof launchApp>>['electronApp'] | undefined;
  try {
    const launched = await launchApp({ env: { FENG_DISPATCH_CONFIG: file } });
    app = launched.electronApp;
    const { page } = launched;
    await seed(page);
    const composer = page.getByRole('textbox', { name: '消息输入框' });
    const options = page.getByRole('listbox', { name: '点名谁' });
    const rows = page.locator('.mention-options .mention-item');
    const offDuty = page.locator('.mention-options .mention-item.is-off-duty');

    // 打 @ 弹名单：在册成员加小组成员，「所有人」列在最后
    await composer.fill('@');
    await expect(options).toBeVisible();
    const listed = await labels(rows);
    expect(listed).toContain(REGISTERED);
    expect(listed).toContain(OFF_DUTY.label);
    expect(listed.at(-1)).toBe('所有人');
    // 叫法和插进框里的 @所有人 是同一个，右边不再标「@所有人」
    await expect(rows.locator('.mention-id')).toHaveCount(0);
    await expect(offDuty).toHaveCount(1);
    await expect(offDuty).toContainText(OFF_DUTY.label);
    await expect(offDuty).toHaveAttribute('aria-disabled', 'true');

    // 接着打字只剩对得上的：只有这个群里有的成员也筛得出来
    await composer.fill('@临时');
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText(GUEST.label);
    await composer.fill('@claudecode');
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText(REGISTERED);
    await expect(offDuty).toHaveCount(0);

    // ↓ 再回车：把挑中的那行插进框里，后面补一个空格，话没发出去
    await expect(rows.first()).toHaveAttribute('aria-selected', 'true');
    await composer.press('ArrowDown');
    await expect(page.locator('.mention-options .mention-item[aria-selected="true"]')).toHaveCount(
      1,
    );
    await composer.press('Enter');
    await expect(composer).toHaveValue('@ClaudeCode ');
    await expect(options).toBeHidden();
    // 一条消息都没有：回车只把它放进框里，没发出去
    await expect(page.locator('.flow-empty')).toBeVisible();

    // Esc 关掉
    await composer.fill('@cl');
    await expect(options).toBeVisible();
    await composer.press('Escape');
    await expect(options).toBeHidden();

    // 邮箱里的 @ 不弹
    await composer.fill('a@b');
    await expect(options).toBeHidden();

    // @ 按钮就是在光标处打一个「@」：弹的是同一份菜单、同一份名单
    await composer.fill('@');
    await expect(options).toBeVisible();
    const typedMembers = (await labels(rows)).filter((label) => label !== '所有人');
    await composer.press('Escape');
    await composer.fill('');
    await expectComposerButtonsReachable(page);
    await page.getByRole('button', { name: '@ 成员、会话、文件' }).click();
    await expect(composer).toHaveValue('@');
    await expect(options).toBeVisible();
    const menuMembers = (await labels(rows)).filter((label) => label !== '所有人');
    expect(menuMembers).toEqual(typedMembers);
    expect(typedMembers.length).toBeLessThanOrEqual(SHOWN);
    await expect(offDuty).toHaveCount(1);

    // ←→ 换类：成员、会话、文件；文件一类里是「文件」「文件夹」两行
    await composer.press('ArrowRight');
    await expect(page.getByRole('listbox', { name: '引用哪个会话' })).toBeVisible();
    await composer.press('ArrowRight');
    const files = page.getByRole('listbox', { name: '附上什么' });
    await expect(files).toBeVisible();
    await expect(files.getByRole('option')).toHaveText([/文件/, /文件夹/]);
    await composer.press('ArrowRight');
    await expect(options).toBeVisible();
    await composer.press('Escape');
    await expect(options).toBeHidden();

    // 浅深各截一张：有一行不在岗、有一行挑中
    await composer.fill('');
    const shots = new Map<string, Buffer>();
    let pickable = 0;
    for (const theme of THEMES) {
      await prepareShot({ electronApp: launched.electronApp, page, theme, width: SHOT_WIDTH });
      // 前面按过 Esc：换个写法让名单重新弹出来（同一个值不再自动弹）
      await composer.fill('  @');
      await expect(options).toBeVisible();
      pickable = await page.locator('.mention-options .mention-item:not([aria-disabled])').count();
      if (theme === 'dark' && pickable > 1) {
        await composer.press('ArrowDown');
      }
      await expect(offDuty).toBeVisible();
      await expect(page.locator('.mention-options .mention-item.is-active')).toHaveCount(1);
      const shotPath = join(
        shotDir,
        `点名名单-${theme === 'dark' ? '深色' : '浅色'}-${SHOT_WIDTH}.png`,
      );
      shots.set(theme, await page.screenshot({ path: shotPath, animations: 'disabled' }));
      console.log(`[截图] ${shotPath}`);
    }
    expect(pickable).toBeGreaterThan(1);
    expect(shots.get('light')?.equals(shots.get('dark') ?? Buffer.alloc(0))).toBe(false);
  } finally {
    if (app) await app.close();
    recycleDir(root);
  }
});
