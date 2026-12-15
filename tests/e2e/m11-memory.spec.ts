// 覆盖：plugins/health plugins/memory apps/ui/src/components/health plugins/memory/client/ui
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { launchApp, reviewShots } from './helpers/appWindow';
import { makeFengHome } from './helpers/fengHome';

import type * as StoreApi from '@feng/store';

const require = createRequire(import.meta.url);
const { openStore } = require('@feng/store') as typeof StoreApi;

type TestWindow = Window & {
  fengApp: Window['fengApp'] & {
    memoryCommand(payload: Record<string, unknown>): Promise<unknown>;
  };
};

interface MemoryBlockProbe {
  readonly id: string;
  readonly content: string;
  readonly version: number;
}

interface MemoryStateProbe {
  readonly op: string;
  readonly clients?: readonly {
    id: string;
    installed: boolean;
    label?: string;
    path?: string;
  }[];
  readonly block?: MemoryBlockProbe;
  readonly blocks: readonly MemoryBlockProbe[];
  readonly changes: readonly Record<string, unknown>[];
}

interface DebugState {
  readonly memoryStates: readonly MemoryStateProbe[];
}

function readDebug(electronApp: ElectronApplication): Promise<DebugState | undefined> {
  return electronApp.evaluate(
    () => (globalThis as typeof globalThis & { __fengAppDebug?: DebugState }).__fengAppDebug,
  );
}

const migrationsDir = fileURLToPath(new URL('../../packages/store/migrations', import.meta.url));

/** 测试数据目录（FENG_DATA_DIR）把整套布局压平：设置库和各插件的数据目录都直接在它下面。 */
function settingsDb(dataDir: string): string {
  return join(dataDir, 'settings.db');
}

/**
 * 启动前把客户端根目录和 Magpie 索引写进临时设置库：启动检测绝不读真实 ~/.claude、~/.codex，
 * 哪条用例打开了 Magpie 也读不到真实的 Magpie 记忆。
 */
async function launchMemoryApp(fengHome: string) {
  const root = mkdtempSync(join(tmpdir(), 'm11-memory-e2e-'));
  const dataDir = join(root, 'data');
  const clientHome = join(root, 'clients');
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(join(clientHome, '.claude'), { recursive: true });
  const store = openStore(settingsDb(dataDir), migrationsDir);
  const seed = store.db.prepare(
    'INSERT INTO settings(key, value, default_value_at_version, updated_at) VALUES(?,?,?,?)',
  );
  seed.run('memory.clientHome', JSON.stringify(clientHome), 'e2e', Date.now());
  seed.run(
    'memory.magpieIndexPath',
    JSON.stringify(join(root, 'magpie', 'index.json')),
    'e2e',
    Date.now(),
  );
  store.close();
  const launched = await launchApp({
    useTempDataDir: false,
    env: { FENG_DATA_DIR: dataDir, FENG_HOME: fengHome },
  });
  return { ...launched, dataDir, root, clientHome };
}

async function memory(page: Page, payload: Record<string, unknown>): Promise<void> {
  await page.evaluate(async (command) => {
    await (window as unknown as TestWindow).fengApp.memoryCommand(command);
  }, payload);
}

