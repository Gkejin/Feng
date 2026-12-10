// 覆盖：plugins/dispatch plugins/dispatch-rules
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { launchApp } from './helpers/appWindow';

type TestWindow = Window & {
  fengApp: Window['fengApp'] & {
    acpCommand(payload: { op: string; payload?: Record<string, unknown> }): Promise<unknown>;
    dispatchCommand(payload: Record<string, unknown>): Promise<unknown>;
    dispatchRulesCommand(payload: Record<string, unknown>): Promise<unknown>;
    groupsCommand(payload: Record<string, unknown>): Promise<unknown>;
  };
};

interface GroupRosterProbe {
  readonly id: string;
  readonly name: string;
  readonly status: string;
  readonly worktreeId: string;
}

interface GroupsStateProbe {
  readonly groups: readonly {
    readonly id: string;
    readonly roster?: readonly GroupRosterProbe[];
  }[];
  readonly page?: { readonly messages: readonly { readonly text: string }[] };
  /** 这份状态带的是哪个会话的那一页。 */
  readonly sessionId?: string;
}

interface DebugState {
  readonly groupStates: readonly GroupsStateProbe[];
  readonly acpEvents: readonly { readonly type: string }[];
}

function readDebug(electronApp: ElectronApplication): Promise<DebugState | undefined> {
  return electronApp.evaluate(
    () => (globalThis as typeof globalThis & { __fengAppDebug?: DebugState }).__fengAppDebug,
  );
}

async function groups(
  page: Page,
  op: string,
  payload: Record<string, unknown> = {},
): Promise<void> {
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

async function dispatch(
  page: Page,
  op: string,
  payload: Record<string, unknown> = {},
): Promise<void> {
  await page.evaluate(
    async ({ op: commandOp, payload: commandPayload }) => {
      await (window as unknown as TestWindow).fengApp.dispatchCommand({
        op: commandOp,
        ...commandPayload,
      });
    },
    { op, payload },
  );
}

interface FakeRuleMember {
  readonly memberId: string;
  readonly maxConcurrent: number;
}

async function configureFakeMembers(page: Page, members: readonly FakeRuleMember[]): Promise<void> {
  await page.evaluate(async (fakeMembers) => {
    await (window as unknown as TestWindow).fengApp.dispatchRulesCommand({
      op: 'set',
      data: {
        members: fakeMembers.map((member) => ({
          memberId: member.memberId,
          enabled: true,
          tags: [],
          maxConcurrent: member.maxConcurrent,
          keepSession: true,
          modelSelectable: false,
        })),
        defaultMemberOrder: fakeMembers.map((member) => member.memberId),
      },
    });
  }, members);
}

function readLog(path: string): string {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return '';
  }
}

function latestRoster(debug: DebugState | undefined): readonly GroupRosterProbe[] {
  return debug?.groupStates.at(-1)?.groups.find((group) => group.id === 'm18-group')?.roster ?? [];
}

test('M18 后端：@idle 组播只叫到空闲的假成员', async () => {
  const { electronApp, page, dataDir } = await launchApp();
  const root = dataDir ?? '';
  const idleLog = join(root, 'm18-idle.log');
  const busyLog = join(root, 'm18-busy.log');
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await page.evaluate(async () => {
      await window.fengApp.controlPlugin('plugin:load', 'acp-driver');
    });
    await configureFakeMembers(page, [
      { memberId: 'fake-idle', maxConcurrent: 1 },
      { memberId: 'fake-busy', maxConcurrent: 1 },
      { memberId: 'fake-member', maxConcurrent: 1 },
    ]);

    await groups(page, 'createGroup', {
      id: 'm18-group',
      name: 'M18 组播群',
      members: [
        { id: 'fake-idle', name: '闲成员', status: '空闲', worktreeId: 'wt-1' },
        { id: 'fake-busy', name: '忙成员', status: '忙', worktreeId: 'wt-2' },
      ],
    });
    await expect
      .poll(async () => latestRoster(await readDebug(electronApp)).map((member) => member.status))
      .toEqual(['idle', 'busy']);

    // 群后端只往已建好的会话里写（没建的回「会话不存在」，不造孤儿消息）：先在这个群里开好会话。
    await groups(page, 'switchGroup', { groupId: 'm18-group' });
    await groups(page, 'createSession', { id: 'm18-group-session', appTitle: 'M18 组播' });
    await dispatch(page, 'groupMessage', {
      groupId: 'm18-group',
      sessionId: 'm18-group-session',
      text: '@idle 请检查 M18 点名',
      logFile: { 'fake-idle': idleLog, 'fake-busy': busyLog },
    });

    await expect.poll(() => readLog(idleLog)).toContain('请检查 M18 点名');
    expect(readLog(idleLog)).not.toContain('@idle');
    expect(readLog(busyLog)).toBe('');

    const debug = await readDebug(electronApp);
    expect(debug?.acpEvents.length ?? 0).toBeGreaterThan(0);
    // 群里记下的那句去掉了 @idle：要这个会话的整份消息看（状态事件只带最近会话的最新一页，
    // 成员回话一多，早先那几份状态就被挤出调试记录了）。成员回话里会原样带回派活卡，只看用户那句。
    const listed = async (): Promise<readonly string[]> => {
      await groups(page, 'listMessages', { sessionId: 'm18-group-session' });
      const state = (await readDebug(electronApp))?.groupStates
        .slice()
        .reverse()
        .find((item) => item.sessionId === 'm18-group-session');
      return state?.page?.messages.map((item) => item.text) ?? [];
    };
    await expect.poll(listed).toContain('请检查 M18 点名');
    expect((await listed()).some((text) => text.includes('@idle'))).toBe(false);
  } finally {
    await electronApp.close();
  }
});
