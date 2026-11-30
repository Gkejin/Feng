// 覆盖：全部
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { launchApp } from './helpers/appWindow';

type TestWindow = Window & {
  fengApp: Window['fengApp'] & {
    groupsCommand(payload: Record<string, unknown>): Promise<unknown>;
  };
};

interface MessageProbe {
  readonly id: string;
  readonly text: string;
}

interface SessionProbe {
  readonly id: string;
  readonly title: string;
}

interface GroupsStateProbe {
  readonly sessions: readonly SessionProbe[];
  readonly messages: readonly MessageProbe[];
  readonly fork?: { readonly id: string } | null;
  readonly sideQuestion?: { readonly sessionId: string; readonly messageCount: number };
  readonly export?: { readonly requestId: string; readonly markdown: string };
}

interface DebugState {
  readonly groupStates: readonly GroupsStateProbe[];
}

function readDebug(electronApp: ElectronApplication): Promise<DebugState | undefined> {
  return electronApp.evaluate(
    () => (globalThis as typeof globalThis & { __fengAppDebug?: DebugState }).__fengAppDebug,
  );
}

async function groups(page: Page, op: string, payload: Record<string, unknown> = {}) {
  await page.evaluate(
    async ({ op: commandOp, payload: commandPayload }) => {
      await (window as unknown as TestWindow).fengApp.groupsCommand({
        op: commandOp,
        ...commandPayload,
      });
    },
    { op, payload },
  );
}

function latestState(debug: DebugState | undefined): GroupsStateProbe | undefined {
  return debug?.groupStates.at(-1);
}

test('M16 后端：侧边提问不改主时间线、消息分叉互不影响、导出 Markdown 可读', async () => {
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await groups(page, 'createSession', { id: 's-main', appTitle: '主会话' });
    for (const [id, text] of [
      ['m1', '第一条'],
      ['m2', '第二条'],
    ]) {
      await groups(page, 'message', { id, sessionId: 's-main', text, memberId: '甲', at: 1000 });
    }
    await expect
      .poll(async () => latestState(await readDebug(electronApp))?.messages.length)
      .toBe(2);

    const beforeSide = latestState(await readDebug(electronApp))?.messages.length;
    await groups(page, 'sideQuestion', { sessionId: 's-main', question: '顺口一问' });
    await expect
      .poll(async () => latestState(await readDebug(electronApp))?.sideQuestion?.messageCount)
      .toBe(beforeSide);
    expect(latestState(await readDebug(electronApp))?.messages.length).toBe(beforeSide);
    await groups(page, 'closeSideQuestion', { sessionId: 's-main' });

    await groups(page, 'forkSession', {
      sessionId: 's-main',
      fromMessageId: 'm2',
      title: '分叉会话',
    });
    await expect
      .poll(async () => latestState(await readDebug(electronApp))?.fork?.id ?? null)
      .not.toBeNull();
    const forkId = latestState(await readDebug(electronApp))?.fork?.id;
    if (forkId === undefined || forkId === null) {
      throw new Error('分叉会话没有编号');
    }
    await groups(page, 'message', { id: 'm-main-3', sessionId: 's-main', text: '主会话新话' });
    await groups(page, 'message', { id: 'm-fork-3', sessionId: forkId, text: '分叉新话' });

    await groups(page, 'listMessages', { sessionId: 's-main' });
    await expect
      .poll(async () =>
        latestState(await readDebug(electronApp))?.messages.map((item) => item.text),
      )
      .toEqual(['第一条', '第二条', '主会话新话']);
    await groups(page, 'listMessages', { sessionId: forkId });
    await expect
      .poll(async () =>
        latestState(await readDebug(electronApp))?.messages.map((item) => item.text),
      )
      .toEqual(['第一条', '第二条', '分叉新话']);

    // 群后端只拼正文、按请求编号交回；存到哪由你在另存为里选，文件由窗口壳写。
    await groups(page, 'exportMarkdown', {
      sessionId: 's-main',
      requestId: 'm16-export',
      title: '导出标题',
      bars: [{ title: '执行步骤', body: '执行条文本' }],
      steps: [],
    });
    await expect
      .poll(async () => latestState(await readDebug(electronApp))?.export?.requestId ?? null)
      .toBe('m16-export');
    const markdown = latestState(await readDebug(electronApp))?.export?.markdown ?? '';
    expect(markdown.split('\n')[0]).toBe('# 导出标题');
    expect(markdown).toContain('甲');
    expect(markdown).toContain('执行条文本');
  } finally {
    await electronApp.close();
  }
});
