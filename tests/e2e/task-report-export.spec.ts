// 覆盖：plugins/task-board apps/shell/src/task-handoff-host.ts apps/ui/src/components/settings
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { launchApp, prepareShot, setWindowWidth } from './helpers/appWindow';

import type * as StoreApi from '@feng/store';

// 用真正的 CommonJS require 取存档：Playwright 的 ESM 转换里直接 import @feng/store（包内是 CJS）
// 会撞上 Node 的「模块还没链接」错误，本机 Node 22/24 都一样。
const require = createRequire(import.meta.url);
const { openStore, createTaskCenterStore } = require('@feng/store') as typeof StoreApi;

/**
 * 任务报告、任务日记和单件资料包导出（测试计划那一节）：
 * 隔离数据目录的设置库里先放两件不同成员、已通过的任务（带改动文件和一份真实产物），
 * 任务中心「工作统计与导出」看按成员的统计、三份导出落到临时目录；任务详情打包导出资料；
 * 设置里配好任务日记，重开应用后照样是配好的值，并在那个目录写出今天的日记。
 */

const migrationsDir = fileURLToPath(new URL('../../packages/store/migrations', import.meta.url));

function listAll(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? listAll(full).map((item) => `${name}/${item}`) : [name];
  });
}

function seedTasks(dataDir: string, repoDir: string): void {
  const now = Date.now();
  const store = openStore(join(dataDir, 'settings.db'), migrationsDir);
  const center = createTaskCenterStore(store);
  const base = {
    repoPath: repoDir,
    taskType: '修复',
    goal: '端到端造的已通过任务',
    writeScope: ['docs'],
    createdAt: now - 3_600_000,
    startedAt: now - 3_000_000,
    finishedAt: now - 600_000,
    updatedAt: now - 600_000,
  };
  const result = center.save(
    [
      {
        ...base,
        id: 't-report-a',
        title: '整理导航文档',
        status: 'accepted',
        lastMemberId: 'member-a',
        submission: {
          summary: '导航改完，导航图放在 out 下',
          changedFiles: ['docs/导航.md'],
          artifacts: [{ path: 'out/导航图.md', description: '导航图', type: '文件' }],
        },
      },
      {
        ...base,
        id: 't-report-b',
        title: '补路由说明',
        status: 'accepted',
        lastMemberId: 'member-b',
        submission: { summary: '路由说明补完', changedFiles: ['docs/路由.md'], artifacts: [] },
      },
    ],
    null,
  );
  store.close();
  if (!result.ok) throw new Error(`任务没写进设置库：${result.conflicts.join('、')}`);
}

/** 报告导出走浏览器下载：主进程把下载直接存到导出目录，不弹保存框。 */
/** 下载落盘后的结果：文件名和 Electron 报的终态（completed / cancelled / interrupted）。 */
interface SavedDownload {
  readonly name: string;
  readonly state: string;
}

type DownloadLog = typeof globalThis & { __reportDownloads?: SavedDownload[] };

/**
 * 网页里点「导出」存成的文件都落到 dir。Chromium 先写临时文件、下完才改成正式名字，
 * 所以另记每个下载的终态：断言前先等这几个都到终态，不在下载还没写完时就数目录。
 */
async function saveDownloadsTo(electronApp: ElectronApplication, dir: string): Promise<void> {
  await electronApp.evaluate(({ session }, target) => {
    const log: SavedDownload[] = [];
    (globalThis as DownloadLog).__reportDownloads = log;
    session.defaultSession.on('will-download', (_event, item) => {
      item.setSavePath(`${target}/${item.getFilename()}`);
      item.once('done', (_done, state) => {
        log.push({ name: item.getFilename(), state });
      });
    });
  }, dir);
}

/** 到现在为止下完（不论成没成）的下载。 */
async function savedDownloads(electronApp: ElectronApplication): Promise<SavedDownload[]> {
  return electronApp.evaluate(() => [...((globalThis as DownloadLog).__reportDownloads ?? [])]);
}

async function openTaskCenterPage(page: Page) {
  await page.getByRole('button', { name: '任务中心', exact: true }).click();
  const center = page.locator('.tc-reports').first();
  await expect(center).toBeAttached();
}

async function openDiarySettings(page: Page) {
  await page.keyboard.press('Control+Comma');
  await expect(page.getByRole('dialog', { name: '设置' })).toBeVisible();
  await page.getByPlaceholder('搜索设置').fill('任务日记');
  const dir = page.locator('[data-settings-key="taskCenter.diaryDirectory"]');
  const auto = page.locator('[data-settings-key="taskCenter.autoDiary"]');
  await expect(dir).toBeVisible();
  return { dir, auto };
}

