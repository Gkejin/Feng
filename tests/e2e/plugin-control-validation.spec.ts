// 覆盖：plugins/sample-panel
import { expect, test } from '@playwright/test';
import { launchApp } from './helpers/appWindow';

test('preload 自己拦掉非法插件动作与编号，命令到不了基座', async () => {
  const { electronApp, page } = await launchApp();
  const stderrChunks: string[] = [];
  const child = electronApp.process();
  const onStderr = (chunk: Buffer): void => {
    stderrChunks.push(chunk.toString());
  };
  child.stderr?.on('data', onStderr);
  try {
    await expect
      .poll(() => page.evaluate(() => window.fengApp.getHostStatus()))
      .toMatchObject({ connected: true });

    await expect(
      page.evaluate(() => window.fengApp.controlPlugin('plugin:reload' as never, 'sample-panel')),
    ).rejects.toThrow(/插件动作不在白名单里/);

    await expect(
      page.evaluate(() => window.fengApp.controlPlugin('plugin:load', '../sample-panel')),
    ).rejects.toThrow(/插件编号不合法/);

    await expect(
      page.evaluate(() => window.fengApp.controlPlugin('plugin:load', 'a'.repeat(65))),
    ).rejects.toThrow(/插件编号不合法/);

    await page.waitForTimeout(300);
    const stderr = stderrChunks.join('');
    expect(stderr).not.toContain('../sample-panel');
    expect(stderr).not.toContain('plugin:reload');
    expect(stderr).not.toContain('a'.repeat(65));
  } finally {
    child.stderr?.off('data', onStderr);
    await electronApp.close();
  }
});
