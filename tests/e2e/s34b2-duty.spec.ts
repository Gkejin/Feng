// 覆盖：plugins/dispatch apps/ui/src/components/status
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { launchApp, prepareShot, shotFileName, THEMES, SHOT_WIDTHS } from './helpers/appWindow';

type TestWindow = Window & {
  fengApp: Window['fengApp'] & {
    acpCommand(payload: { op: string; payload?: Record<string, unknown> }): Promise<unknown>;
    dispatchCommand(payload: Record<string, unknown>): Promise<unknown>;
    groupsCommand(payload: Record<string, unknown>): Promise<unknown>;
    patchDispatchMember(payload: Record<string, unknown>): Promise<unknown>;
  };
};

const CONNECTED = '.statusbar[data-connection="已连接"]';
const OFF_DUTY = { id: 'marvis', label: 'Marvis' };
const ON_DUTY = { id: 'fake', label: '假成员甲（M5）' };

function config(onDuty: boolean): string {
  return JSON.stringify({
    说明: 'S34b2 在岗效果测试配置',
    派活名额: {
      成员: [
        { 名称: '风', 上限: 2, 锁前缀: '派命令行子代理-风-' },
        { 名称: 'Marvis', 上限: 2, 锁前缀: 'pai-marvis-' },
      ],
    },
    成员注册表: { 在岗: { feng: true, [OFF_DUTY.id]: onDuty } },
  });
}

/** 本用例自己建的临时配置目录统一送回收站，不永久删除。 */
function recycleDir(dir: string): void {
  const escaped = dir.replace(/'/g, "''");
  const script = [
    'Add-Type -AssemblyName Microsoft.VisualBasic',
    `if (Test-Path -LiteralPath '${escaped}' -PathType Container) {`,
    `  [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory('${escaped}', [Microsoft.VisualBasic.FileIO.UIOption]::OnlyErrorDialogs, [Microsoft.VisualBasic.FileIO.RecycleOption]::SendToRecycleBin)`,
    '}',
  ].join('\n');
  execFileSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
      Buffer.from(script, 'utf16le').toString('base64'),
    ],
    { stdio: 'ignore' },
  );
}

