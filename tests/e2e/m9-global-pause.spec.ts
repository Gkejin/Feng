// 覆盖：plugins/dispatch plugins/dispatch-rules plugins/task-board
import { execFileSync } from 'node:child_process';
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

interface DebugState {
  readonly dispatchStates: readonly {
    readonly paused: boolean;
    readonly queuedTasks: readonly string[];
  }[];
  readonly taskBoardStates: readonly {
    readonly tasks: readonly { readonly id: string; readonly status: string }[];
  }[];
  readonly dispatchNotices: readonly { readonly kind: string; readonly message: string }[];
  readonly acpEvents: readonly {
    readonly type: string;
    readonly memberId?: string;
    readonly sessionId?: string;
    readonly status?: string;
  }[];
}

function readDebug(electronApp: ElectronApplication): Promise<DebugState | undefined> {
  return electronApp.evaluate(
    () => (globalThis as typeof globalThis & { __fengAppDebug?: DebugState }).__fengAppDebug,
  );
}

async function command(
  page: Page,
  channel: 'acpCommand' | 'dispatchCommand' | 'groupsCommand',
  payload: Record<string, unknown>,
): Promise<void> {
  await page.evaluate(
    async ({ channel: name, payload: body }) => {
      const api = window as unknown as TestWindow;
      if (name === 'acpCommand') {
        await api.fengApp.acpCommand(body as { op: string; payload?: Record<string, unknown> });
      } else if (name === 'dispatchCommand') {
        await api.fengApp.dispatchCommand(body);
      } else {
        await api.fengApp.groupsCommand(body);
      }
    },
    { channel, payload },
  );
}

function processState(pid: number): string {
  return execFileSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-Command',
      `$p = Get-Process -Id ${pid} -ErrorAction SilentlyContinue; if ($null -eq $p) { 'GONE' } else { 'ALIVE' }`,
    ],
    { encoding: 'utf8' },
  ).trim();
}

async function seed(
  page: Page,
  electronApp: ElectronApplication,
  pidFile: string,
): Promise<number> {
  await command(page, 'acpCommand', { op: 'start', payload: { pidFile } });
  await command(page, 'acpCommand', {
    op: 'prompt',
    payload: { text: 'spawn 一个孙进程' },
  });
  // 386172f 起点名不在名单里的成员不再派活；先把 fake-member 合法注册，S29b 照旧用它测暂停。
  await page.evaluate(async () => {
    await (window as unknown as TestWindow).fengApp.dispatchRulesCommand({
      op: 'set',
      data: {
        members: [
          {
            memberId: 'marvis',
            enabled: true,
            tags: [],
            maxConcurrent: 2,
            keepSession: true,
            modelSelectable: true,
          },
          {
            memberId: 'fake-member',
            enabled: true,
            tags: [],
            maxConcurrent: 1,
            keepSession: true,
            modelSelectable: true,
          },
        ],
        assignmentRules: [],
        defaultMemberOrder: ['marvis', 'fake-member'],
      },
    });
  });
  await command(page, 'groupsCommand', {
    op: 'createGroup',
    id: 'g-s29b',
    name: '全局暂停群',
    members: ['fake-member'],
  });
  await expect
    .poll(async () => (await readDebug(electronApp))?.taskBoardStates.length ?? 0)
    .toBeGreaterThan(0);
  await expect
    .poll(() => {
      try {
        const parsed = JSON.parse(readFileSync(pidFile, 'utf8')) as { grand?: number };
        return typeof parsed.grand === 'number' ? parsed.grand : 0;
      } catch {
        return 0;
      }
    })
    .toBeGreaterThan(0);
  return (JSON.parse(readFileSync(pidFile, 'utf8')) as { grand: number }).grand;
}

