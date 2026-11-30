// 覆盖：全部
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test';
import { acquireMachineE2ELock, releaseMachineE2ELock } from './helpers/e2eLock.mjs';

const shellEntry = fileURLToPath(new URL('../../apps/shell/dist/main.js', import.meta.url));
const electronExecutable = createRequire(import.meta.url)('electron') as string;
// 产物开关：环境变量给的是打包 exe 就用它起两实例，没给照旧源码态（与 launchApp 同一变量）。
const productExe = process.env['FENG_E2E_EXE'];

function shellEnv(dataDir: string): Record<string, string> {
  return {
    ...Object.fromEntries(
      Object.entries(process.env).filter(
        (entry): entry is [string, string] => entry[1] !== undefined,
      ),
    ),
    FENG_DATA_DIR: dataDir,
    FENG_E2E_FAKE_MEMBERS: '1',
    FENG_MARVIS_FAKE: '1',
    FENG_ALLOW_SOURCE_CLIENT: '1',
    FENG_E2E_HIDDEN: '1',
    FENG_TEST_NOTIFY: '1',
    FENG_TEST_PLUGINS: '0',
  };
}

async function launchWindow(dataDir: string): Promise<ElectronApplication> {
  await acquireMachineE2ELock({
    name: 'feng-app-start-lock-v1',
    label: '应用启动名额',
    timeoutMs: 5 * 60_000,
    pollMs: 500,
    logMs: 30_000,
  });
  let app: ElectronApplication | undefined;
  try {
    app = await electron.launch(
      productExe !== undefined
        ? { executablePath: productExe, env: shellEnv(dataDir) }
        : { args: [shellEntry], env: shellEnv(dataDir) },
    );
    console.log(`[e2e][单实例] 起的是：${productExe ?? electronExecutable + ' ' + shellEntry}`);
    await expect
      .poll(() => app?.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length) ?? 0, {
        timeout: 30_000,
      })
      .toBe(1);
    return app;
  } catch (error) {
    await app?.close().catch(() => undefined);
    throw error;
  } finally {
    await releaseMachineE2ELock();
  }
}

function secondInstance(dataDir: string): ChildProcess {
  // 产物态第二实例也是同一个 exe 再点一次；源码态照旧用 electron + 主脚本。
  return spawn(productExe ?? electronExecutable, productExe !== undefined ? [] : [shellEntry], {
    env: shellEnv(dataDir),
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function waitForExit(
  child: ChildProcess,
  timeoutMs: number,
): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('第二次启动没有在 15 秒内退出'));
    }, timeoutMs);
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal });
    });
  });
}

function recycleDir(dir: string): void {
  try {
    const escaped = dir.replaceAll("'", "''");
    execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        "Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory('" +
          escaped +
          "', 'OnlyErrorDialogs', 'SendToRecycleBin')",
      ],
      { stdio: 'ignore' },
    );
  } catch (error) {
    console.warn('[e2e] 临时数据目录没送进回收站：' + dir, error);
  }
}

test('同一数据目录第二次启动退出，只保留并恢复聚焦原窗口', async () => {
  test.setTimeout(120_000);
  const dataDir = mkdtempSync(join(tmpdir(), 'pa-e2e-single-'));
  let first: ElectronApplication | undefined;
  let second: ChildProcess | undefined;
  try {
    first = await launchWindow(dataDir);
    const before = await first.evaluate(({ app, BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0];
      window?.hide();
      return {
        userData: app.getPath('userData'),
        windowId: window?.id,
        windowCount: BrowserWindow.getAllWindows().length,
      };
    });
    expect(before.userData).toBe(dataDir);
    expect(before.windowCount).toBe(1);
    await expect
      .poll(
        () =>
          first?.evaluate(
            ({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isVisible() ?? true,
          ) ?? true,
      )
      .toBe(false);

    second = secondInstance(dataDir);
    const exit = await waitForExit(second, 15_000);

    expect(exit).toEqual({ code: 0, signal: null });
    await expect
      .poll(() =>
        first?.evaluate(({ BrowserWindow }) => {
          const windows = BrowserWindow.getAllWindows();
          return {
            count: windows.length,
            id: windows[0]?.id,
            visible: windows[0]?.isVisible() ?? false,
            focused: windows[0]?.isFocused() ?? false,
          };
        }),
      )
      .toEqual({ count: 1, id: before.windowId, visible: true, focused: true });
  } finally {
    if (second?.exitCode === null) {
      second.kill();
    }
    await first?.close().catch(() => undefined);
    recycleDir(dataDir);
  }
});

test('不同数据目录各自启动，各保留一个窗口', async () => {
  test.setTimeout(120_000);
  const firstDir = mkdtempSync(join(tmpdir(), 'pa-e2e-single-a-'));
  const secondDir = mkdtempSync(join(tmpdir(), 'pa-e2e-single-b-'));
  let first: ElectronApplication | undefined;
  let second: ElectronApplication | undefined;
  try {
    first = await launchWindow(firstDir);
    second = await launchWindow(secondDir);
    const [firstState, secondState] = await Promise.all([
      first.evaluate(({ app, BrowserWindow }) => ({
        userData: app.getPath('userData'),
        pid: process.pid,
        windowCount: BrowserWindow.getAllWindows().length,
      })),
      second.evaluate(({ app, BrowserWindow }) => ({
        userData: app.getPath('userData'),
        pid: process.pid,
        windowCount: BrowserWindow.getAllWindows().length,
      })),
    ]);
    expect(firstState.userData).toBe(firstDir);
    expect(secondState.userData).toBe(secondDir);
    expect(firstState.userData).not.toBe(secondState.userData);
    expect(firstState.pid).not.toBe(secondState.pid);
    expect(firstState.windowCount).toBe(1);
    expect(secondState.windowCount).toBe(1);
  } finally {
    await first?.close().catch(() => undefined);
    await second?.close().catch(() => undefined);
    recycleDir(firstDir);
    recycleDir(secondDir);
  }
});
