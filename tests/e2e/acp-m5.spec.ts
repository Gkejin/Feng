// 覆盖：apps/ui/src/components/update
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { launchApp } from './helpers/appWindow';

type TestWindow = Window & {
  fengApp: Window['fengApp'] & {
    acpCommand(payload: { op: string; payload?: Record<string, unknown> }): Promise<unknown>;
  };
};

interface AcpStateProbe {
  readonly sessionId: string;
  readonly round: number;
  readonly code: string;
  readonly conversation: readonly { readonly role: string; readonly text: string }[];
}

interface AcpEventProbe {
  readonly type: string;
  readonly id?: string;
  readonly reason?: string;
  readonly state?: AcpStateProbe;
}

interface DebugState {
  readonly notifications: readonly { readonly title: string; readonly body: string }[];
  readonly notifySettings: { readonly mode: string };
  readonly acpEvents: readonly AcpEventProbe[];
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

async function acpCommand(
  page: Page,
  op: string,
  payload: Record<string, unknown> = {},
): Promise<void> {
  await page.evaluate(
    async ({ op: commandOp, payload: commandPayload }) => {
      await (window as unknown as TestWindow).fengApp.acpCommand({
        op: commandOp,
        payload: commandPayload,
      });
    },
    { op, payload },
  );
}

function countEvents(events: readonly AcpEventProbe[], type: string, reason?: string): number {
  return events.filter(
    (event) => event.type === type && (reason === undefined || event.reason === reason),
  ).length;
}

async function lastState(electronApp: ElectronApplication): Promise<AcpStateProbe | undefined> {
  const events = (await readDebug(electronApp))?.acpEvents ?? [];
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const state = events[index]?.state;
    if (events[index]?.type === 'acp/state' && state !== undefined) {
      return state;
    }
  }
  return undefined;
}