test('S29b 状态栏全部暂停：进程树消失、排队任务保留，可恢复', async () => {
  const { electronApp, page, dataDir } = await launchApp();
  const pidFile = join(dataDir ?? '', 's29b-pause.pid');
  const queuedLog = join(dataDir ?? '', 's29b-queued.log');
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await page.setViewportSize({ width: 1280, height: 800 });
    const grand = await seed(page, electronApp, pidFile);
    expect(processState(grand)).toBe('ALIVE');

    await page.getByRole('button', { name: '全部暂停', exact: true }).click();
    // 宽屏右栏常驻，任务中心头部的开关也叫「全部继续」，这里认底栏那一个
    await expect(
      page.locator('.statusbar-actions').getByRole('button', { name: '全部继续', exact: true }),
    ).toBeVisible();
    await expect.poll(() => processState(grand), { timeout: 10000 }).toBe('GONE');
    await expect
      .poll(async () => (await readDebug(electronApp))?.dispatchStates.at(-1)?.paused)
      .toBe(true);
    await command(page, 'dispatchCommand', {
      op: 'dispatch',
      taskId: 's29b-queued',
      title: '暂停期间保留的排队任务',
      groupId: 'g-s29b',
      memberId: 'fake-member',
      memberIds: ['fake-member'],
      text: '等恢复后再说',
      logFile: queuedLog,
    });
    await expect
      .poll(() => {
        try {
          return readFileSync(queuedLog, 'utf8');
        } catch {
          return '';
        }
      })
      .toBe('');
    await expect
      .poll(async () => {
        const task = (await readDebug(electronApp))?.taskBoardStates
          .at(-1)
          ?.tasks.find((item) => item.id === 's29b-queued');
        return task?.status;
      })
      .toBe('queued');

    await command(page, 'groupsCommand', {
      op: 'createGroup',
      id: 'g-pause-chat',
      name: '暂停期群聊',
      members: ['fake-member'],
    });
    await command(page, 'groupsCommand', {
      op: 'createSession',
      id: 's-pause-chat',
      groupId: 'g-pause-chat',
      appTitle: '暂停期群聊',
    });
    await expect(
      page.getByText('全部暂停中，发出去的话等继续后才有人接', { exact: true }),
    ).toBeVisible();
    const eventsBeforeChat = (await readDebug(electronApp))?.acpEvents.length ?? 0;
    await command(page, 'groupsCommand', {
      op: 'send',
      sessionId: 's-pause-chat',
      memberIds: ['fake-member'],
      text: '全部暂停中发的群聊',
    });
    await page.waitForTimeout(500);
    const chatEvents = (await readDebug(electronApp))?.acpEvents.slice(eventsBeforeChat) ?? [];
    expect(
      chatEvents.some(
        (event) => event.type === 'acp/state' && event.sessionId === 's-pause-chat~fake-member',
      ),
    ).toBe(false);

    // 宽屏右栏常驻，头部「全部暂停」开关的按钮也叫「全部继续」，这里认底栏那一个。
    const barActions = page.locator('.statusbar-actions');
    await barActions.getByRole('button', { name: '全部继续', exact: true }).click();
    await expect(barActions.getByRole('button', { name: '全部暂停', exact: true })).toBeVisible();
    const notice = page.locator('.dispatch-pause-notice');
    await expect(notice).toBeVisible();
    await expect(notice).toContainText(/停了.*分钟/);
    await expect(notice).toContainText('期间停下了');
    await expect(notice).toContainText('排队的 1 件没动');
    await notice.locator('.app-notice-details summary').click();
    await expect(notice).toContainText('排队任务：暂停期间保留的排队任务');
    await expect
      .poll(() => {
        try {
          return readFileSync(queuedLog, 'utf8');
        } catch {
          return '';
        }
      })
      .toContain('等恢复后再说');
    await expect(page.getByText(/收到第 .*轮：全部暂停中发的群聊/).first()).toBeVisible();
    await notice.getByRole('button', { name: '关上' }).click();
    await expect(notice).toBeHidden();
  } finally {
    await electronApp.close();
  }
});

test('S29b 命令面板键盘全部暂停与恢复；S14 字号放大后状态栏入口收进更多', async () => {
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await page.setViewportSize({ width: 1024, height: 800 });
    await expect(page.getByRole('button', { name: '全部暂停', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '全部暂停', exact: true }).click();
    await expect(page.getByRole('button', { name: '全部继续', exact: true })).toBeVisible();

    await page.keyboard.press('Control+KeyK');
    await expect(page.getByTestId('command-palette')).toBeVisible();
    await page.keyboard.type('全部继续');
    await expect(page.getByRole('option', { name: '全部继续', exact: true })).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('command-palette')).toBeHidden();
    await expect(page.getByRole('button', { name: '全部暂停', exact: true })).toBeVisible();

    await page.evaluate(() => window.fengApp.patchSettings({ 'reading.fontSize': 150 }));
    await expect(page.getByTestId('statusbar-more')).toBeVisible();
    await page.getByTestId('statusbar-more').click();
    await expect(
      page.locator('.statusbar-more').getByRole('button', { name: '全部暂停', exact: true }),
    ).toBeVisible();
  } finally {
    await electronApp.close();
  }
});

test('点名派给 fake-member 时，派活规则默认顺序排在前面的 Marvis 不接活', async () => {
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await page.evaluate(async () => {
      await (window as unknown as TestWindow).fengApp.dispatchRulesCommand({
        op: 'set',
        data: {
          members: [
            {
              memberId: 'marvis',
              enabled: true,
              tags: [],
              maxConcurrent: 2,
              keepSession: true,
              modelSelectable: true,
            },
            {
              memberId: 'fake-member',
              enabled: true,
              tags: [],
              maxConcurrent: 1,
              keepSession: true,
              modelSelectable: true,
            },
          ],
          assignmentRules: [
            {
              id: 'u35-sys-env',
              when: { tags: ['sys-env'] },
              prefer: ['marvis'],
              exclusive: true,
              enabled: true,
            },
          ],
          defaultMemberOrder: ['marvis', 'fake-member'],
        },
      });
    });
    await command(page, 'dispatchCommand', {
      op: 'dispatch',
      taskId: 'u35-named-member',
      sessionId: 'u35-named-member',
      memberId: 'fake-member',
      title: '点名给假成员的系统环境活',
      text: 'winget 查询安装位置，确认点名成员不会被改派',
    });
    await expect
      .poll(async () => {
        const events = (await readDebug(electronApp))?.acpEvents ?? [];
        return events.some(
          (event) => event.sessionId === 'u35-named-member' && event.memberId === 'fake-member',
        );
      })
      .toBe(true);
    const events = (await readDebug(electronApp))?.acpEvents ?? [];
    expect(
      events.some((event) => event.sessionId === 'u35-named-member' && event.memberId === 'marvis'),
    ).toBe(false);
  } finally {
    await electronApp.close();
  }
});
