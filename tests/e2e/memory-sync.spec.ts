// 覆盖：plugins/memory
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { launchApp } from './helpers/appWindow';
import { makeFengHome } from './helpers/fengHome';

import type * as StoreApi from '@feng/store';

const require = createRequire(import.meta.url);
const { openStore } = require('@feng/store') as typeof StoreApi;

/**
 * 测试计划合套 B：记忆同步到外部客户端 + 记忆远程 Git 同步。
 * 每个会写盘的目标都在启动前写进隔离设置库、指到这条用例自己的临时目录：
 * 客户端根目录（memory.clientHome）、规则来源（memory.rulesPath）、技能来源（memory.skillsDirectory）、
 * 同步文件夹（memory.syncDirectory）、Magpie 索引（memory.magpieIndexPath）；远程仓库是临时目录里的裸仓库，
 * 远程工作副本在隔离数据目录里。跑前跑后核对真实用户目录和记忆仓库里会被写的那几样修改时间没动。
 */

type TestWindow = Window & {
  fengApp: Window['fengApp'] & {
    memoryCommand(payload: Record<string, unknown>): Promise<unknown>;
  };
};

const migrationsDir = fileURLToPath(new URL('../../packages/store/migrations', import.meta.url));
const MANAGED_START = '<!-- feng:memory:start -->';
const USER_TEXT = '# 我自己写的\n这一段是用户手写的，同步不能动它。\n';

/** 用户的记忆仓库：开发布局里在本仓库往上两层的「风/数据/我的」，没有这个目录时那几项记成不存在。 */
const MEMORY_REPO = fileURLToPath(new URL('../../../../风/数据/我的', import.meta.url));

/** 真实目录里记忆同步会写到的那几样：跑完修改时间都不能变。 */
const REAL_TARGETS = [
  join(homedir(), '.claude', 'CLAUDE.md'),
  join(homedir(), '.claude', 'skills'),
  join(homedir(), '.codex', 'AGENTS.md'),
  join(homedir(), '.codex', 'skills'),
  join(homedir(), '.gemini', 'config', 'GEMINI.md'),
  join(homedir(), '.gemini', 'config', 'skills'),
  join(homedir(), '.config', 'magpie', 'memory', 'index.json'),
  MEMORY_REPO,
  join(MEMORY_REPO, '记忆'),
  join(MEMORY_REPO, '记忆', '通用记忆.md'),
];

