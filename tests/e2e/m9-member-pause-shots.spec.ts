// 覆盖：全部
import { expect, test } from '@playwright/test';
import { SHOT_WIDTHS, THEMES } from './helpers/appWindow';
import {
  captureShot,
  createShotGroup,
  launchShotApp,
  prepareShotFrame,
  sendShotMessage,
  SHOT_MEMBERS,
  SHOT_SESSIONS,
  shotOutputDir,
  startShotSession,
} from './helpers/shotFixture';

for (const scenario of [
  { name: '没在回话', busy: false },
  { name: '正在回话', busy: true },
] as const) {
  test(`截图：S29c 成员恢复提示（${scenario.name}）· 浅深两色 · 1280 与 1024`, async () => {
    test.setTimeout(300_000);
    const shotDir = await shotOutputDir('成员暂停');
    const { electronApp, page } = await launchShotApp();
    try {
      await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
      const groupId = `g-pause-shot-${scenario.name}`;
      await createShotGroup(page, groupId);
      const [mainMember] = SHOT_MEMBERS;
      const memberA = page.locator(`[data-member-id="${mainMember.id}"]`);
      const pauseBtn = memberA.getByRole('button', { name: `暂停 ${mainMember.label} 这一轮` });
      const resumeBtn = memberA.getByRole('button', { name: `恢复 ${mainMember.label}` });
      const noticeTextByTheme: Record<string, string> = {};

      for (const theme of THEMES) {
        for (const width of SHOT_WIDTHS) {
          const sessionId = `s-pause-${scenario.name}-${theme}-${width}`;
          await startShotSession(page, groupId, sessionId);
          const sessionRow = page
            .locator('.session-item')
            .filter({ hasText: SHOT_SESSIONS[0].title })
            .last();
          await expect(sessionRow).toBeVisible();
          await sessionRow.click();
          if (scenario.busy) {
            // 发一句真用的话后不等回复，暂停时这一轮还在回话。
            await sendShotMessage(page, sessionId, false);
            await expect(memberA).toContainText('在回话');
          } else {
            // 没发过话，成员空闲，暂停时没有正在回的那一轮。
            await expect(memberA).toContainText('空闲');
          }
          await prepareShotFrame({ electronApp, page, theme, width });

          await memberA.hover();
          await expect(pauseBtn).toBeVisible();
          await pauseBtn.click();
          await expect(memberA).toContainText('暂停中');
          await memberA.hover();
          await resumeBtn.click();

          const notice = page.locator('.app-notice').filter({ hasText: '已恢复，停了' });
          await expect(notice).toBeVisible();
          const text = await notice.locator('.app-notice-text').innerText();
          expect(text).toContain('停了不到 1 分钟');
          expect(text.includes('暂停时那一轮没回完')).toBe(scenario.busy);
          noticeTextByTheme[theme] = text;
          await captureShot({
            page,
            dir: shotDir,
            subject: `成员恢复提示-${scenario.name}`,
            theme,
            width,
          });
          await notice.getByRole('button', { name: '关上' }).click();
        }
      }
      expect(noticeTextByTheme['dark']).toBe(noticeTextByTheme['light']);
    } finally {
      await electronApp.close();
    }
  });
}
