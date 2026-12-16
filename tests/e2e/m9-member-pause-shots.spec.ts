// 覆盖：全部
import { expect, test } from '@playwright/test';

type ShotWindow = Window & {
  fengApp: { groupsCommand(payload: Record<string, unknown>): Promise<unknown> };
};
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
    const { electronApp, page } = await launchShotApp({ holdReplies: scenario.busy });
    try {
      await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
      const groupId = `g-pause-shot-${scenario.name}`;
      await createShotGroup(page, groupId);
      // 新建的群不会自动切过去；成员和对话只渲染当前群，先切到它再点对话行。
      await page.evaluate(async (id) => {
        await (window as unknown as ShotWindow).fengApp.groupsCommand({
          op: 'switchGroup',
          groupId: id,
        });
      }, groupId);
      const [mainMember] = SHOT_MEMBERS;
      // 截图成员只在群名单里、不在成员注册表：左栏「已接入的产品」不列它们（只列接好了的），
      // 暂停、继续走和左栏按钮同一条群命令，这里拍的是恢复提示本身。
      const memberCommand = (op: 'pauseMember' | 'resumeMember'): Promise<void> =>
        page.evaluate(
          async ({ op: commandOp, memberId }) => {
            await (window as unknown as ShotWindow).fengApp.groupsCommand({
              op: commandOp,
              memberId,
            });
          },
          { op, memberId: mainMember.id },
        );
      const noticeTextByTheme: Record<string, string> = {};

      for (const theme of THEMES) {
        for (const width of SHOT_WIDTHS) {
          const sessionId = `s-pause-${scenario.name}-${theme}-${width}`;
          await startShotSession(page, groupId, sessionId);
          // 四档的对话同名（都叫夹具里那条对话名），按标题取会取到上一档那条：按这一档的对话编号认行。
          const sessionRow = page.locator(`[data-session-id="${sessionId}"] .session-item`);
          await expect(sessionRow).toContainText(SHOT_SESSIONS[0].title);
          await expect(sessionRow).toBeVisible();
          await sessionRow.click();
          if (scenario.busy) {
            // 发一句真用的话；假成员这一轮先不回完（launchShotApp 的 holdReplies），暂停时它一定还在回话。
            await sendShotMessage(page, sessionId, false);
            await expect(sessionRow).toContainText('在回话');
          } else {
            // 没发过话，成员空闲，暂停时没有正在回的那一轮。
            await expect(sessionRow).not.toContainText('在回话');
          }
          await prepareShotFrame({ electronApp, page, theme, width });

          await memberCommand('pauseMember');
          if (scenario.busy) {
            // 等驱动真把这一轮停下（左栏不再标「在回话」）再继续：停下的轮数是驱动停完才记的，
            // 原来点左栏按钮时有「暂停中」可等，改走群命令后两条连着发，继续会赶在停下之前。
            await expect(sessionRow).not.toContainText('在回话');
          }
          await memberCommand('resumeMember');

          const notice = page.locator('.member-resume-notice').filter({ hasText: '已恢复，停了' });
          await expect(notice).toBeVisible();
          const text = await notice.locator('.app-notice-text').innerText();
          expect(text).toContain('停了不到 1 分钟');
          expect(text.includes('暂停时那一轮没回完')).toBe(scenario.busy);
          noticeTextByTheme[theme] = text;
          // 截图夹具用的是展示名成员，派活失败警示会盖住恢复提示：先关掉它再取景。
          const pauseNotice = page.locator('.dispatch-pause-notice');
          if (await pauseNotice.isVisible()) {
            await pauseNotice.getByRole('button', { name: '关上' }).click();
          }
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
