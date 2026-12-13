// 覆盖：plugins/sample-panel
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { launchApp, setWindowWidth } from './helpers/appWindow';

const serverEntry = fileURLToPath(
  new URL('../../plugins/sample-panel/server/index.mjs', import.meta.url),
);

/**
 * 装载失败探针：先用内核下发的 resources 占一个端口、开一个会写心跳的定时器，
 * 跑半秒让心跳真的落盘，再抛错。端口号和心跳行数落到系统临时目录，
 * 用来断言失败装载把两者都交回了内核（漏一项就分别红在端口和定时器两条断言上）。
 */
function probeSource(portFile: string, tickFile: string): string {
  return `
import { appendFileSync, writeFileSync } from 'node:fs';
export default async function apply(ctx, resources) {
  const listener = await resources.net.listen('127.0.0.1', 0);
  writeFileSync(${JSON.stringify(portFile)}, String(listener.port));
  resources.timer.setInterval(() => {
    appendFileSync(${JSON.stringify(tickFile)}, 'tick\\n');
  }, 100);
  await new Promise((resolve) => setTimeout(resolve, 500));
  throw new Error('故意的装载失败探针');
}
`;
}

function listeningAddresses(): string[] {
  const output = execFileSync('netstat', ['-ano', '-p', 'TCP'], { encoding: 'utf8' });
  return output
    .split(/\r?\n/)
    .filter((row) => row.includes('LISTENING'))
    .map((row) => (row.trim().split(/\s+/)[1] ?? '').replace(/^\[::\]:/, ''));
}

async function tickLines(tickFile: string): Promise<number> {
  try {
    return (await readFile(tickFile, 'utf8')).split('\n').filter((line) => line !== '').length;
  } catch {
    return 0;
  }
}

test('装载失败的插件把端口和定时器交回内核，基座不跟着倒', async () => {
  const original = await readFile(serverEntry, 'utf8');
  const scratch = join(tmpdir(), `assistant-load-failure-${process.pid}`);
  const portFile = join(scratch, 'port.txt');
  const tickFile = join(scratch, 'tick.log');
  await rm(scratch, { recursive: true, force: true });
  await mkdir(scratch, { recursive: true });
  writeFileSync(portFile, '');
  writeFileSync(tickFile, '');

  const { electronApp, page } = await launchApp({ samplePanel: true });
  await setWindowWidth(electronApp, 1320);
  try {
    await expect(
      page.frameLocator('iframe[title="示例面板"]').first().getByText('示例面板已就绪'),
    ).toBeVisible();
    const before = await page.evaluate(() => window.fengApp.getHostStatus());

    await writeFile(serverEntry, probeSource(portFile, tickFile));

    // 探针跑到抛错：面板应当消失，但基座进程号不变
    await expect(page.locator('iframe[title="示例面板"]')).toHaveCount(0);
    const after = await page.evaluate(() => window.fengApp.getHostStatus());
    expect(after.pid).toBe(before.pid);

    const grabbed = Number(await readFile(portFile, 'utf8'));
    expect(Number.isInteger(grabbed) && grabbed > 0).toBe(true);
    // 失败装载占过的端口必须被收回：还在 LISTENING 就是漏了
    await expect
      .poll(() => listeningAddresses().includes(`127.0.0.1:${grabbed}`), {
        timeout: 3000,
        message: '装载失败后端口仍被占用',
      })
      .toBe(false);

    // 心跳先要真的写过几行，再看它停不停：连续 3 次采样不变才算定时器停了
    const started = await tickLines(tickFile);
    expect(started).toBeGreaterThan(0);
    let previous = started;
    let stableRounds = 0;
    await expect
      .poll(
        async () => {
          const now = await tickLines(tickFile);
          stableRounds = now === previous ? stableRounds + 1 : 0;
          previous = now;
          return stableRounds;
        },
        { timeout: 8000, intervals: [200, 400, 400], message: '装载失败后定时器仍在跑' },
      )
      .toBeGreaterThanOrEqual(3);
  } finally {
    await writeFile(serverEntry, original);
    try {
      // 等热重载把正常版本装回来再关窗，别把失败探针留给下一次运行；等超时也照样关窗。
      await expect(
        page.frameLocator('iframe[title="示例面板"]').first().getByText('示例面板已就绪'),
      ).toBeVisible();
    } finally {
      await electronApp.close();
      await rm(scratch, { recursive: true, force: true });
    }
  }
});