function luminance(rgb: readonly number[]): number {
  const [red, green, blue] = rgb;
  if (red === undefined || green === undefined || blue === undefined) return 0;
  const channels = [red, green, blue].map((value) => {
    const channel = value / 255;
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return channels[0]! * 0.2126 + channels[1]! * 0.7152 + channels[2]! * 0.0726;
}

function contrastRatio(foreground: readonly number[], background: readonly number[]): number {
  const first = luminance(foreground);
  const second = luminance(background);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

async function mentionColors(page: Page): Promise<{ fg: number[]; bg: number[] }> {
  return page.evaluate(() => {
    const item = document.querySelector('.mention-item.is-off-duty');
    const popover = document.querySelector('.popover');
    if (item === null || popover === null) throw new Error('不在岗成员浮层还没出现');
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    const context = canvas.getContext('2d');
    if (context === null) throw new Error('无法读取颜色');
    const rgb = (value: string): number[] => {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = value;
      context.fillRect(0, 0, 1, 1);
      return [...context.getImageData(0, 0, 1, 1).data.slice(0, 3)];
    };
    return {
      fg: rgb(getComputedStyle(item).color),
      bg: rgb(getComputedStyle(popover).backgroundColor),
    };
  });
}

async function groups(page: Page, payload: Record<string, unknown>): Promise<void> {
  await page.evaluate(async (body) => {
    await (window as unknown as TestWindow).fengApp.groupsCommand(body);
  }, payload);
}

async function acp(page: Page, op: string, payload: Record<string, unknown> = {}): Promise<void> {
  await page.evaluate(
    async ({ commandOp, commandPayload }) => {
      await (window as unknown as TestWindow).fengApp.acpCommand({
        op: commandOp,
        payload: commandPayload,
      });
    },
    { commandOp: op, commandPayload: payload },
  );
}

async function dispatch(page: Page, payload: Record<string, unknown>): Promise<void> {
  await page.evaluate(async (body) => {
    await (window as unknown as TestWindow).fengApp.dispatchCommand(body);
  }, payload);
}

async function setDuty(page: Page, duty: boolean): Promise<void> {
  await page.evaluate(async (value) => {
    await (window as unknown as TestWindow).fengApp.patchDispatchMember({
      name: 'Marvis',
      id: 'marvis',
      duty: value,
    });
  }, duty);
}

async function readDebug(
  app: Awaited<ReturnType<typeof launchApp>>['electronApp'] | undefined,
): Promise<{
  acpEvents?: readonly Record<string, unknown>[];
  dispatchStates?: readonly { runningSessions?: readonly Record<string, unknown>[] }[];
  dispatchFailures?: readonly { reasons?: readonly string[] }[];
}> {
  if (app === undefined) return {};
  return app.evaluate(() => {
    const debug = globalThis as typeof globalThis & {
      __fengAppDebug?: Record<string, unknown>;
    };
    return debug.__fengAppDebug ?? {};
  });
}

/**
 * 连跑多个用例时全局快捷键可能被上一个实例占住，界面会多一条「快捷键被占用」提示条，
 * 贴在状态栏上方、正好压住输入框区的按钮：点「关上」收掉再点，别让它挡点击。
 */
async function dismissShortcutNotice(page: Page): Promise<void> {
  const notice = page.locator('.app-shortcut-notice');
  if ((await notice.count()) === 0) return;
  await notice.getByRole('button', { name: '关上' }).click();
  await expect(notice).toHaveCount(0);
}
async function seedChat(page: Page): Promise<void> {
  await expect(page.locator(CONNECTED)).toBeVisible();
  await groups(page, {
    op: 'createGroup',
    id: 'g-s34b2',
    name: '在岗效果群',
    members: [OFF_DUTY, ON_DUTY],
  });
  // 当前群已经是自动建的「主对话」，新建的群要切过去才看得到。
  await groups(page, { op: 'switchGroup', groupId: 'g-s34b2' });
  await groups(page, {
    op: 'createSession',
    id: 's-s34b2',
    groupId: 'g-s34b2',
    appTitle: '在岗效果对话',
  });
  await expect(page.getByRole('heading', { name: '在岗效果群' })).toBeVisible();
}

async function expectOffDutyMention(page: Page): Promise<void> {
  await dismissShortcutNotice(page);
  await page.getByRole('button', { name: '点名一个成员' }).click();
  const offDuty = page.locator('.mention-item.is-off-duty');
  await expect(offDuty).toHaveCount(1);
  await expect(offDuty).toBeVisible();
  await expect(offDuty).toBeDisabled();
  await expect(offDuty).toContainText('不在岗');
  await expect(offDuty.locator('.seal')).toHaveCSS('filter', 'grayscale(1)');
  const snapshot = await page.locator('.mention-list').ariaSnapshot();
  expect(snapshot).toContain('不在岗');
  expect(snapshot).toContain('[disabled]');
  expect(snapshot).not.toContain(OFF_DUTY.id);
  await page.getByRole('button', { name: '点名一个成员' }).click();
}

test('S34b2：不在岗不接新活，在跑对话照常跑完且重启保持', async () => {
  test.setTimeout(180_000);
  const root = mkdtempSync(join(tmpdir(), 's34b2-duty-'));
  const file = join(root, '派活配置.json');
  writeFileSync(file, config(true), 'utf8');
  let app: Awaited<ReturnType<typeof launchApp>>['electronApp'] | undefined;
  try {
    const launched = await launchApp({ env: { FENG_DISPATCH_CONFIG: file } });
    app = launched.electronApp;
    const { page } = launched;
    await seedChat(page);

    const runningSession = 's-s34b2~fake-member-running';
    await acp(page, 'start', { memberId: OFF_DUTY.id, sessionId: runningSession });
    await expect
      .poll(async () =>
        (await readDebug(app)).acpEvents?.some(
          (event) => event['sessionId'] === runningSession && event['status'] !== 'closed',
        ),
      )
      .toBe(true);

    await setDuty(page, false);
    await expect
      .poll(async () => page.evaluate(() => window.fengApp.getDispatchConfig()))
      .toMatchObject({ duty: { [OFF_DUTY.id]: false } });
    await expectOffDutyMention(page);

    const rejectedSession = 's-s34b2~fake-member-rejected';
    await dispatch(page, {
      op: 'dispatch',
      taskId: 's34b2-off-duty-task',
      sessionId: rejectedSession,
      memberId: OFF_DUTY.id,
      title: '不该派给不在岗成员的活',
      text: '这条活只给不在岗的假成员。',
      groupId: 'g-s34b2',
    });
    const groupSession = 's-s34b2~fake-member-group';
    await dispatch(page, {
      op: 'groupMessage',
      groupId: 'g-s34b2',
      sessionId: groupSession,
      text: '@marvis 这条活不该派出去。',
      members: [OFF_DUTY, ON_DUTY],
    });
    const dualSession = 'dual-s34b2-fake-member';
    await dispatch(page, {
      op: 'dualDispatch',
      taskId: 's34b2-dual',
      memberIds: [OFF_DUTY.id, ON_DUTY.id],
      repoPath: root,
      title: '不该派给不在岗成员的双方案',
      text: '这条双方案不该派出去。',
    });
    const blockedSessions = [rejectedSession, groupSession, dualSession];
    expect(
      (await readDebug(app)).acpEvents?.some((event) => {
        const sessionId = typeof event['sessionId'] === 'string' ? event['sessionId'] : '';
        return blockedSessions.includes(sessionId);
      }) ?? false,
    ).toBe(false);

    await expect
      .poll(async () =>
        (await readDebug(app)).dispatchStates
          ?.at(-1)
          ?.runningSessions?.some((session) => session['sessionId'] === runningSession),
      )
      .toBe(true);
    await acp(page, 'close', { sessionId: runningSession });

    await app.close();
    app = undefined;
    const restarted = await launchApp({ env: { FENG_DISPATCH_CONFIG: file } });
    app = restarted.electronApp;
    await expect
      .poll(async () => restarted.page.evaluate(() => window.fengApp.getDispatchConfig()))
      .toMatchObject({ duty: { [OFF_DUTY.id]: false } });
    await seedChat(restarted.page);
    await expectOffDutyMention(restarted.page);
  } finally {
    if (app) await app.close();
    recycleDir(root);
  }
});

test('S34b2 截图：@ 浮层有一个不在岗的成员，浅深两色与两种宽度', async () => {
  test.setTimeout(180_000);
  const root = mkdtempSync(join(tmpdir(), 's34b2-shots-'));
  const file = join(root, '派活配置.json');
  writeFileSync(file, config(false), 'utf8');
  let app: Awaited<ReturnType<typeof launchApp>>['electronApp'] | undefined;
  try {
    const launched = await launchApp({ env: { FENG_DISPATCH_CONFIG: file } });
    app = launched.electronApp;
    const { page } = launched;
    await seedChat(page);
    await dismissShortcutNotice(page);
    await page.getByRole('button', { name: '点名一个成员' }).click();
    const offDuty = page.locator('.mention-item.is-off-duty');
    await expect(offDuty).toHaveCount(1);
    const shots = new Map<string, Buffer>();
    for (const theme of THEMES) {
      for (const width of SHOT_WIDTHS) {
        await prepareShot({ electronApp: launched.electronApp, page, theme, width });
        await expect(offDuty).toBeVisible();
        await expect(offDuty).toBeDisabled();
        await expect(offDuty).toContainText('不在岗');
        await expect(offDuty.locator('.seal')).toHaveCSS('filter', 'grayscale(1)');
        const colors = await mentionColors(page);
        expect(contrastRatio(colors.fg, colors.bg)).toBeGreaterThanOrEqual(2.5);
        const snapshot = await page.locator('.mention-list').ariaSnapshot();
        expect(snapshot).toContain('不在岗');
        expect(snapshot).toContain('[disabled]');
        expect(snapshot).not.toContain(OFF_DUTY.id);
        const shot = await page.screenshot({
          path: test.info().outputPath(shotFileName('@浮层有一个不在岗的成员', theme, width)),
        });
        if (width === SHOT_WIDTHS[0]) shots.set(theme, shot);
      }
    }
    expect(shots.get('light')?.equals(shots.get('dark') ?? Buffer.alloc(0))).toBe(false);
  } finally {
    if (app) await app.close();
    recycleDir(root);
  }
});
