// 覆盖：plugins/sample-panel
import { expect, test, type ElectronApplication } from '@playwright/test';
import { launchApp } from './helpers/appWindow';

type TestWindow = Window & {
  fengApp: Window['fengApp'] & {
    firePluginTestEvent(
      event: 'sample/notify' | 'sample/member-activity',
      payload: Record<string, unknown>,
    ): Promise<readonly unknown[]>;
  };
};

interface DebugState {
  readonly wakeLock: {
    readonly enabled: boolean;
    readonly id: number | null;
    readonly activeMembers: readonly string[];
  };
}

function readDebug(electronApp: ElectronApplication): Promise<DebugState | undefined> {
  return electronApp.evaluate(
    () =>
      (
        globalThis as typeof globalThis & {
          __fengAppDebug?: DebugState;
        }
      ).__fengAppDebug,
  );
}

test('示例插件空闲假信号驱动真实唤醒锁申请与释放', async () => {
  // 假信号由示例插件发：它只在测试里按需装（4078326 起），不装就报「不在清单里」
  const { electronApp, page } = await launchApp({ samplePanel: true });
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    // 示例插件不在必需组，握手之后才装（scheduleDeferredPlugins）：「已连接」时它可能还没装好，
    // 这时发事件会回「还没加载」。界面拿到它的面板说明基座已经把它装上，再往下发。
    await expect(page.locator('iframe[title="示例面板"]').first()).toBeAttached();
    await page.evaluate(async () => {
      await window.fengApp.patchSettings({ 'wakeLock.enabled': true });
    });
    await expect.poll(async () => (await readDebug(electronApp))?.wakeLock.enabled).toBe(true);

    await page.evaluate(async () => {
      await (window as unknown as TestWindow).fengApp.firePluginTestEvent(
        'sample/member-activity',
        { memberId: 'm1', active: true },
      );
    });
    await expect
      .poll(async () => (await readDebug(electronApp))?.wakeLock.id ?? null)
      .not.toBeNull();
    const heldId = (await readDebug(electronApp))?.wakeLock.id;
    expect(typeof heldId).toBe('number');
    const started = await electronApp.evaluate(
      ({ powerSaveBlocker }, id) => powerSaveBlocker.isStarted(id),
      heldId!,
    );
    expect(started).toBe(true);

    await page.evaluate(async () => {
      await (window as unknown as TestWindow).fengApp.firePluginTestEvent(
        'sample/member-activity',
        { memberId: 'm1', active: false },
      );
    });
    await expect.poll(async () => (await readDebug(electronApp))?.wakeLock.id ?? null).toBeNull();
    expect(
      await electronApp.evaluate(
        ({ powerSaveBlocker }, id) => powerSaveBlocker.isStarted(id),
        heldId!,
      ),
    ).toBe(false);

    await page.evaluate(async () => {
      await window.fengApp.patchSettings({ 'wakeLock.enabled': false });
      await (window as unknown as TestWindow).fengApp.firePluginTestEvent(
        'sample/member-activity',
        { memberId: 'm2', active: true },
      );
    });
    await expect.poll(async () => (await readDebug(electronApp))?.wakeLock.id ?? null).toBeNull();
  } finally {
    await electronApp.close();
  }
});
