// 覆盖：plugins/sample-panel
import { readFile, stat, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { launchApp, setWindowWidth } from './helpers/appWindow';

const serverFile = fileURLToPath(
  new URL('../../plugins/sample-panel/server/index.mjs', import.meta.url),
);
const panelProbe = fileURLToPath(
  new URL('../../plugins/sample-panel/client/panel.json', import.meta.url),
);

/**
 * 记下文件原样，返回还原函数：内容和修改时间都回到原样。只还原内容的话，
 * 下一次 e2e 开跑前的产物新旧检查会把示例面板当成改过的界面源码，报「产物比源码旧」。
 */
async function snapshot(file: string): Promise<() => Promise<void>> {
  const text = await readFile(file, 'utf8');
  const { atime, mtime } = await stat(file);
  return async () => {
    await writeFile(file, text);
    await utimes(file, atime, mtime);
  };
}

function readyCount(log: string): number {
  return log.split(/\r?\n/).filter((line) => line.includes('ready port=')).length;
}

function readyPort(log: string): string {
  return /port=(\d+)/.exec(log)?.[1] ?? '';
}

test('客户端改动不重装服务端，服务端改动才真重载，基座 PID 不变', async () => {
  const originalServer = await readFile(serverFile, 'utf8');
  const restoreServer = await snapshot(serverFile);
  const restoreProbe = await snapshot(panelProbe);
  const { electronApp, page, dataDir } = await launchApp({ samplePanel: true });
  try {
    await setWindowWidth(electronApp, 1320);
    const before = await page.evaluate(() => window.fengApp.getHostStatus());
    const logFile = join(dataDir ?? '', 'sample-panel', 'panel.log');
    await expect
      .poll(async () => readyCount(await readFile(logFile, 'utf8')), { timeout: 5000 })
      .toBeGreaterThan(0);
    const beforeLog = await readFile(logFile, 'utf8');
    const readyBefore = readyCount(beforeLog);
    const portBefore = readyPort(beforeLog);

    await writeFile(panelProbe, '{"text":"只换界面"}\n');
    await page.waitForTimeout(1200);
    const clientLog = await readFile(logFile, 'utf8');
    expect(readyCount(clientLog)).toBe(readyBefore);
    expect(readyPort(clientLog)).toBe(portBefore);
    expect((await page.evaluate(() => window.fengApp.getHostStatus())).pid).toBe(before.pid);

    await writeFile(serverFile, `${originalServer}\n// hot reload server probe\n`);
    await expect
      .poll(async () => readyCount(await readFile(logFile, 'utf8')), { timeout: 5000 })
      .toBeGreaterThan(readyBefore);
    expect((await page.evaluate(() => window.fengApp.getHostStatus())).pid).toBe(before.pid);
  } finally {
    await restoreServer();
    await restoreProbe();
    await electronApp.close();
  }
});

test('改插件界面文件后 2 秒内 iframe 换新文字，基座不重启', async () => {
  const panelHtml = fileURLToPath(
    new URL('../../plugins/sample-panel/client/index.html', import.meta.url),
  );
  const original = await readFile(panelHtml, 'utf8');
  const restoreHtml = await snapshot(panelHtml);
  const { electronApp, page } = await launchApp({ samplePanel: true });
  try {
    await setWindowWidth(electronApp, 1320);
    const before = await page.evaluate(() => window.fengApp.getHostStatus());
    await expect(
      page.frameLocator('iframe[title="示例面板"]').first().getByText('示例面板已就绪'),
    ).toBeVisible();

    await writeFile(panelHtml, original.replace('示例面板已就绪', '热重载已生效'));

    await expect(
      page.frameLocator('iframe[title="示例面板"]').first().getByText('热重载已生效'),
    ).toBeVisible({ timeout: 2000 });
    const after = await page.evaluate(() => window.fengApp.getHostStatus());
    expect(after.pid).toBe(before.pid);
  } finally {
    await restoreHtml();
    await electronApp.close();
  }
});
