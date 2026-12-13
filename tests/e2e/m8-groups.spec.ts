// 覆盖：apps/ui/src/components/preview
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { launchApp } from './helpers/appWindow';

type TestWindow = Window & {
  fengApp: Window['fengApp'] & {
    groupsCommand(payload: Record<string, unknown>): Promise<unknown>;
    getAvatar(payload: { kind: string; id: string }): Promise<Record<string, unknown>>;
  };
};

interface SessionProbe {
  readonly id: string;
  readonly title: string;
  readonly archived: boolean;
}

interface MessageProbe {
  readonly id: string;
  readonly text: string;
}

interface GroupsStateProbe {
  readonly activeGroupId: string;
  readonly sessions: readonly SessionProbe[];
  readonly page: {
    readonly messages?: readonly MessageProbe[];
    readonly summary?: { readonly count?: number; readonly total?: number };
  };
  readonly inbox: readonly unknown[];
  readonly matches?: readonly SessionProbe[];
}

interface PreviewProbe {
  readonly instanceId: string;
  readonly opens: number;
}

interface AvatarProbe {
  readonly avatar?: { readonly reference?: string };
}

interface DebugState {
  readonly groupStates: readonly GroupsStateProbe[];
  readonly groupPreviews: readonly PreviewProbe[];
  readonly avatarViews: readonly AvatarProbe[];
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

test('M8 后端：建群切换、消息分页、标题搜索归档、通知用量、预览复用与头像默认图标', async () => {
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();

    await groups(page, 'createGroup', { id: 'g-a', name: '甲群' });
    await groups(page, 'createGroup', { id: 'g-b', name: '乙群' });
    await groups(page, 'switchGroup', { groupId: 'g-b' });
    await expect
      .poll(async () => latestState(await readDebug(electronApp))?.activeGroupId)
      .toBe('g-b');
    await groups(page, 'switchGroup', { groupId: 'g-a' });
    await expect
      .poll(async () => latestState(await readDebug(electronApp))?.activeGroupId)
      .toBe('g-a');

    await groups(page, 'createSession', { id: 's-1', appTitle: '自动标题一' });
    await groups(page, 'createSession', {
      id: 's-2',
      text: '来自正文的标题二',
      title: '成员假标题',
    });
    await groups(page, 'createSession', { id: 's-3', appTitle: '自动标题三' });
    // 启动时自动建的「主对话」那个群也有一个会话：只数这次建的三个。
    const created = (debug: DebugState | undefined): readonly SessionProbe[] =>
      latestState(debug)?.sessions.filter((item) => ['s-1', 's-2', 's-3'].includes(item.id)) ?? [];
    await expect.poll(async () => created(await readDebug(electronApp)).length).toBe(3);
    const sessions = created(await readDebug(electronApp));
    expect(sessions.every((session) => session.title.trim() !== '')).toBe(true);
    expect(sessions.some((session) => session.title === '成员假标题')).toBe(false);

    await groups(page, 'searchSessions', { keyword: '自动标题三' });
    await expect
      .poll(async () => latestState(await readDebug(electronApp))?.matches?.map((item) => item.id))
      .toEqual(['s-3']);

    await groups(page, 'archiveSession', { sessionId: 's-2' });
    await expect
      .poll(
        async () =>
          latestState(await readDebug(electronApp))?.sessions.find((item) => item.id === 's-2')
            ?.archived,
      )
      .toBe(true);
    await groups(page, 'restoreSession', { sessionId: 's-2' });
    await expect
      .poll(
        async () =>
          latestState(await readDebug(electronApp))?.sessions.find((item) => item.id === 's-2')
            ?.archived,
      )
      .toBe(false);

    for (let i = 0; i < 32; i += 1) {
      await groups(page, 'message', {
        id: `m-${i}`,
        sessionId: 's-1',
        text: `消息${i}`,
        at: 1000 - i,
        seq: i,
      });
    }
    // 状态事件只带最新一页（30 条，按时间从早到晚）：32 条里最早的两条（消息31、消息30）不在这页。
    await expect
      .poll(async () => latestState(await readDebug(electronApp))?.page.summary?.total)
      .toBe(32);
    const messages = latestState(await readDebug(electronApp))?.page.messages ?? [];
    expect(messages[0]?.text).toBe('消息29');
    expect(messages.at(-1)?.text).toBe('消息0');
    await groups(page, 'pageMessages', { sessionId: 's-1' });
    await expect
      .poll(async () => latestState(await readDebug(electronApp))?.page.summary?.count)
      .toBe(30);

    await groups(page, 'inboxUpsert', {
      sessionId: 's-1',
      memberId: 'fake-member',
      kind: 'waiting_reply',
      reason: 'waiting_approval',
      message: '等批准',
    });
    await groups(page, 'inboxReadAll');
    await expect.poll(async () => latestState(await readDebug(electronApp))?.inbox.length).toBe(0);

    await groups(page, 'preview', { type: 'html', reference: 'a.html' });
    await groups(page, 'preview', { type: 'pdf', reference: 'b.pdf' });
    await groups(page, 'preview', { type: 'image', reference: 'c.png' });
    await expect
      .poll(async () => (await readDebug(electronApp))?.groupPreviews.at(-1)?.opens)
      .toBe(3);
    const previews = (await readDebug(electronApp))?.groupPreviews ?? [];
    expect(new Set(previews.map((item) => item.instanceId)).size).toBe(1);

    const beforeUpload = await page.evaluate(async () =>
      (window as unknown as TestWindow).fengApp.getAvatar({ kind: 'group', id: 'g-a' }),
    );
    expect(beforeUpload).toMatchObject({ source: 'default', icon: expect.any(String) });

    const bytes = Buffer.from('fake-avatar').toString('base64');
    await groups(page, 'avatarUpload', {
      kind: 'group',
      id: 'g-a',
      name: '甲群头像',
      mimeType: 'image/png',
      bytes,
    });
    await expect
      .poll(async () => (await readDebug(electronApp))?.avatarViews.at(-1)?.avatar?.reference)
      .toContain('group-g-a-');

    const afterUpload = await page.evaluate(async () =>
      (window as unknown as TestWindow).fengApp.getAvatar({ kind: 'group', id: 'g-a' }),
    );
    expect(afterUpload).toMatchObject({ source: 'uploaded' });
    expect(afterUpload['avatar']).toMatchObject({
      reference: expect.stringContaining('group-g-a-'),
    });
  } finally {
    await electronApp.close();
  }
});
