// 覆盖：plugins/dispatch plugins/health plugins/memory apps/ui/src/components/status apps/ui/src/components/settings apps/风
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { expectPageButtonsClearOfNotices } from './helpers/notices';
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
 * 风的系统提示词（记忆页参考包第 5 节）：设置「成员 > 风」那一行只留「去记忆管理」，点了开记忆页、选中「派活固定规矩」，
 * 关掉记忆页回到设置、焦点回到按钮。记忆页右边：内置的段只读；你加的那段能改、能和默认比、能恢复默认，存好后能回到上一版；
 * 「最后发给风的样子」和「预览整份」带上技能索引，和风新开对话实际发的一样。另测设置同一块里的「外部工具」开关。
 * 读写只落在临时风根目录，真风根目录和记忆仓库那份前后不变（规格 07 验收 7）。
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

/** 设置那一行点「去记忆管理」：开到记忆页，右边是「派活固定规矩」。 */
async function goToMemory(page: Page, row: Locator): Promise<{ memory: Locator; pane: Locator }> {
  await row.getByTestId('feng-rules-to-memory').click();
  const memory = page.getByTestId('memory-page');
  await expect(memory).toBeVisible();
  const pane = memory.getByTestId('feng-prompt-pane');
  return { memory, pane };
}

/** 记忆页左栏「风的系统提示词」里的一段。 */
function fengItem(memory: Locator, name: string): Locator {
  return memory
    .getByTestId('memory-feng-item')
    .getByRole('button', { name: new RegExp(`^${name}`) });
}

