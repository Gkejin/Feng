import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { launchApp, prepareShot, shotFileName, type Theme } from './appWindow';

/**
 * 各屏截图用例共用的一份数据与取景：假成员、群名、对话名、消息和回复都是真用时会出现的中文话，
 * 浅色与深色共用同一份，只切主题。功能用例不要引这里——它们照旧用原来的 M5 假成员。
 */

/** 假成员的显示名就是编号本身，界面和截图里都不出现测试串。 */
export const SHOT_MEMBERS = [
  { id: '陈明远', label: '陈明远' },
  { id: '林晓雨', label: '林晓雨' },
] as const;

export const SHOT_GROUP_NAME = '周末出行安排';
export const SHOT_MESSAGE = '周五出发前，帮我核对一下行李清单有没有遗漏';
export const SHOT_MEMBER_REPLY = '酒店我比了三家，西湖边那家含早，周六还剩两间。';

/** 每一档出图用一条已备好的对话，标题是真用的名字，不和群名重复。 */
export const SHOT_SESSIONS = [
  { id: 's-shot-hotel', title: '订酒店和车票' },
  { id: 's-shot-luggage', title: '确认行李清单' },
  { id: 's-shot-ticket', title: '改签回程车票' },
  { id: 's-shot-food', title: '餐厅怎么订' },
] as const;

/**
 * 假成员的回复由假代理的固定回复环境变量给出，不再用「收到第 N 轮」回声。
 * holdReplies：截图那句话的那一轮先不回完（假代理等一个不会出现的文件），好拍「正在回话时暂停」。
 */
export function launchShotApp(options: { readonly holdReplies?: boolean } = {}) {
  const hold: Record<string, string> =
    options.holdReplies === true
      ? {
          FAKE_AGENT_HOLD_TEXT: SHOT_MESSAGE,
          FAKE_AGENT_HOLD_FILE: join(tmpdir(), `feng-shot-hold-${String(process.pid)}-never`),
        }
      : {};
  return launchApp({ env: { FAKE_AGENT_CITATION_REPLY: SHOT_MEMBER_REPLY, ...hold } });
}

type ShotWindow = Window & {
  fengApp: Window['fengApp'] & {
    groupsCommand(payload: Record<string, unknown>): Promise<unknown>;
  };
};

async function groups(page: Page, payload: Record<string, unknown>): Promise<void> {
  await page.evaluate(async (command) => {
    await (window as unknown as ShotWindow).fengApp.groupsCommand(command);
  }, payload);
}

/** 建一次截图群。成员带中文 label，界面按群名单显示，不给假成员编号。 */
export async function createShotGroup(page: Page, groupId: string): Promise<void> {
  await groups(page, {
    op: 'createGroup',
    id: groupId,
    name: SHOT_GROUP_NAME,
    members: SHOT_MEMBERS.map((member) => ({ id: member.id, label: member.label })),
  });
}

/** 兼容别的截图用例：按调用方给的编号建对话，标题用夹具里的第一条对话名。 */
export async function startShotSession(
  page: Page,
  groupId: string,
  sessionId: string,
): Promise<void> {
  await groups(page, {
    op: 'createSession',
    id: sessionId,
    groupId,
    appTitle: SHOT_SESSIONS[0]?.title ?? SHOT_GROUP_NAME,
  });
}

/** 出图前把全部对话按同一先后备好，浅色深色看到的是同一份数据。 */
export async function prepareShotSessions(page: Page, groupId: string): Promise<void> {
  for (const session of SHOT_SESSIONS) {
    await groups(page, {
      op: 'createSession',
      id: session.id,
      groupId,
      appTitle: session.title,
    });
    await sayInShot(page, session.id);
  }
}

/** 发一句真用的话；waitForReply=false 时立刻返回，用来造「停的时候正在回话」。 */
export async function sendShotMessage(
  page: Page,
  sessionId: string,
  waitForReply = true,
): Promise<void> {
  await groups(page, {
    op: 'send',
    sessionId,
    memberIds: [SHOT_MEMBERS[0].id],
    text: SHOT_MESSAGE,
  });
  await expect(
    page.locator('[data-entry="user"]').filter({ hasText: SHOT_MESSAGE }).last(),
  ).toBeVisible();
  if (!waitForReply) return;
  await expect(
    page.locator('[data-entry="turn"]').filter({ hasText: SHOT_MEMBER_REPLY }).last(),
  ).toBeVisible();
  // 成员答完：左栏这条会话不再标「在回话」（截图成员不在「已接入的产品」里，不看那块）。
  await expect(page.locator(`[data-session-id="${sessionId}"] .session-item`)).not.toContainText(
    '在回话',
  );
}

/** 在截图对话里说一句真用的话，等它作为「你说的」落进时间线、成员答完。 */
export async function sayInShot(page: Page, sessionId: string): Promise<void> {
  await sendShotMessage(page, sessionId, true);
}

/** 左栏会话行总数，用来断言浅深两色的内容条数一致。 */
export async function countShotLeftRows(page: Page): Promise<number> {
  return page.locator('.session-item').count();
}

/** 取景：切主题、定 CSS 宽、等字体、鼠标移开；浅深两色只有 theme 这一处不同。 */
export async function prepareShotFrame(options: {
  electronApp: ElectronApplication;
  page: Page;
  theme: Theme;
  width: number;
}): Promise<void> {
  await prepareShot(options);
}

/** 截图前把焦点移开、滚动区域滚回开头；动画停在要看的那一帧（animations: disabled）。 */
async function stillFrame(page: Page): Promise<void> {
  await page.evaluate(() => {
    const active = document.activeElement;
    if (active instanceof HTMLElement) {
      active.blur();
    }
    for (const node of document.querySelectorAll('*')) {
      if (node.scrollTop !== 0) {
        node.scrollTop = 0;
      }
    }
  });
}

/** 按「状态-浅色或深色-1280或1024.png」落盘到屏名文件夹。 */
export async function captureShot(options: {
  page: Page;
  dir: string;
  subject: string;
  theme: Theme;
  width: number;
}): Promise<void> {
  await stillFrame(options.page);
  await options.page.screenshot({
    path: join(options.dir, shotFileName(options.subject, options.theme, options.width)),
    animations: 'disabled',
  });
}

/** 截图用例的输出目录：本轮 Playwright 自己的输出目录 + 屏名文件夹（每轮独立，见 config/playwright.config.ts）。 */
export async function shotOutputDir(screenName: string): Promise<string> {
  const dir = test.info().outputPath(screenName);
  await mkdir(dir, { recursive: true });
  return dir;
}
