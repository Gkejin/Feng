// 覆盖：plugins/dispatch plugins/health apps/ui/src/components/status apps/风
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import {
  launchApp,
  pinHealthReport,
  prepareShot,
  SHOT_WIDTHS,
  shotFileName,
  THEMES,
  type Theme,
} from './helpers/appWindow';
import {
  FENG_BUILT_IN,
  FENG_MCP_SERVERS,
  FENG_MINE,
  FENG_MINE_NOTE,
  makeFengHome,
} from './helpers/fengHome';

/**
 * 规格 07「风的固定规矩」：成员组风那一块最后一项，能看内置、能改你加的、能和默认比、能恢复默认，存好后能回到上一版；
 * 「最后发给风的样子」带上技能索引，和风新开会话实际发的一样。另测同一块里的「外部工具」开关。
 * 读写只落在临时风根目录，真风根目录和记忆仓库那份前后不变（验收 7）。
 */
const REAL_FENG_HOME = fileURLToPath(new URL('../../apps/风/', import.meta.url));
const ADDED = '交回前跑一遍相关单测。';
const MINE_LINE_OLD = '删东西进回收站。';
const MINE_LINE_NEW = '删东西一律进回收站。';

/** 往临时风目录里放一个技能：风拼提示词时会把它的名字和描述接在最后。 */
function addSkill(home: string): string {
  const dir = join(home, '技能', 'dev-manual');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'SKILL.md');
  writeFileSync(
    file,
    '---\nname: dev-manual\ndescription: 写代码时按阶段取用。\n---\n\n# 正文\n',
    'utf8',
  );
  return `可用技能：判断用得上时，用 read 工具读它的正文和正文指到的文件；平时只读这里的名字和描述。\n- dev-manual：写代码时按阶段取用。（正文：${file}）`;
}

const normalize = (text: string) =>
  text
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .trim();

/** 真风根目录清单本身、清单列的每份正文和默认正文的指纹：用例前后要一模一样。 */
function realPromptFingerprint(): Record<string, string> {
  const manifest = join(REAL_FENG_HOME, '系统提示词.json');
  if (!existsSync(manifest)) return {};
  const parsed = JSON.parse(normalize(readFileSync(manifest, 'utf8'))) as {
    段落?: { 文件?: unknown; 默认?: unknown }[];
  };
  const files = [manifest];
  for (const entry of parsed.段落 ?? []) {
    for (const file of [entry.文件, entry.默认]) {
      if (typeof file === 'string') {
        files.push(isAbsolute(file) ? file : join(REAL_FENG_HOME, file));
      }
    }
  }
  return Object.fromEntries(
    files.map((file) => [
      file,
      existsSync(file) ? createHash('sha256').update(readFileSync(file)).digest('hex') : '不在',
    ]),
  );
}

function dispatchConfig(root: string): string {
  const file = join(root, '派活配置.json');
  writeFileSync(
    file,
    JSON.stringify({
      说明: '风的固定规矩测试配置',
      派活名额: {
        成员: [
          { 名称: '风', 上限: 2, 锁前缀: '派命令行子代理-风-' },
          { 名称: 'Marvis', 上限: 2, 锁前缀: 'pai-marvis-' },
        ],
      },
    }),
    'utf8',
  );
  return file;
}

/** 等开机那次体检跑完，再换成五个成员都正常的结论：截图不随这台机器装了什么变。 */
async function settleHealth(electronApp: ElectronApplication): Promise<void> {
  await expect
    .poll(async () =>
      electronApp.evaluate(
        () =>
          (
            globalThis as typeof globalThis & {
              __fengAppDebug?: { healthCheckCount?: number };
            }
          ).__fengAppDebug?.healthCheckCount ?? 0,
      ),
    )
    .toBeGreaterThanOrEqual(1);
  const check = (name: string, detail: string) => ({
    name,
    status: '正常',
    detail,
    fix: null,
    executablePath: null,
    version: null,
  });
  const rows = [
    ['claude', 'Claude Code'],
    ['codex', 'Codex'],
    ['antigravity', 'Antigravity'],
    ['feng', '风'],
    ['marvis', 'Marvis'],
  ].map(([id, label]) => ({
    id,
    label,
    status: '正常',
    line: `${label ?? ''}：正常`,
    fix: null,
    checks: [check('installed', '已找到'), check('login', '已登录')],
  }));
  // 先等启动体检的真结果落地再换：不等，晚到的真结果会盖掉这份
  await pinHealthReport(electronApp, { checkedAt: Date.now(), rows });
}

