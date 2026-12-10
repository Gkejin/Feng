// 覆盖：plugins/sample-panel
import { execFileSync } from 'node:child_process';
import { readFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { launchApp, setWindowWidth } from './helpers/appWindow';

function listeningPorts(): string[] {
  const output = execFileSync('netstat', ['-ano', '-p', 'TCP'], { encoding: 'utf8' });
  return output
    .split(/\r?\n/)
    .filter((row) => row.includes('LISTENING'))
    .map((row) => row.trim().split(/\s+/)[1] ?? '')
    .filter((address) => address.startsWith('127.0.0.1:'));
}

async function logText(path: string): Promise<string> {
  return readFile(path, 'utf8');
}

async function lineCount(path: string): Promise<number> {
  return (await logText(path)).split('\n').filter((line) => line !== '').length;
}

test('卸载插件后定时器停、端口释放、日志文件可删并可重建', async () => {
  // 插件日志落在内核下发的插件数据目录：随窗口壳算出的数据根目录走，不写回插件代码目录。
  const { electronApp, page, dataDir } = await launchApp({ samplePanel: true });
  const logFile = join(dataDir ?? '', 'sample-panel', 'panel.log');
  try {
    await setWindowWidth(electronApp, 1320);
    await expect(
      page.frameLocator('iframe[title="示例面板"]').first().getByText('示例面板已就绪'),
    ).toBeVisible();

    let address = '';
    await expect
      .poll(
        async () => {
          const match = /port=(\d+)/.exec(await logText(logFile));
          address = match === null ? '' : `127.0.0.1:${match[1]}`;
          return address;
        },
        { timeout: 5000 },
      )
      .not.toBe('');
    expect(listeningPorts()).toContain(address);

    const before = await lineCount(logFile);
    await expect
      .poll(async () => (await lineCount(logFile)) > before, { timeout: 5000 })
      .toBe(true);

    await page.evaluate(async () => {
      await window.fengApp.controlPlugin('plugin:unload', 'sample-panel');
    });
    await expect(page.locator('iframe[title="示例面板"]')).toHaveCount(0);

    // 卸载后定时器该停：观察一个安静窗口——行数连续 1.2 秒不变才算停，
    // 还在涨就把窗口起点推后，窗口永远到不了，轮询超时判红。不用固定毫秒硬等。
    const afterUnload = await lineCount(logFile);
    let previous = afterUnload;
    let stableSince = Date.now();
    await expect
      .poll(
        async () => {
          const now = await lineCount(logFile);
          if (now !== previous) {
            previous = now;
            stableSince = Date.now();
          }
          return now === afterUnload && Date.now() - stableSince >= 1200;
        },
        { timeout: 6000, message: '卸载后定时器仍在写日志' },
      )
      .toBe(true);
    expect(listeningPorts()).not.toContain(address);

    await rm(logFile);
    await expect(stat(logFile)).rejects.toBeTruthy();

    await page.evaluate(async () => {
      await window.fengApp.controlPlugin('plugin:load', 'sample-panel');
    });
    await expect(
      page.frameLocator('iframe[title="示例面板"]').first().getByText('示例面板已就绪'),
    ).toBeVisible();
    await expect
      .poll(async () => (await logText(logFile)).includes('port='), { timeout: 5000 })
      .toBe(true);
  } finally {
    await electronApp.close();
  }
});