test('M11 假成员写入打码落盘，撤销回到上一版', async () => {
  const { electronApp, page, dataDir, root } = await launchMemoryApp(makeFengHome().home);
  try {
    await expect
      .poll(() => page.evaluate(() => window.fengApp.getHostStatus()))
      .toMatchObject({ connected: true });

    // 插件启动时那条 ready 发在基座接上事件桥之前，到不了壳；客户端清单靠界面主动问。
    await memory(page, { op: 'clients' });
    await expect
      .poll(
        async () =>
          (await readDebug(electronApp))?.memoryStates.find((state) => state.op === 'clients')
            ?.clients,
      )
      .toEqual([
        {
          id: 'claude',
          label: 'Claude Code',
          path: expect.any(String),
          installed: true,
          selected: false,
        },
        {
          id: 'codex',
          label: 'Codex CLI',
          path: expect.any(String),
          installed: false,
          selected: false,
        },
        // 7a317ee 起记忆同步也能写进 Antigravity。
        {
          id: 'antigravity',
          label: 'Antigravity（桌面端和命令行）',
          path: expect.any(String),
          installed: false,
          selected: false,
        },
        { id: 'feng', label: '风', path: '', installed: true, selected: false },
      ]);

    const fakeKey = `sk-${'TESTABC'}${'DEF123456'}`;
    await memory(page, {
      op: 'write',
      scope: 'member',
      groupId: 'g-m11-e2e',
      memberId: 'u-m11-e2e',
      label: 'profile',
      content: `密钥是 ${fakeKey}，别贴出来`,
      expectedVersion: 0,
      actor: 'u-m11-e2e',
    });

    await expect
      .poll(
        async () =>
          (await readDebug(electronApp))?.memoryStates.some((state) => state.op === 'write') ??
          false,
      )
      .toBe(true);
    const written = (await readDebug(electronApp))!.memoryStates.find(
      (state) => state.op === 'write',
    )!;
    const blockId = written.block!.id;

    expect(dataDir).toBeDefined();
    const db = new DatabaseSync(settingsDb(dataDir));
    const row = db.prepare('SELECT content FROM memory_blocks WHERE id = ?').get(blockId) as
      { content: string } | undefined;
    db.close();
    expect(row).toBeDefined();
    expect(row!.content).toContain('«redacted');
    for (let index = 0; index + 4 <= fakeKey.length; index += 1) {
      expect(row!.content.includes(fakeKey.slice(index, index + 4))).toBe(false);
    }

    await memory(page, {
      op: 'undo',
      blockId,
      expectedVersion: written.block!.version,
      actor: 'u-m11-e2e',
    });
    await expect
      .poll(
        async () =>
          (await readDebug(electronApp))?.memoryStates.some(
            (state) => state.op === 'undo' && state.block?.id === blockId,
          ) ?? false,
      )
      .toBe(true);
    const undone = (await readDebug(electronApp))!.memoryStates
      .filter((state) => state.op === 'undo' && state.block?.id === blockId)
      .at(-1)!;
    expect(undone.block?.content).toBe('');
    expect(undone.changes.length).toBeGreaterThanOrEqual(2);
  } finally {
    await electronApp.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('记忆管理页：改了才能提交、回到上一版、冲突不覆盖；检查里体检、复查和建议记为便签', async () => {
  const fixture = makeFengHome();
  const { electronApp, page, dataDir, root } = await launchMemoryApp(fixture.home);
  try {
    await expect
      .poll(() => page.evaluate(() => window.fengApp.getHostStatus()))
      .toMatchObject({ connected: true });
    const sessionDir = join(fixture.root, '对话');
    mkdirSync(sessionDir, { recursive: true });
    const answerLine = JSON.stringify({
      role: 'assistant',
      content: [{ type: 'text', text: '先查缓存再查数据库' }],
      timestamp: Date.now(),
    });
    for (let index = 0; index < 3; index += 1) {
      writeFileSync(join(sessionDir, `s${index}.jsonl`), answerLine + '\n', 'utf8');
    }
    // 同一对话里把一条结论说三遍不该触发提议。
    const spamLine = JSON.stringify({
      role: 'assistant',
      content: [{ type: 'text', text: '同对话刷屏的结论不能保存' }],
      timestamp: Date.now(),
    });
    writeFileSync(
      join(sessionDir, 'spam.jsonl'),
      `${Array.from({ length: 3 }, () => spamLine).join('\n')}\n`,
      'utf8',
    );
    // 记忆文件夹里「技能」下放一个技能：记忆页左栏要列出来。
    const skillDir = join(fixture.root, '记忆仓库', '技能', '周报');
    mkdirSync(skillDir, { recursive: true });
    writeFileSync(
      join(skillDir, 'SKILL.md'),
      [
        '---',
        'name: weekly',
        'description: 每周五把做完的事列成周报',
        '---',
        '',
        '# 周报',
        '',
      ].join('\n'),
      'utf8',
    );
    await page.evaluate((paths) => window.fengApp.patchSettings(paths), {
      'memory.rulesPath': join(fixture.root, '记忆仓库'),
      'memory.sessionDirectory': sessionDir,
    });
    const original = '原始记忆\n第二行';
    await memory(page, {
      op: 'write',
      scope: 'group',
      groupId: 'g-memory-panel',
      label: '面板习惯',
      content: original,
      expectedVersion: 0,
      actor: 'e2e-seed',
    });
    await page.keyboard.press('Control+k');
    await page.getByRole('combobox', { name: '搜你想做的事' }).fill('记忆管理');
    await page.getByRole('option', { name: '打开记忆管理' }).click();
    const memoryPage = page.getByTestId('memory-page');
    await expect(memoryPage).toBeVisible();
    // 逐屏审查截图：CAPTURE_UI_SHOTS 点名「记忆管理」才拍，平时跑用例不拍。
    const shot = (subject: string, arrange?: () => Promise<void>) =>
      reviewShots({
        electronApp,
        page,
        screen: '记忆管理',
        subject,
        ...(arrange === undefined ? {} : { arrange }),
      });

    await memoryPage.getByTestId('memory-page-search').fill('原始');
    const entry = memoryPage.getByTestId('memory-page-block');
    await expect(entry).toHaveCount(1);
    await entry.click();
    const blockId = await entry.getAttribute('data-block-id');
    const content = memoryPage.getByTestId('memory-doc-content');
    const submit = memoryPage.getByTestId('memory-submit');
    await expect(content).toHaveValue(original);
    await shot('记忆管理-一块');
    // 窄于 1280 时容量和全文搜索收在入口条里，拍抽屉打开的样子；宽档没有入口条，拍的就是三栏。
    const rail = memoryPage.getByTestId('memory-side-rail');
    await shot('记忆管理-右栏', async () => {
      if ((await rail.isVisible()) && (await rail.getAttribute('aria-expanded')) !== 'true') {
        await rail.click();
      }
    });
    // 拍完抽屉还开着就收起：Esc 只收抽屉，不退出记忆页。
    if ((await rail.getAttribute('aria-expanded')) === 'true') {
      await page.keyboard.press('Escape');
    }
    await expect(memoryPage).toBeVisible();
    // 没改不能提交，改了才行；提交后改动日志里有这一笔。
    await expect(submit).toHaveAttribute('aria-disabled', 'true');
    await content.fill('编辑后的记忆');
    await expect(submit).toHaveAttribute('aria-disabled', 'false');
    await submit.click();
    await expect(memoryPage.getByTestId('memory-notice')).toHaveText('已保存');
    await expect(memoryPage.getByTestId('memory-changes')).toContainText('第 2 版');
    await memoryPage.getByTestId('memory-undo').click();
    await memoryPage.getByTestId('memory-undo-confirm').click();
    await expect(memoryPage.getByTestId('memory-notice')).toHaveText('已回到上一版');
    await expect(content).toHaveValue(original);

    // 打开以后别人改过：手上的字不覆盖上去，自己点「换成最新版」才换。
    await content.fill('陈旧草稿不能落盘');
    await memory(page, {
      op: 'write',
      scope: 'group',
      groupId: 'g-memory-panel',
      label: '面板习惯',
      content: '其他人刚写的内容',
      expectedVersion: 3,
      actor: 'e2e-other',
    });
    await submit.click();
    await expect(memoryPage.getByTestId('memory-block-conflict')).toBeVisible();
    await expect(content).toHaveValue('陈旧草稿不能落盘');
    const db = new DatabaseSync(settingsDb(dataDir));
    const row = db
      .prepare('SELECT content, version FROM memory_blocks WHERE id = ?')
      .get(blockId) as { content: string; version: number } | undefined;
    db.close();
    expect(row).toMatchObject({ content: '其他人刚写的内容', version: 4 });
    await memoryPage.getByRole('button', { name: '换成最新版' }).click();
    await expect(content).toHaveValue('其他人刚写的内容');

    // 检查：规则体检、对话复查；反复说过的结论点了才记，忽略的下次不再提。
    await memoryPage.getByTestId('memory-check').click();
    await expect(memoryPage.getByTestId('memory-health-report')).toContainText('规则体检：');
    const report = memoryPage.getByTestId('memory-session-report');
    await expect(report).toContainText('先查缓存再查数据库');
    await expect(report).toContainText('（3 个对话）');
    // Magpie 在设置里没开：「检查」不去读它，只提示去哪开。
    await expect(memoryPage.getByTestId('memory-magpie-report')).toContainText('Magpie 建议没开');
    await shot('记忆管理-检查');
    // 出处按对话时间排，同一秒写下的三份先后不定，只核三份都列出来了。
    await expect(report).toContainText('出自 ');
    // 出处写对话标题，没标题的写时刻；只核三份出处都列出来了。
    const sources = await report.locator('.memory-suggestion-sources').innerText();
    expect(sources.replace('出自 ', '').split('、')).toHaveLength(3);
    await expect(report).not.toContainText('同对话刷屏的结论不能保存');
    await report.getByRole('button', { name: '记为便签' }).click();
    await expect(content).toHaveValue('先查缓存再查数据库');
    await expect(memoryPage.getByTestId('memory-label')).not.toHaveValue('');
    await submit.click();
    await expect(memoryPage.getByTestId('memory-notice')).toHaveText('已保存');
    await report.getByTestId('memory-suggestion-ignore').click();
    const ignoredFile = join(dataDir, 'memory', '复查忽略结论.json');
    await expect.poll(() => existsSync(ignoredFile)).toBe(true);
    const ignoredIds = JSON.parse(readFileSync(ignoredFile, 'utf8')) as string[];
    expect(ignoredIds.length).toBeGreaterThanOrEqual(1);
    // 忽略要等界面把这批建议整体刷新掉，云端慢一拍；最多等 20 秒，等不到就是真没删。
    await expect(report).not.toContainText('先查缓存再查数据库', {
      timeout: 20_000,
    });

    // 项目资料列得出来，派活固定规矩原文没被动过；搜不到的便签一条都不列。
    await expect(memoryPage.getByTestId('memory-page-file').first()).toBeVisible();
    const skill = memoryPage.getByTestId('memory-skill-item');
    await expect(skill).toContainText('周报');
    await expect(skill).toContainText('每周五把做完的事列成周报');
    await skill.getByRole('button').click();
    // SKILL.md 是 Markdown：先按排好版的样子读，点「编辑原文」才是原文。
    await expect(
      memoryPage.getByTestId('memory-doc-read').getByRole('heading', { name: '周报' }),
    ).toBeVisible();
    // 开头的信息头单独一小块，不被排成大标题。
    await expect(memoryPage.getByLabel('文件信息')).toContainText('name: weekly');
    await memoryPage.getByTestId('memory-edit').click();
    await expect(content).toHaveValue(/# 周报/u);
    // 每份技能都叫 SKILL.md：标题写技能名，位置从记忆文件夹算起。
    await expect(memoryPage.locator('.memory-sheet-head h2')).toHaveText('周报');
    await expect(memoryPage.locator('.memory-sheet-head p')).toHaveText(
      '技能 · 技能/周报/SKILL.md',
    );
    expect(readFileSync(fixture.ruleFile, 'utf8')).toContain('删东西进回收站');
    await memoryPage.getByTestId('memory-page-search').fill('派活固定规矩');
    await expect(memoryPage.getByTestId('memory-page-block')).toHaveCount(0);

    // 同步：同步到哪些客户端、上次同步每一步、远程仓库，都在纸面头下展开。
    await memoryPage.getByTestId('memory-sync').click();
    await expect(memoryPage.getByTestId('memory-clients')).toBeVisible();
    await shot('记忆管理-同步');
  } finally {
    await electronApp.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('M11 记忆管理独立页：左栏进入、深链规则、改一行保存、搜正文跳转、返回原位', async () => {
  const fixture = makeFengHome();
  const { electronApp, page } = await launchApp({
    useTempDataDir: true,
    env: { FENG_HOME: fixture.home },
  });
  try {
    await expect
      .poll(() => page.evaluate(() => window.fengApp.getHostStatus()))
      .toMatchObject({ connected: true });
    await page.evaluate(
      (path) => window.fengApp.patchSettings({ 'memory.rulesPath': path }),
      fixture.ruleFile,
    );

    await page.getByTestId('open-memory-page').click();
    const memoryPage = page.getByTestId('memory-page');
    await expect(memoryPage).toBeVisible();

    // 自定义协议的页面上 page.goto 不认相对地址，深链直接改 hash。
    await page.evaluate(
      (hash) => {
        window.location.hash = hash;
      },
      `#/memory/rule/${encodeURIComponent(fixture.ruleFile)}`,
    );
    await expect(page.getByTestId('memory-doc-content')).toHaveValue(/删东西进回收站/);

    const editor = page.getByTestId('memory-doc-content');
    const original = await editor.inputValue();
    await editor.fill(original + '\n新增一行');
    await page.getByTestId('memory-submit').click();
    await expect(page.getByTestId('memory-doc-content')).toHaveValue(/新增一行/);

    // 宽档（1440）三栏同屏：右栏直接看得见，没有入口条。
    const rail = page.getByTestId('memory-side-rail');
    const fullSearch = page.getByRole('searchbox', {
      name: '全文搜索项目文件',
    });
    await page.setViewportSize({ width: 1440, height: 800 });
    await expect(fullSearch).toBeVisible();
    await expect(rail).toBeHidden();
    // 中档（1024–1279）：容量、改动和全文搜索收在右缘入口条里，点开是抽屉，Esc 收起、不退出记忆页。
    await page.setViewportSize({ width: 1100, height: 800 });
    await expect(fullSearch).toBeHidden();
    await rail.click();
    await expect(rail).toHaveAttribute('aria-expanded', 'true');
    await expect(fullSearch).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(fullSearch).toBeHidden();
    await expect(rail).toBeFocused();
    await expect(memoryPage).toBeVisible();
    await rail.click();
    await fullSearch.fill('新增一行');
    await page.getByTestId('memory-full-search').click();
    const hit = page.getByTestId('memory-search-hits').getByRole('button').first();
    await expect(hit).toBeVisible();
    // 点了搜索结果，抽屉收起，中栏打开那一行。
    await hit.click();
    await expect(editor).toBeFocused();
    await expect(fullSearch).toBeHidden();

    // 页头关闭和别的整页同一个样子：页头最右的 ×，读屏念「关闭记忆管理」（走查第 48 条）。
    await expect(page.getByTestId('memory-back')).toHaveAccessibleName('关闭记忆管理');
    await page.getByTestId('memory-back').click();
    await expect(memoryPage).toHaveCount(0);
    await expect(page.getByTestId('open-memory-page')).toBeFocused();
  } finally {
    await electronApp.close();
  }
});

test('记忆管理：打开 Markdown 文件按排好版的样子读，点「编辑原文」才露原文', async () => {
  const fixture = makeFengHome();
  const mdFile = join(fixture.root, '记忆仓库', '排版看看.md');
  writeFileSync(mdFile, '## 做事规矩\n\n- **删东西**进回收站\n- 不碰网络配置\n', 'utf8');
  const { electronApp, page } = await launchApp({
    useTempDataDir: true,
    env: { FENG_HOME: fixture.home },
  });
  try {
    await expect
      .poll(() => page.evaluate(() => window.fengApp.getHostStatus()))
      .toMatchObject({ connected: true });
    await page.evaluate(
      (path) => window.fengApp.patchSettings({ 'memory.rulesPath': path }),
      mdFile,
    );
    await page.getByTestId('open-memory-page').click();
    await expect(page.getByTestId('memory-page')).toBeVisible();
    await page.evaluate(
      (hash) => {
        window.location.hash = hash;
      },
      `#/memory/rule/${encodeURIComponent(mdFile)}`,
    );
    // 读：标题、加粗、列表排好版，## 和 ** 不原样露出来（2026-12-14 真机走查）。
    const read = page.getByTestId('memory-doc-read');
    await expect(read.getByRole('heading', { name: '做事规矩' })).toBeVisible();
    await expect(read.locator('strong')).toHaveText('删东西');
    await expect(read.getByRole('listitem')).toHaveCount(2);
    await expect(read).not.toContainText('##');
    await expect(page.getByTestId('memory-doc-content')).toHaveCount(0);
    // 改：点「编辑原文」露出原文，改了保存，再切回「看排版」看到新的一条。
    await page.getByTestId('memory-edit').click();
    const editor = page.getByTestId('memory-doc-content');
    await expect(editor).toHaveValue(/## 做事规矩/);
    await editor.fill((await editor.inputValue()) + '- 新加一条\n');
    await page.getByTestId('memory-submit').click();
    await expect(page.getByTestId('memory-notice')).toHaveText('已保存');
    await page.getByTestId('memory-read').click();
    await expect(read.getByRole('listitem')).toHaveCount(3);
    expect(readFileSync(mdFile, 'utf8')).toContain('- 新加一条');
  } finally {
    await electronApp.close();
    rmSync(fixture.root, { recursive: true, force: true });
  }
});