function mtimes(): Record<string, number> {
  return Object.fromEntries(
    REAL_TARGETS.map((path) => [path, existsSync(path) ? statSync(path).mtimeMs : -1]),
  );
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

function commitCount(bare: string): number {
  try {
    return Number(git(bare, 'rev-list', '--count', '--all'));
  } catch {
    return 0;
  }
}

interface Fixture {
  readonly root: string;
  readonly dataDir: string;
  readonly clientHome: string;
  readonly bare: string;
  readonly bareUrl: string;
}

/** 临时目录里摆好：客户端根目录（Claude、Codex 装了，Antigravity 没装）、规则、技能、裸仓库和设置库。 */
function prepare(): Fixture {
  const root = mkdtempSync(join(tmpdir(), 'pa-e2e-memsync-'));
  const dataDir = join(root, 'data');
  const clientHome = join(root, 'home');
  const rules = join(root, 'rules');
  const skills = join(root, 'skills');
  const bare = join(root, 'remote.git');
  mkdirSync(dataDir, { recursive: true });
  for (const dir of ['.claude', '.codex']) mkdirSync(join(clientHome, dir), { recursive: true });
  writeFileSync(join(clientHome, '.claude', 'CLAUDE.md'), USER_TEXT, 'utf8');
  writeFileSync(join(clientHome, '.codex', 'AGENTS.md'), USER_TEXT, 'utf8');
  mkdirSync(join(rules, '记忆', 'AI应用专属规则'), { recursive: true });
  writeFileSync(join(rules, '记忆', '通用记忆.md'), '# 通用记忆\n删东西进回收站。\n', 'utf8');
  writeFileSync(
    join(rules, '记忆', 'AI应用专属规则', 'Claude-Code.md'),
    '# Claude Code 专属\n派活只用任务中心。\n',
    'utf8',
  );
  mkdirSync(join(skills, '周报'), { recursive: true });
  writeFileSync(join(skills, '周报', 'SKILL.md'), '# 周报\n每周五把做完的事列成周报。\n', 'utf8');
  execFileSync('git', ['init', '--bare', '--quiet', bare]);

  const store = openStore(join(dataDir, 'settings.db'), migrationsDir);
  const seed = store.db.prepare(
    'INSERT INTO settings(key, value, default_value_at_version, updated_at) VALUES(?,?,?,?)',
  );
  const values: Record<string, unknown> = {
    'memory.clientHome': clientHome,
    'memory.magpieIndexPath': join(root, 'magpie', 'index.json'),
    'memory.rulesPath': rules,
    'memory.skillsDirectory': skills,
    'memory.syncSkills': true,
    'memory.syncDirectory': join(root, 'sync'),
    'memory.syncEnabled': true,
  };
  for (const [key, value] of Object.entries(values)) {
    seed.run(key, JSON.stringify(value), 'e2e', Date.now());
  }
  store.close();
  return { root, dataDir, clientHome, bare, bareUrl: pathToFileURL(bare).href };
}

async function memory(page: Page, payload: Record<string, unknown>): Promise<void> {
  await page.evaluate(async (command) => {
    await (window as unknown as TestWindow).fengApp.memoryCommand(command);
  }, payload);
}

test('记忆同步：勾已装的客户端写进托管段和技能、取消勾选清掉托管段；远程裸仓库上传、已是最新、自动上传、地址不对当场拦下', async () => {
  test.setTimeout(300_000);
  const before = mtimes();
  const fixture = prepare();
  const fengHome = makeFengHome().home;
  // 不改真实 git 配置：提交人用环境变量给，只对这次起的应用生效。
  const { electronApp, page } = await launchApp({
    useTempDataDir: false,
    env: {
      FENG_DATA_DIR: fixture.dataDir,
      FENG_HOME: fengHome,
      GIT_AUTHOR_NAME: 'feng-e2e',
      GIT_AUTHOR_EMAIL: 'feng-e2e@example.invalid',
      GIT_COMMITTER_NAME: 'feng-e2e',
      GIT_COMMITTER_EMAIL: 'feng-e2e@example.invalid',
    },
  });
  try {
    await expect
      .poll(() => page.evaluate(() => window.fengApp.getHostStatus()))
      .toMatchObject({ connected: true });
    // 先放一条便签，后面改它触发保存后的同步。
    await memory(page, {
      op: 'write',
      scope: 'group',
      groupId: 'g-memsync',
      label: '同步核对',
      content: '第一版内容',
      expectedVersion: 0,
      actor: 'e2e-seed',
    });

    await page.keyboard.press('Control+k');
    await page.getByRole('combobox', { name: '搜你想做的事' }).fill('记忆管理');
    await page.getByRole('option', { name: '打开记忆管理' }).click();
    const memoryPage = page.getByTestId('memory-page');
    await expect(memoryPage).toBeVisible();

    // 1、2：同步分区里，建了目录的显示已安装，没建的未安装且不能勾。
    await memoryPage.getByTestId('memory-sync').click();
    const clients = memoryPage.getByTestId('memory-clients');
    await expect(clients).toBeVisible();
    const claude = clients.locator('label', { hasText: 'Claude Code' });
    const codex = clients.locator('label', { hasText: 'Codex CLI' });
    const gemini = clients.locator('label', { hasText: 'Antigravity' });
    await expect(claude).toContainText('已安装');
    await expect(codex).toContainText('已安装');
    await expect(gemini).toContainText('未安装');
    await expect(gemini.getByRole('checkbox')).toBeDisabled();

    // 3：勾上 Claude Code 和 Codex，改一次便签保存，触发同步。
    // 勾选框跟着设置走：点一下，等设置写完它才变。
    await claude.getByRole('checkbox').click();
    await expect(claude.getByRole('checkbox')).toBeChecked({ timeout: 15_000 });
    // 勾选框跟着设置走：点一下，等设置写完它才变。
    await codex.getByRole('checkbox').click();
    await expect(codex.getByRole('checkbox')).toBeChecked({ timeout: 15_000 });
    const saveNote = async (text: string): Promise<void> => {
      await memoryPage.getByTestId('memory-page-search').fill('同步核对');
      await memoryPage.getByTestId('memory-page-block').first().click();
      await memoryPage.getByTestId('memory-doc-content').fill(text);
      await memoryPage.getByTestId('memory-submit').click();
      await expect(memoryPage.getByTestId('memory-notice')).toHaveText('已保存');
    };
    await saveNote('第二版内容');
    await expect(memoryPage.getByTestId('memory-sync-ok')).toBeVisible({ timeout: 30_000 });
    const steps = memoryPage.getByTestId('memory-local-sync-steps').locator('li');
    await expect(steps).not.toHaveCount(0);
    await expect(
      memoryPage.getByTestId('memory-local-sync-steps').locator('li[data-status="failed"]'),
    ).toHaveCount(0);

    const claudeFile = join(fixture.clientHome, '.claude', 'CLAUDE.md');
    const codexFile = join(fixture.clientHome, '.codex', 'AGENTS.md');
    const claudeText = readFileSync(claudeFile, 'utf8');
    expect(claudeText).toContain(USER_TEXT.trim());
    expect(claudeText).toContain(MANAGED_START);
    expect(claudeText).toContain('删东西进回收站');
    expect(claudeText).toContain('派活只用任务中心');
    expect(readFileSync(codexFile, 'utf8')).toContain(MANAGED_START);
    expect(existsSync(join(fixture.clientHome, '.claude', 'skills', '周报', 'SKILL.md'))).toBe(
      true,
    );
    expect(existsSync(join(fixture.clientHome, '.gemini'))).toBe(false);
    expect(readFileSync(join(fixture.root, 'sync', '风-记忆同步.md'), 'utf8')).toContain(
      '第二版内容',
    );

    // 设置 → 成员末尾的状态块和记忆页一致。
    await page.keyboard.press('Control+Comma');
    // 这块是成员组末尾的插件插槽，搜索词搜不到它：从左边目录点「成员」过去。
    await page
      .getByRole('dialog', { name: '设置' })
      .getByRole('button', { name: '成员', exact: true })
      .click();
    const status = page.getByTestId('memory-sync-clients');
    await status.scrollIntoViewIfNeeded();
    await expect(status.locator('[data-memory-client="claude"]')).toContainText('已安装 · 已勾选');
    await expect(status.locator('[data-memory-client="codex"]')).toContainText('已安装 · 已勾选');
    await expect(status.locator('[data-memory-client="antigravity"]')).toContainText('未安装');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: '设置' })).toBeHidden();
    // 设置关掉以后回到记忆页的同步分区；不在就重新打开、展开。
    if (!(await memoryPage.isVisible())) {
      await page.keyboard.press('Control+k');
      await page.getByRole('combobox', { name: '搜你想做的事' }).fill('记忆管理');
      await page.getByRole('option', { name: '打开记忆管理' }).click();
      await expect(memoryPage).toBeVisible();
    }
    if ((await memoryPage.getByTestId('memory-sync').getAttribute('aria-expanded')) !== 'true') {
      await memoryPage.getByTestId('memory-sync').click();
    }
    await expect(clients).toBeVisible();

    // 4：取消勾 Codex 再保存：Codex 里风的托管段清掉，用户手写那段原样留着；Claude Code 照旧。
    // 勾选框跟着设置走：点一下，等设置写完它才变。
    await codex.getByRole('checkbox').click();
    await expect(codex.getByRole('checkbox')).not.toBeChecked({ timeout: 15_000 });
    await saveNote('第三版内容');
    await expect
      .poll(() => readFileSync(codexFile, 'utf8'), { timeout: 30_000 })
      .not.toContain(MANAGED_START);
    expect(readFileSync(codexFile, 'utf8')).toContain(USER_TEXT.trim());
    expect(readFileSync(claudeFile, 'utf8')).toContain(MANAGED_START);

    // 远程 1：地址带账号密码、带空格，点上传应当场拦下，写中文原因和怎么改，不发任何 git 请求。
    // 现在设置那层按规则拒收这两种地址，记忆页却不看被拒的结果，上传用的还是旧的空地址，
    // 显示「没填仓库地址」（产品问题已交回）：用软断言记着，修好自然转过。
    const remote = memoryPage.getByTestId('memory-remote');
    const url = remote.getByTestId('memory-remote-url');
    const result = remote.getByTestId('memory-remote-status');
    for (const bad of [
      'https://user:pass@example.invalid/记忆.git',
      'file:///C:/有 空格/仓库.git',
    ]) {
      await url.fill(bad);
      await remote.getByTestId('memory-remote-push').click();
      await expect(result.or(remote.getByTestId('memory-remote-error'))).toBeVisible({
        timeout: 30_000,
      });
      const shown = (await remote.textContent()) ?? '';
      expect.soft(shown).not.toContain('没填仓库地址');
      await expect(remote.getByTestId('memory-remote-error')).toHaveText(
        /^(地址里不要放账号密码，登录交给 Git 自己的凭据管理|地址里不能有空格)$/u,
      );
    }
    expect(commitCount(fixture.bare)).toBe(0);

    // 远程 2、3：填本机裸仓库保存，立即上传有提交，推上去的是设置库，不带数据库日志。
    // 再点一次：数据仓库收的是活着的设置库（走查 104），应用开着时别的插件随时会写它，
    // 所以第二次可能是「已是最新」，也可能多一个只改了设置库的提交；两种都对，别的文件不许变。
    await url.fill(fixture.bareUrl);
    await remote.getByTestId('memory-remote-save').click();
    await expect(remote.getByTestId('memory-remote-error')).toHaveCount(0);
    await remote.getByTestId('memory-remote-push').click();
    await expect(result).toHaveAttribute('data-status', 'synced', { timeout: 60_000 });
    const firstPush = commitCount(fixture.bare);
    expect(firstPush).toBeGreaterThan(0);
    const files = git(fixture.bare, 'ls-tree', '-r', '--name-only', 'refs/heads/main').split('\n');
    expect(files).toContain('settings.db');
    expect(files.filter((name) => /\.db-(wal|shm)$/u.test(name))).toEqual([]);
    const firstHead = git(fixture.bare, 'rev-parse', 'refs/heads/main');
    await remote.getByTestId('memory-remote-push').click();
    await expect(result).toHaveAttribute('data-status', /^(synced|up-to-date)$/u, {
      timeout: 60_000,
    });
    const second = await result.getAttribute('data-status');
    const pushed = commitCount(fixture.bare);
    if (second === 'up-to-date') {
      expect(pushed).toBe(firstPush);
    } else {
      expect(pushed).toBe(firstPush + 1);
      expect(git(fixture.bare, 'diff', '--name-only', firstHead, 'refs/heads/main')).toBe(
        'settings.db',
      );
    }

    // 远程 4：勾保存后自动上传，改便签保存，裸仓库多一个提交。
    await remote.getByTestId('memory-remote-auto').check();
    await remote.getByTestId('memory-remote-save').click();
    await expect(remote.getByTestId('memory-remote-error')).toHaveCount(0);
    await saveNote('第四版内容');
    await expect.poll(() => commitCount(fixture.bare), { timeout: 60_000 }).toBe(pushed + 1);

    // 远程 5：指到不存在的裸仓库再上传，分步写出卡在哪一步。
    await remote.getByTestId('memory-remote-auto').uncheck();
    await url.fill(pathToFileURL(join(fixture.root, '没有这个仓库.git')).href);
    await remote.getByTestId('memory-remote-save').click();
    await remote.getByTestId('memory-remote-push').click();
    await expect(result).toHaveAttribute('data-status', 'error', { timeout: 60_000 });
    await expect(result.getByRole('alert')).toContainText('没能上传：');
    await expect(
      remote.getByTestId('memory-remote-steps').locator('li[data-status="failed"]'),
    ).not.toHaveCount(0);
  } finally {
    await electronApp.close();
    // 真实用户目录里会被写的那几样，修改时间一样都没变。记忆仓库别的会话也在写，
    // 变了只打出来给人核对（这套没有一处设置指向它），不让用例因此挂掉。
    const after = mtimes();
    const changed = REAL_TARGETS.filter((path) => after[path] !== before[path]);
    console.log('真实目录修改时间有变的：', changed.length === 0 ? '无' : changed.join('、'));
    expect(changed.filter((path) => !path.startsWith(MEMORY_REPO))).toEqual([]);
    // 测试自建的临时目录收尾时删掉。
    rmSync(fixture.root, { recursive: true, force: true });
  }
});