async function openFengRow(page: Page): Promise<Locator> {
  await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
  await page.keyboard.press('Control+Comma');
  await expect(page.getByRole('dialog', { name: '设置' })).toBeVisible();
  const row = page.locator('[data-member="feng"] [data-settings-key="dispatch.feng.rules"]');
  await expect(row).toBeVisible();
  await row.scrollIntoViewIfNeeded();
  return row;
}

async function saveShot(page: Page, theme: Theme, width: number, subject: string): Promise<void> {
  const dir = test.info().outputPath('截图');
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: join(dir, shotFileName(subject, theme, width)) });
}

test('风的固定规矩：看内置、改你加的、和默认比、恢复默认、存好后能回到上一版，读写只落在临时副本', async () => {
  test.setTimeout(180_000);
  const realBefore = realPromptFingerprint();
  const feng = makeFengHome();
  const skillIndex = addSkill(feng.home);
  const { electronApp, page } = await launchApp({
    env: { FENG_HOME: feng.home, FENG_DISPATCH_CONFIG: dispatchConfig(feng.root) },
  });
  try {
    await settleHealth(electronApp);
    const row = await openFengRow(page);

    // 入口：风那块执行设置的最后一项，Marvis 那块没有
    await expect(
      page.locator('[data-member="feng"] .settings-member-execution > :last-child'),
    ).toHaveAttribute('data-settings-key', 'dispatch.feng.rules');
    await expect(
      page.locator('[data-member="marvis"] [data-settings-key="dispatch.feng.rules"]'),
    ).toHaveCount(0);
    await expect(row.locator('.settings-field-label')).toHaveText('固定规矩');
    await expect(row.locator('.settings-field-description')).toHaveText('风每次干活前先读这些');
    await expect(row.locator('.settings-feng-rules-changed')).toHaveCount(0);
    const openButton = row.getByRole('button', { name: '看和改' });
    await expect(openButton).toBeEnabled();

    // 对话框：宽 720（窄时左右留 24），高 = 窗口高 - 96、最高 760
    await openButton.click();
    const dialog = page.getByTestId('feng-rules-dialog');
    await expect(dialog.getByRole('heading', { name: '风的固定规矩' })).toBeVisible();
    // 一打开光标就在「你加的」框里
    const editor = dialog.getByRole('textbox', { name: '你加的规矩' });
    await expect(editor).toBeFocused();
    const size = await dialog.evaluate((node) => {
      const box = node.getBoundingClientRect();
      return {
        width: box.width,
        height: box.height,
        wantWidth: Math.min(720, window.innerWidth - 48),
        wantHeight: Math.min(760, window.innerHeight - 96),
      };
    });
    expect(Math.abs(size.width - size.wantWidth)).toBeLessThanOrEqual(1);
    expect(Math.abs(size.height - size.wantHeight)).toBeLessThanOrEqual(1);

    // ① 内置：收着只露前 3 行（14/22），展开看全，再收起；改不了
    const builtInBlock = dialog.getByRole('region', { name: '内置规矩（改不了）' });
    const builtIn = builtInBlock.locator('.feng-rules-builtin');
    expect(normalize((await builtIn.textContent()) ?? '')).toBe(FENG_BUILT_IN);
    expect(await builtIn.evaluate((node) => node.clientHeight)).toBe(66);
    await builtInBlock.getByRole('button', { name: '展开' }).click();
    await expect(builtInBlock.getByRole('button', { name: '收起' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    expect(await builtIn.evaluate((node) => node.clientHeight)).toBeGreaterThan(66);
    await builtInBlock.getByRole('button', { name: '收起' }).click();
    expect(await builtIn.evaluate((node) => node.clientHeight)).toBe(66);
    await expect(builtInBlock.getByRole('textbox')).toHaveCount(0);

    // ② 你加的：说明照清单显示；没改时底栏说什么时候生效，和默认一样时不给「和默认比」「恢复默认」
    await expect(editor).toHaveValue(FENG_MINE);
    await expect(dialog.getByText(FENG_MINE_NOTE)).toBeVisible();
    const status = dialog.locator('.feng-rules-status');
    await expect(status).toHaveText('从下一条消息起生效');
    await expect(dialog.getByRole('button', { name: '恢复默认' })).toHaveCount(0);

    // 改一行：出「和默认比」，比出来少一行、多一行；「恢复默认」把框里换回默认，还没存
    await editor.fill(FENG_MINE.replace(MINE_LINE_OLD, MINE_LINE_NEW));
    await dialog.getByRole('button', { name: '和默认比' }).click();
    const diff = dialog.getByRole('list', { name: '和默认比' });
    await expect(diff.locator('.is-removed .feng-rules-diff-text')).toHaveText([MINE_LINE_OLD]);
    await expect(diff.locator('.is-added .feng-rules-diff-text')).toHaveText([MINE_LINE_NEW]);
    await expect(status).toHaveText('比原来多 1 行、少 1 行');
    await dialog.getByRole('button', { name: '恢复默认' }).click();
    await expect(editor).toHaveValue(FENG_MINE);
    await expect(dialog.getByRole('button', { name: '恢复默认' })).toHaveCount(0);
    await expect(status).toHaveText('从下一条消息起生效');

    await editor.fill(`${FENG_MINE}\n${ADDED}`);
    await expect(status).toHaveText('比原来多 1 行');

    // ③ 最后发给风的样子：默认收起，展开是内置加正在改的稿子，技能索引接在最后，和风新开会话发的一样
    const previewBlock = dialog.getByRole('region', { name: '最后发给风的样子' });
    await expect(previewBlock.locator('pre')).toHaveCount(0);
    await previewBlock.getByRole('button', { name: '展开' }).click();
    expect(await previewBlock.locator('pre').textContent()).toBe(
      `${FENG_BUILT_IN}\n\n${FENG_MINE}\n${ADDED}\n\n${skillIndex}`,
    );

    // 存好：对话框关上、焦点回到「看和改」，文件是新的，行右边出「改过」和「回到上一版」
    await dialog.getByRole('button', { name: '存好' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(openButton).toBeFocused();
    expect(normalize(readFileSync(feng.ruleFile, 'utf8'))).toBe(`${FENG_MINE}\n${ADDED}`);
    await expect(row.locator('.settings-feng-rules-changed')).toContainText(
      /^\d{2}-\d{2} \d{2}:\d{2} 改过/,
    );

    // 回到上一版：文件回到原样，再打开框里也是原样
    await row.getByRole('button', { name: '回到上一版' }).click();
    await expect.poll(() => normalize(readFileSync(feng.ruleFile, 'utf8'))).toBe(FENG_MINE);
    await openButton.click();
    await expect(editor).toHaveValue(FENG_MINE);

    // 先不改：稿子不存，下次打开从存着的那版起
    await editor.fill(`${FENG_MINE}\n不该存进去的一行`);
    await dialog.getByRole('button', { name: '先不改' }).click();
    await expect(dialog).toHaveCount(0);
    expect(normalize(readFileSync(feng.ruleFile, 'utf8'))).toBe(FENG_MINE);
    await openButton.click();
    await expect(editor).toHaveValue(FENG_MINE);

    // 打开期间文件被别处改过：不盖掉，底栏说没存上，稿子留着；Esc 只关对话框，设置页还在
    writeFileSync(feng.ruleFile, '别处刚改的一版\n', 'utf8');
    await editor.fill(`${FENG_MINE}\n这一行存不进去`);
    await dialog.getByRole('button', { name: '存好' }).click();
    await expect(dialog.getByRole('alert')).toContainText('没存上：');
    await expect(editor).toHaveValue(`${FENG_MINE}\n这一行存不进去`);
    expect(normalize(readFileSync(feng.ruleFile, 'utf8'))).toBe('别处刚改的一版');
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole('dialog', { name: '设置' })).toBeVisible();

    // 外部工具：每台一行，写它做什么；点开关写回风根目录的 MCP服务器.json
    const tools = page.locator('[data-member="feng"] [data-settings-key="dispatch.feng.mcp"]');
    await expect(tools.locator('.settings-field-label')).toHaveText('外部工具');
    const search = tools.getByRole('switch', { name: '联网搜索' });
    await expect(search).toHaveAttribute('aria-checked', 'false');
    await expect(tools.getByRole('switch', { name: '查开源项目的源码和文档' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await search.click();
    await expect(search).toHaveAttribute('aria-checked', 'true');
    const saved = JSON.parse(readFileSync(feng.mcpFile, 'utf8')) as {
      servers: { enabled: boolean }[];
    };
    expect(saved.servers.map((server) => server.enabled)).toEqual([true, true]);
    expect(FENG_MCP_SERVERS).toHaveLength(2);

    expect(realPromptFingerprint()).toEqual(realBefore);
  } finally {
    await electronApp.close();
  }
});

test('风的固定规矩：读不到时「看和改」不可用，说明写原因', async () => {
  const feng = makeFengHome({ manifest: false });
  const { electronApp, page } = await launchApp({
    env: { FENG_HOME: feng.home, FENG_DISPATCH_CONFIG: dispatchConfig(feng.root) },
  });
  try {
    await settleHealth(electronApp);
    const row = await openFengRow(page);
    await expect(row.locator('.settings-field-description')).toHaveText(/^风的规矩现在读不到：.+/);
    await expect(row.getByRole('button', { name: '看和改' })).toBeDisabled();
  } finally {
    await electronApp.close();
  }
});

test('风的固定规矩截图：对话框、改过、读不到，浅深两色 1280 与 1024', async () => {
  test.setTimeout(300_000);
  const feng = makeFengHome();
  const first = await launchApp({
    env: { FENG_HOME: feng.home, FENG_DISPATCH_CONFIG: dispatchConfig(feng.root) },
  });
  try {
    const { electronApp, page } = first;
    await settleHealth(electronApp);
    const row = await openFengRow(page);
    const dialog = page.getByTestId('feng-rules-dialog');
    for (const theme of THEMES) {
      for (const width of SHOT_WIDTHS) {
        await prepareShot({ electronApp, page, theme, width });
        await row.getByRole('button', { name: '看和改' }).click();
        await expect(dialog).toBeVisible();
        await saveShot(page, theme, width, '设置-风的固定规矩-对话框');
        await dialog.getByRole('textbox', { name: '你加的规矩' }).fill(`${FENG_MINE}\n${ADDED}`);
        await dialog.getByRole('button', { name: '和默认比' }).click();
        await dialog
          .getByRole('region', { name: '内置规矩（改不了）' })
          .getByRole('button', { name: '展开' })
          .click();
        await dialog
          .getByRole('region', { name: '最后发给风的样子' })
          .getByRole('button', { name: '展开' })
          .click();
        await page.mouse.move(-1, -1);
        await saveShot(page, theme, width, '设置-风的固定规矩-改了展开');
        await dialog.getByRole('button', { name: '先不改' }).click();
        await expect(dialog).toHaveCount(0);
      }
    }
    // 存一次，拍行右边的「改过」
    await row.getByRole('button', { name: '看和改' }).click();
    await dialog.getByRole('textbox', { name: '你加的规矩' }).fill(`${FENG_MINE}\n${ADDED}`);
    await dialog.getByRole('button', { name: '存好' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(row.locator('.settings-feng-rules-changed')).toBeVisible();
    for (const theme of THEMES) {
      for (const width of SHOT_WIDTHS) {
        await prepareShot({ electronApp, page, theme, width });
        await page.locator('[data-member="feng"]').scrollIntoViewIfNeeded();
        await row.scrollIntoViewIfNeeded();
        await saveShot(page, theme, width, '设置-风的固定规矩-改过');
      }
    }
  } finally {
    await first.electronApp.close();
  }

  const missing = makeFengHome({ manifest: false });
  const second = await launchApp({
    env: {
      FENG_HOME: missing.home,
      FENG_DISPATCH_CONFIG: dispatchConfig(missing.root),
    },
  });
  try {
    const { electronApp, page } = second;
    await settleHealth(electronApp);
    const row = await openFengRow(page);
    await expect(row.getByRole('button', { name: '看和改' })).toBeDisabled();
    for (const theme of THEMES) {
      for (const width of SHOT_WIDTHS) {
        await prepareShot({ electronApp, page, theme, width });
        await row.scrollIntoViewIfNeeded();
        await saveShot(page, theme, width, '设置-风的固定规矩-读不到');
      }
    }
  } finally {
    await second.electronApp.close();
  }
});