test('风的系统提示词：设置一行去记忆管理；记忆页里看内置、改你加的、和默认比、恢复默认、存好后能回到上一版，读写只落在临时副本', async () => {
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

    // 入口：在风那块执行设置里，Marvis 那块没有；只有一句和「去记忆管理」
    await expect(
      page.locator(
        '[data-member="feng"] .settings-member-execution [data-settings-key="dispatch.feng.rules"]',
      ),
    ).toHaveCount(1);
    await expect(
      page.locator('[data-member="marvis"] [data-settings-key="dispatch.feng.rules"]'),
    ).toHaveCount(0);
    await expect(row.locator('.settings-field-label')).toHaveText(
      '风的系统提示词在记忆管理里看和改',
    );
    const toMemory = row.getByTestId('feng-rules-to-memory');
    await expect(toMemory).toHaveText('去记忆管理');
    await expect(toMemory).toBeEnabled();

    // 点了开到记忆页，左栏「风的系统提示词」三段里选中「派活固定规矩」
    const { memory, pane } = await goToMemory(page, row);
    expect(new URL(page.url()).hash).toBe(`#/memory/feng/${encodeURIComponent('派活固定规矩')}`);
    const group = memory.getByTestId('memory-feng-prompt');
    await expect(group.locator('.memory-side-title')).toHaveText('风的系统提示词');
    await expect(memory.getByTestId('memory-feng-item')).toHaveCount(3);
    await expect(fengItem(memory, '派活固定规矩')).toHaveAttribute('aria-current', 'true');
    await expect(memory.locator('.memory-sheet-title h2')).toHaveText('派活固定规矩');
    await expect(pane).toHaveAttribute('data-section', '派活固定规矩');
    // 这段有自己的「存好」，页头的保存不出
    await expect(memory.getByTestId('memory-submit')).toHaveCount(0);

    // 一打开光标就在「你加的」框里；说明照清单显示；没改时底栏说什么时候生效，和默认一样时不给「和默认比」「恢复默认」
    const editor = pane.getByRole('textbox', { name: '你加的规矩' });
    await expect(editor).toBeFocused();
    await expect(editor).toHaveValue(FENG_MINE);
    await expect(pane.getByText(FENG_MINE_NOTE)).toBeVisible();
    const status = pane.locator('.feng-rules-status');
    await expect(status).toHaveText('从下一条消息起生效');
    await expect(pane.getByRole('button', { name: '恢复默认' })).toHaveCount(0);
    await expect(pane.locator('.settings-feng-rules-changed')).toHaveCount(0);
    const save = pane.getByTestId('feng-rules-save');
    await expect(save).toBeDisabled();
    // 提示条压在整页之上：整页底边让开提示条，底部「存好」这些按钮能点到、不和提示条叠（t2075）
    await expectPageButtonsClearOfNotices(page, '[data-testid="memory-page"]');

    // 改一行：出「和默认比」，比出来少一行、多一行；「恢复默认」把框里换回默认，还没存
    await editor.fill(FENG_MINE.replace(MINE_LINE_OLD, MINE_LINE_NEW));
    await pane.getByRole('button', { name: '和默认比' }).click();
    const diff = pane.getByRole('list', { name: '和默认比' });
    await expect(diff.locator('.is-removed .feng-rules-diff-text')).toHaveText([MINE_LINE_OLD]);
    await expect(diff.locator('.is-added .feng-rules-diff-text')).toHaveText([MINE_LINE_NEW]);
    await expect(status).toHaveText('比原来多 1 行、少 1 行');
    await pane.getByRole('button', { name: '恢复默认' }).click();
    await expect(editor).toHaveValue(FENG_MINE);
    await expect(pane.getByRole('button', { name: '恢复默认' })).toHaveCount(0);
    await expect(status).toHaveText('从下一条消息起生效');

    await editor.fill(`${FENG_MINE}\n${ADDED}`);
    await expect(status).toHaveText('比原来多 1 行');

    // 最后发给风的样子：默认收起，展开是内置加正在改的稿子，技能索引接在最后，和风新开对话发的一样
    const previewBlock = pane.getByRole('region', { name: '最后发给风的样子' });
    await expect(previewBlock.locator('pre')).toHaveCount(0);
    await previewBlock.getByRole('button', { name: '展开' }).click();
    expect(await previewBlock.locator('pre').textContent()).toBe(
      `${FENG_BUILT_IN}\n\n${FENG_MINE}\n${ADDED}\n\n${skillIndex}`,
    );

    // 存好：文件是新的，编辑块标题行出「改过」和「回到上一版」，没再改时「存好」灰掉
    await save.click();
    await expect
      .poll(() => normalize(readFileSync(feng.ruleFile, 'utf8')))
      .toBe(`${FENG_MINE}\n${ADDED}`);
    await expect(pane.locator('.settings-feng-rules-changed')).toContainText(
      /^\d{2}-\d{2} \d{2}:\d{2} 改过/,
    );
    await expect(save).toBeDisabled();

    // 回到上一版：文件回到原样，框里没改过的稿子跟着换回原样
    await pane.getByRole('button', { name: '回到上一版' }).click();
    await expect.poll(() => normalize(readFileSync(feng.ruleFile, 'utf8'))).toBe(FENG_MINE);
    await expect(editor).toHaveValue(FENG_MINE);

    // 先不改：稿子换回存着的那版，不存
    await editor.fill(`${FENG_MINE}\n不该存进去的一行`);
    await pane.getByRole('button', { name: '先不改' }).click();
    await expect(editor).toHaveValue(FENG_MINE);
    expect(normalize(readFileSync(feng.ruleFile, 'utf8'))).toBe(FENG_MINE);
    await expect(pane.getByRole('button', { name: '先不改' })).toBeDisabled();

    // 内置那段：只读，全文照文件；没有编辑框
    await fengItem(memory, '风的工作方式').click();
    await expect(pane).toHaveAttribute('data-section', '风的工作方式');
    await expect(memory.locator('.memory-sheet-title h2')).toHaveText('风的工作方式');
    await expect(pane.getByRole('heading', { name: '内置规矩（改不了）' })).toBeVisible();
    expect(normalize((await pane.locator('.feng-rules-preview').textContent()) ?? '')).toBe(
      FENG_BUILT_IN,
    );
    await expect(pane.getByRole('textbox')).toHaveCount(0);

    // 预览整份：存着的各段加技能索引，在右边打开
    await memory.getByTestId('memory-feng-preview').click();
    await expect(memory.locator('.memory-sheet-title h2')).toHaveText(
      '风新开对话时的整份系统提示词',
    );
    expect(await pane.getByTestId('feng-prompt-preview').textContent()).toBe(
      `${FENG_BUILT_IN}\n\n${FENG_MINE}\n\n${skillIndex}`,
    );

    // 打开期间文件被别处改过：不盖掉，底栏说没能保存，稿子留着
    await fengItem(memory, '派活固定规矩').click();
    await expect(editor).toHaveValue(FENG_MINE);
    writeFileSync(feng.ruleFile, '别处刚改的一版\n', 'utf8');
    await editor.fill(`${FENG_MINE}\n这一行存不进去`);
    await save.click();
    await expect(pane.getByRole('alert')).toContainText('没能保存：');
    await expect(editor).toHaveValue(`${FENG_MINE}\n这一行存不进去`);
    expect(normalize(readFileSync(feng.ruleFile, 'utf8'))).toBe('别处刚改的一版');

    // 关掉记忆页：回到设置，焦点回到「去记忆管理」
    await memory.getByTestId('memory-back').click();
    await expect(memory).toHaveCount(0);
    await expect(page.getByRole('dialog', { name: '设置' })).toBeVisible();
    await expect(toMemory).toBeFocused();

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

test('风的系统提示词：读不到时设置一行照样能去记忆管理，记忆页右边写原因', async () => {
  const feng = makeFengHome({ manifest: false });
  const { electronApp, page } = await launchApp({
    env: { FENG_HOME: feng.home, FENG_DISPATCH_CONFIG: dispatchConfig(feng.root) },
  });
  try {
    await settleHealth(electronApp);
    const row = await openFengRow(page);
    await expect(row.getByTestId('feng-rules-to-memory')).toBeEnabled();
    const { pane } = await goToMemory(page, row);
    await expect(pane.getByRole('alert')).toHaveText(/^风的规矩现在读不到：.+/);
    await expect(pane.getByRole('textbox')).toHaveCount(0);
  } finally {
    await electronApp.close();
  }
});

/** 插件中心里把记忆管理关掉（插件热装卸，不用重启）：关好后回到对话。 */
async function turnMemoryOff(page: Page): Promise<void> {
  await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
  await page.getByTestId('open-plugin-center').click();
  await expect(page.getByTestId('plugin-center-page')).toBeVisible();
  const toggle = page.getByTestId('plugin-center-switch-memory');
  await toggle.scrollIntoViewIfNeeded();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  await page.getByTestId('plugin-page-back').click();
  await expect(page.getByTestId('plugin-center-page')).toHaveCount(0);
}

test('风的系统提示词：记忆管理插件关着时，设置那一行就地弹出同一块，改、存好后文件变了，关掉焦点回到按钮', async () => {
  test.setTimeout(180_000);
  const realBefore = realPromptFingerprint();
  const feng = makeFengHome();
  const { electronApp, page } = await launchApp({
    env: { FENG_HOME: feng.home, FENG_DISPATCH_CONFIG: dispatchConfig(feng.root) },
  });
  try {
    await settleHealth(electronApp);
    await turnMemoryOff(page);
    const row = await openFengRow(page);

    // 深链没人接：这一行改成就地看和改，灰字说明记忆管理关着
    await expect(row).toHaveAttribute('data-entry', 'inline');
    await expect(row.locator('.settings-field-description')).toHaveText(
      '记忆管理插件关着，在这里看和改',
    );
    const button = row.getByTestId('feng-rules-to-memory');
    await expect(button).toHaveText('看和改');

    // 点了弹出同一块，先开「派活固定规矩」，不替用户打开记忆页
    await button.click();
    const dialog = page.getByTestId('feng-rules-dialog');
    await expect(dialog).toBeVisible();
    await expect(page.getByTestId('memory-page')).toHaveCount(0);
    const pane = dialog.getByTestId('feng-prompt-pane');
    await expect(pane).toHaveAttribute('data-section', '派活固定规矩');
    await expect(
      dialog.getByRole('group', { name: '看哪一段' }).locator('[aria-pressed="true"]'),
    ).toHaveCount(1);

    // 改一行、存好：临时风根目录里那份文件变了
    const editor = pane.getByRole('textbox', { name: '你加的规矩' });
    await expect(editor).toHaveValue(FENG_MINE);
    const save = pane.getByTestId('feng-rules-save');
    await expect(save).toBeDisabled();
    await editor.fill(`${FENG_MINE}\n${ADDED}`);
    await save.click();
    await expect
      .poll(() => normalize(readFileSync(feng.ruleFile, 'utf8')))
      .toBe(`${FENG_MINE}\n${ADDED}`);
    await expect(save).toBeDisabled();

    // 关掉弹窗：焦点回到「看和改」
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(button).toBeFocused();
  } finally {
    await electronApp.close();
  }
  // 读写只落在临时副本：真风根目录前后一样
  expect(realPromptFingerprint()).toEqual(realBefore);
});

test('风的系统提示词截图：设置一行、记忆页改了展开、改过、预览整份、读不到，浅深两色 1280 与 1024', async () => {
  test.setTimeout(300_000);
  const feng = makeFengHome();
  const first = await launchApp({
    env: { FENG_HOME: feng.home, FENG_DISPATCH_CONFIG: dispatchConfig(feng.root) },
  });
  try {
    const { electronApp, page } = first;
    await settleHealth(electronApp);
    const row = await openFengRow(page);
    for (const theme of THEMES) {
      for (const width of SHOT_WIDTHS) {
        await prepareShot({ electronApp, page, theme, width });
        await row.scrollIntoViewIfNeeded();
        await saveShot(page, theme, width, '设置-风的系统提示词-去记忆管理');
      }
    }
    const { memory, pane } = await goToMemory(page, row);
    const editor = pane.getByRole('textbox', { name: '你加的规矩' });
    for (const theme of THEMES) {
      for (const width of SHOT_WIDTHS) {
        await prepareShot({ electronApp, page, theme, width });
        await fengItem(memory, '派活固定规矩').click();
        await expect(editor).toBeVisible();
        await saveShot(page, theme, width, '记忆页-风的系统提示词-派活固定规矩');
        await editor.fill(`${FENG_MINE}\n${ADDED}`);
        await pane.getByRole('button', { name: '和默认比' }).click();
        await pane
          .getByRole('region', { name: '最后发给风的样子' })
          .getByRole('button', { name: '展开' })
          .click();
        await page.mouse.move(-1, -1);
        await saveShot(page, theme, width, '记忆页-风的系统提示词-改了展开');
        await pane.getByRole('button', { name: '先不改' }).click();
        await expect(editor).toHaveValue(FENG_MINE);
        await memory.getByTestId('memory-feng-preview').click();
        await expect(pane.getByTestId('feng-prompt-preview')).toBeVisible();
        await saveShot(page, theme, width, '记忆页-风的系统提示词-预览整份');
      }
    }
    // 存一次，拍编辑块标题行的「改过」
    await fengItem(memory, '派活固定规矩').click();
    await editor.fill(`${FENG_MINE}\n${ADDED}`);
    await pane.getByTestId('feng-rules-save').click();
    await expect(pane.locator('.settings-feng-rules-changed')).toBeVisible();
    for (const theme of THEMES) {
      for (const width of SHOT_WIDTHS) {
        await prepareShot({ electronApp, page, theme, width });
        await saveShot(page, theme, width, '记忆页-风的系统提示词-改过');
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
    const { pane } = await goToMemory(page, row);
    await expect(pane.getByRole('alert')).toBeVisible();
    for (const theme of THEMES) {
      for (const width of SHOT_WIDTHS) {
        await prepareShot({ electronApp, page, theme, width });
        await saveShot(page, theme, width, '记忆页-风的系统提示词-读不到');
      }
    }
  } finally {
    await second.electronApp.close();
  }
});
