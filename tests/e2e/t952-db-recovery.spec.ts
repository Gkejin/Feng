// 覆盖：apps/base apps/ui/src/components/recovery
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test } from '@playwright/test';
import { launchApp } from './helpers/appWindow';

/** 数据文件夹里找某个文件名：层级由壳算，用例不写死。 */
function findFile(dir: string, name: string): string | null {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      const hit = findFile(full, name);
      if (hit !== null) return hit;
    } else if (entry.name === name) {
      return full;
    }
  }
  return null;
}

/**
 * 等基座真的退干净：关窗口只停界面，基座是另一条常驻进程。
 * 它还没退时再起应用会直接接管那个基座，库根本不会重开，坏库恢复也就测不到。
 */
async function waitForBaseExit(dataDir: string): Promise<void> {
  const deadline = Date.now() + 30_000;
  for (;;) {
    const file = findFile(dataDir, '基座地址.json');
    if (file === null) return;
    const raw = JSON.parse(readFileSync(file, 'utf8')) as { pid?: unknown };
    const pid = raw.pid;
    if (typeof pid !== 'number') return;
    let alive = true;
    try {
      process.kill(pid, 0);
    } catch {
      alive = false;
    }
    if (!alive) return;
    if (Date.now() > deadline) throw new Error('基座没在 30 秒内退出，坏库恢复测不了');
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

test('坏库自动从备份恢复：横幅只留一个「知道了」，点后收起', async () => {
  test.setTimeout(180_000);
  const first = await launchApp({ useTempDataDir: true });
  const dataDir = first.dataDir;
  if (dataDir === undefined) throw new Error('没拿到数据文件夹');
  let firstClosed = false;
  try {
    await expect(first.page.locator('.statusbar')).toBeVisible({ timeout: 90_000 });
    await first.electronApp.close();
    firstClosed = true;
    await waitForBaseExit(dataDir);

    // 正常跑过一次就该有一份备份：这是「自动从备份恢复」的前提。
    const dbPath = findFile(dataDir, 'settings.db');
    if (dbPath === null) throw new Error('没找到设置库');
    const backupDir = join(dirname(dbPath), '备份');
    expect(existsSync(backupDir)).toBe(true);
    expect(readdirSync(backupDir).filter((name) => name.startsWith('settings-'))).not.toHaveLength(
      0,
    );

    // 故意写坏库：覆盖成 16 KB 野数据，连 -wal / -shm 一起清掉。
    // 只改主库不行：WAL 还在时 SQLite 把坏主库当空库、拿 WAL 里的数据照常开起来，恢复那条路根本不会走。
    for (const suffix of ['-wal', '-shm']) rmSync(dbPath + suffix, { force: true });
    writeFileSync(dbPath, Buffer.alloc(16 * 1024, 0x7a));

    const second = await launchApp({ useTempDataDir: false, env: { FENG_DATA_DIR: dataDir } });
    try {
      const banner = second.page.getByTestId('recovery-banner');
      await expect(banner).toBeVisible({ timeout: 90_000 });
      await expect(banner).toHaveAttribute('data-mode', 'db-restored');
      await expect(second.page.getByTestId('recovery-banner-title')).toHaveText('已从备份恢复');
      // 用户定的：只报一件事，横幅上只能有一个按钮。
      await expect(banner.getByRole('button')).toHaveCount(1);
      await expect(banner.getByRole('button')).toHaveText(['知道了']);
      await expect(banner.getByTestId('recovery-dismiss')).toBeVisible();

      await banner.getByTestId('recovery-dismiss').click();
      await expect(banner).toBeHidden();
      // 收起之后应用照常能用。
      await expect(second.page.locator('.statusbar')).toBeVisible({ timeout: 30_000 });
    } finally {
      await second.electronApp.close();
    }
  } finally {
    if (!firstClosed) await first.electronApp.close().catch(() => undefined);
  }
});
