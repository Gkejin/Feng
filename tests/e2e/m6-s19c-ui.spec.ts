// 覆盖：plugins/health apps/ui/src/components/health
import { expect, test, type Page } from '@playwright/test';
import { launchApp } from './helpers/appWindow';

const FAKE = { id: 'fake-member', label: '假成员（M5）' };

async function groups(page: Page, payload: Record<string, unknown>): Promise<void> {
  await page.evaluate(async (body) => {
    await window.fengApp.groupsCommand(body);
  }, payload);
}

async function say(page: Page, words: string): Promise<void> {
  const composer = page.getByRole('textbox', { name: '消息输入框' });
  await composer.fill(words);
  await composer.press('Enter');
  await expect(composer).toHaveValue('');
}

/** 三处：发言人栏不折行、停写禁用输入、还原菜单贴着按钮。 */
test('S19c 发言人栏、停写禁用与还原菜单位置', async () => {
  test.setTimeout(180000);
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await groups(page, { op: 'createGroup', id: 'g-s19c', name: 'S19c', members: [FAKE] });
    // createGroup 不切当前群，切过去标题才是 S19c
    await groups(page, { op: 'switchGroup', groupId: 'g-s19c' });
    await expect(page.getByRole('heading', { name: 'S19c' })).toBeVisible();
    await groups(page, { op: 'createSession', groupId: 'g-s19c' });
    const sessionId = await electronApp.evaluate(() => {
      const debug = (
        globalThis as typeof globalThis & {
          __fengAppDebug?: { groupStates?: { sessionId?: string }[] };
        }
      ).__fengAppDebug;
      return debug?.groupStates?.slice(-1)[0]?.sessionId ?? '';
    });
    await groups(page, {
      op: 'message',
      sessionId,
      id: 'app-health-s19c',
      memberId: 'app',
      role: 'app',
      text: '这台电脑上第一次打开。',
    });
    const appName = page.locator('.entry.is-app .entry-side b').first();
    await expect(appName).toHaveText('风');
    for (const size of [150, 200]) {
      await page.evaluate(
        (value) => window.fengApp.patchSettings({ 'reading.fontSize': value }),
        size,
      );
      await expect
        .poll(() =>
          page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).fontSize)),
        )
        .toBeGreaterThan(16);
      const single = await appName.evaluate((element) => {
        const style = getComputedStyle(element);
        return {
          whiteSpace: style.whiteSpace,
          fits: element.scrollWidth <= element.clientWidth + 1,
          height: element.getBoundingClientRect().height,
          lineHeight: parseFloat(style.lineHeight),
        };
      });
      // 字放大后四字可以换行，但每个字都得排出来，不能被槽宽裁掉。
      expect(single.whiteSpace).toBe('normal');
      expect(single.fits).toBe(true);
      expect(single.height).toBeLessThanOrEqual(single.lineHeight * 2 + 1);
    }
    await say(page, 'm6-kinds compact');
    const user = page.locator('[data-entry="user"]').last();
    await user.hover();
    const trigger = page.locator('.user-actions button[aria-label^="回到这句之前"]').first();
    await trigger.click();
    const popover = page.locator('.restore-popover');
    await expect(popover).toBeVisible();
    const box = await popover.boundingBox();
    const anchor = await trigger.boundingBox();
    expect(box).not.toBeNull();
    expect(anchor).not.toBeNull();
    if (box !== null && anchor !== null) {
      expect(box.x).toBeGreaterThan(80);
      expect(box.y).toBeGreaterThan(0);
      expect(Math.abs(box.x + box.width - (anchor.x + anchor.width))).toBeLessThan(40);
      expect(Math.abs(box.y - anchor.y)).toBeLessThan(400);
    }
    await page.keyboard.press('Escape');

    // 停写：宿主发一份 storageFault，发送按钮禁用、占位字换成断盘提示；恢复后回到原提示。
    const sendFault = async (on: boolean): Promise<void> => {
      await electronApp.evaluate(({ BrowserWindow }, enabled) => {
        BrowserWindow.getAllWindows()[0]?.webContents.send('portable:state-changed', {
          dataRoot: '',
          logsDir: '',
          programRoot: '',
          computerName: '测试机',
          openKind: 'same-computer',
          previousComputerName: null,
          driveChange: null,
          startMenu: 'present',
          storageFault: enabled
            ? { type: 'store/fault', code: 'EIO', reason: '写不进去', at: Date.now() }
            : null,
          dataBlock: null,
        });
      }, on);
    };
    await sendFault(true);
    const composer = page.getByRole('textbox', { name: '消息输入框' });
    await expect(composer).toHaveAttribute('placeholder', '移动硬盘断开了，暂时发不出去');
    await expect(page.getByRole('button', { name: '发送' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    await sendFault(false);
    await expect(composer).toHaveAttribute('placeholder', '@ 一个成员，或直接说要做什么');
  } finally {
    await electronApp.close();
  }
});