test('任务中心工作统计按成员、三份报告导出、单件资料包导出、任务日记配好重开还在并写出日记', async () => {
  test.setTimeout(300_000);
  const root = mkdtempSync(join(tmpdir(), 'pa-e2e-report-'));
  const dataDir = join(root, 'data');
  const repoDir = join(root, 'repo');
  const reportDir = join(root, '报告');
  const packDir = join(root, '资料包');
  const diaryDir = join(root, '日记');
  for (const dir of [
    dataDir,
    join(repoDir, 'docs'),
    join(repoDir, 'out'),
    reportDir,
    packDir,
    diaryDir,
  ]) {
    mkdirSync(dir, { recursive: true });
  }
  writeFileSync(join(repoDir, 'docs', '导航.md'), '# 导航\n', 'utf8');
  writeFileSync(join(repoDir, 'docs', '路由.md'), '# 路由\n', 'utf8');
  writeFileSync(join(repoDir, 'out', '导航图.md'), '# 导航图\n首页 → 文档 → 接口\n', 'utf8');
  try {
    // 先起一次让基座建好设置库，再关掉写任务进去：设置库的表由基座迁移建。
    let launched = await launchApp({ useTempDataDir: false, env: { FENG_DATA_DIR: dataDir } });
    await expect(launched.page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await launched.electronApp.close();
    seedTasks(dataDir, repoDir);

    launched = await launchApp({ useTempDataDir: false, env: { FENG_DATA_DIR: dataDir } });
    let { electronApp, page } = launched;
    try {
      await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
      await setWindowWidth(electronApp, 1520);
      await prepareShot({ electronApp, page, theme: 'light', width: 1440 });
      await saveDownloadsTo(electronApp, reportDir);

      // 1、2：工作统计与导出——按成员各一行，三份全文导出到临时目录，都不是空的，没有报错。
      await openTaskCenterPage(page);
      const reports = page.locator('details.tc-reports');
      await reports.locator('summary').click();
      await expect(reports).toContainText('member-a：1 件，通过 1 件');
      await expect(reports).toContainText('member-b：1 件，通过 1 件');
      for (const name of ['导出全部任务汇总', '导出改动清单', '导出今日工作记录']) {
        await reports.getByRole('button', { name }).click();
        await expect(reports.getByRole('button', { name })).toBeEnabled({ timeout: 30_000 });
      }
      // 有报错就把原文带进失败信息；用软断言，报告导不出时后面的资料包和日记照样往下验。
      expect.soft(await reports.getByRole('alert').allTextContents()).toEqual([]);
      // 按钮变回能点时文件可能还在写：等三个下载都到终态，再看是不是都下完、目录里是不是三份。
      await expect.poll(async () => (await savedDownloads(electronApp)).length).toBe(3);
      expect
        .soft((await savedDownloads(electronApp)).map((item) => item.state))
        .toEqual(['completed', 'completed', 'completed']);
      expect.soft(readdirSync(reportDir).filter((name) => name.endsWith('.md'))).toHaveLength(3);
      for (const name of readdirSync(reportDir)) {
        expect.soft(readFileSync(join(reportDir, name), 'utf8').trim()).not.toBe('');
      }
      const summary = join(reportDir, '风-全部任务汇总.md');
      if (existsSync(summary)) {
        expect.soft(readFileSync(summary, 'utf8')).toContain('整理导航文档');
      }

      // 3：打开带产物的那件，打包导出资料；系统选文件夹的窗口换成直接回导出目录。
      await electronApp.evaluate(({ dialog }, value) => {
        dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [value] });
      }, packDir);
      // 已通过的件收在「已结束」里，先展开。
      await page.getByRole('button', { name: /已结束 · 2 件/ }).click();
      await page
        .getByRole('button', { name: /整理导航文档/ })
        .first()
        .click();
      await page.locator('summary', { hasText: '详细要求和改动' }).first().click();
      await page.getByRole('button', { name: '打包导出这项任务的资料' }).click();
      const note = page.locator('.tc-files[role="status"]');
      await expect(note).toContainText(/已导出到 .+，复制了 \d+ 个文件/, { timeout: 30_000 });
      const packed = listAll(packDir);
      for (const doc of ['任务卡.md', '会话.md', '交付清单.md']) {
        expect(packed.some((item) => item.endsWith(doc))).toBe(true);
      }
      // 产物副本放在「产物」文件夹里，目录结构和工作目录一样。
      expect.soft(packed).toContain('产物/out/导航图.md');
      expect.soft(await note.textContent()).not.toContain('没能复制');

      // 4：设置里配任务日记，关了重开还是这样。
      let diary = await openDiarySettings(page);
      await diary.dir.locator('input').fill(diaryDir);
      await diary.dir.locator('input').press('Enter');
      await diary.auto.getByRole('switch', { name: '自动写日记' }).click();
      await expect
        .poll(() =>
          page.evaluate(async () => {
            const values = (await window.fengApp.getSettings()).values;
            return [values['taskCenter.diaryDirectory'], values['taskCenter.autoDiary']];
          }),
        )
        .toEqual([diaryDir, true]);
      await page.keyboard.press('Escape');
      diary = await openDiarySettings(page);
      await expect(diary.dir.locator('input')).toHaveValue(diaryDir);
      await expect(diary.auto.getByRole('switch', { name: '自动写日记' })).toBeChecked();
      await page.keyboard.press('Escape');
    } finally {
      await electronApp.close();
    }

    // 重开应用：任务日记的设置还在，开起来几秒后在那个目录写出今天的日记。
    ({ electronApp, page } = await launchApp({
      useTempDataDir: false,
      env: { FENG_DATA_DIR: dataDir },
    }));
    try {
      await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
      const diary = await openDiarySettings(page);
      await expect(diary.dir.locator('input')).toHaveValue(diaryDir);
      await expect(diary.auto.getByRole('switch', { name: '自动写日记' })).toBeChecked();
      await page.keyboard.press('Escape');
      await expect
        .poll(() => readdirSync(diaryDir).filter((name) => name.endsWith('.md')).length, {
          timeout: 30_000,
        })
        .toBeGreaterThan(0);
      const written = readdirSync(diaryDir).find((name) => name.endsWith('.md')) ?? '';
      expect(readFileSync(join(diaryDir, written), 'utf8').trim()).not.toBe('');
    } finally {
      await electronApp.close();
    }
  } finally {
    // 测试自建的临时目录收尾时删掉。
    rmSync(root, { recursive: true, force: true });
  }
});