test('ACP 驱动三轮来回、检查点还原、用量压缩与 attention 通知', async () => {
  // 三轮来回加三种还原，十几步跨进程的等待一步接一步；全量开场几个应用同时冷启动时，单跑 12 秒的步骤能被拖过 60 秒
  // （2026-11-30 全量里超时过一次，单跑照过）。按 Playwright 的做法标成慢用例，超时放宽到三倍。
  test.slow();
  const { electronApp, page } = await launchApp({
    env: { FENG_TEST_NOTIFY: '1' },
  });
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await page.evaluate(async () => {
      await window.fengApp.controlPlugin('plugin:load', 'acp-driver');
    });
    await page.evaluate(async () => {
      await window.fengApp.patchSettings({
        'notify.mode': 'always',
        'notify.sound': false,
        'notify.quietHours': 'off',
        'notify.taskCompletion': true,
      });
    });
    await expect
      .poll(async () => (await readDebug(electronApp))?.notifySettings.mode)
      .toBe('always');

    await acpCommand(page, 'start');
    await expect
      .poll(async () => countEvents((await readDebug(electronApp))?.acpEvents ?? [], 'acp/state'))
      .toBeGreaterThan(0);

    await test.step('三轮来回', async () => {
      await acpCommand(page, 'prompt', { text: '第一轮' });
      await expect
        .poll(async () =>
          countEvents(
            (await readDebug(electronApp))?.acpEvents ?? [],
            'member/attention',
            'completed',
          ),
        )
        .toBe(1);
      // 通知比事件晚一拍落地：轮询等到再断，不读一次快照（并行跑时偶发失败，2026-12-01 风查）
      await expect.poll(async () => (await readDebug(electronApp))?.notifications.length).toBe(1);
      expect((await readDebug(electronApp))?.notifications[0]?.title).toBe('成员已完成');

      await page.evaluate(async () => {
        await window.fengApp.patchSettings({ 'notify.mode': 'never' });
      });
      await expect
        .poll(async () => (await readDebug(electronApp))?.notifySettings.mode)
        .toBe('never');
      await acpCommand(page, 'prompt', { text: '第二轮' });
      await expect
        .poll(async () =>
          countEvents(
            (await readDebug(electronApp))?.acpEvents ?? [],
            'member/attention',
            'completed',
          ),
        )
        .toBe(2);
      expect((await readDebug(electronApp))?.notifications.length).toBe(1);

      await page.evaluate(async () => {
        await window.fengApp.patchSettings({ 'notify.mode': 'always' });
      });
      await acpCommand(page, 'prompt', { text: '第三轮' });
      await expect
        .poll(async () =>
          countEvents(
            (await readDebug(electronApp))?.acpEvents ?? [],
            'member/attention',
            'completed',
          ),
        )
        .toBe(3);
    });

    const events = (await readDebug(electronApp))?.acpEvents ?? [];
    const checkpoints = events.filter((event) => event.type === 'checkpoint/created');
    expect(checkpoints).toHaveLength(3);
    expect(countEvents(events, 'usage/updated')).toBe(3);
    expect(countEvents(events, 'context/compacted')).toBeGreaterThanOrEqual(1);
    expect(countEvents(events, 'member/update')).toBeGreaterThanOrEqual(3);

    const firstId = checkpoints[0]?.id;
    const second = checkpoints[1]?.state;
    expect(firstId).toBeDefined();
    expect(second).toBeDefined();
    if (firstId === undefined || second === undefined) {
      return;
    }

    await test.step('检查点还原', async () => {
      await acpCommand(page, 'checkpoints');
      await expect
        .poll(async () =>
          countEvents((await readDebug(electronApp))?.acpEvents ?? [], 'checkpoint/created'),
        )
        .toBeGreaterThanOrEqual(3);

      await acpCommand(page, 'restore', { id: firstId, mode: 'code' });
      await expect
        .poll(async () => {
          const state = await lastState(electronApp);
          return state?.code === 'code-0' && state.conversation.length === 6;
        })
        .toBe(true);

      // 轮次是每一轮的编号，还原不回退：退回去新一轮会跟收起的旧轮撞号
      const rounds = (await lastState(electronApp))?.round;
      expect(rounds).toBe(3);
      await acpCommand(page, 'restore', { id: checkpoints[1]?.id, mode: 'conversation' });
      await expect
        .poll(async () => {
          const state = await lastState(electronApp);
          return (
            state !== undefined &&
            state.round === rounds &&
            state.conversation.length === second.conversation.length &&
            state.code === 'code-0'
          );
        })
        .toBe(true);

      await acpCommand(page, 'restore', { id: firstId, mode: 'both' });
      await expect
        .poll(async () => {
          const state = await lastState(electronApp);
          return (
            state !== undefined &&
            state.round === rounds &&
            state.code === 'code-0' &&
            state.conversation.length === 0
          );
        })
        .toBe(true);
    });
  } finally {
    await electronApp.close();
  }
});

test('假成员的孙进程在父进程被杀后由作业对象清掉', async () => {
  const { electronApp, page, dataDir } = await launchApp();
  const pidFile = join(dataDir ?? '', 'acp-grand.pid');
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await page.evaluate(async () => {
      await window.fengApp.controlPlugin('plugin:load', 'acp-driver');
    });
    // kill-parent 按对话号定位对话，start 时显式给一个对话号，收尾时才能命中它触发作业对象整组回收。
    await acpCommand(page, 'start', { pidFile, sessionId: 'acp-grand' });
    await acpCommand(page, 'prompt', { sessionId: 'acp-grand', text: '请 spawn 一个孙进程' });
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

    const grand = (JSON.parse(readFileSync(pidFile, 'utf8')) as { grand: number }).grand;
    const inspect = (): string =>
      execFileSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-Command',
          `$p = Get-Process -Id ${grand} -ErrorAction SilentlyContinue; if ($null -eq $p) { 'GONE' } else { 'ALIVE' }`,
        ],
        { encoding: 'utf8' },
      ).trim();
    expect(inspect()).toBe('ALIVE');

    await acpCommand(page, 'kill-parent', { sessionId: 'acp-grand' });
    await expect.poll(inspect, { timeout: 10000 }).toBe('GONE');
  } finally {
    await electronApp.close();
  }
});
