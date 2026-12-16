// 覆盖：plugins/dispatch
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { launchApp } from './helpers/appWindow';

type TestWindow = Window & {
  fengApp: Window['fengApp'] & {
    dispatchCommand(payload: Record<string, unknown>): Promise<unknown>;
    dispatchRulesCommand(payload: Record<string, unknown>): Promise<unknown>;
    groupsCommand(payload: Record<string, unknown>): Promise<unknown>;
    approvalCommand(payload: Record<string, unknown>): Promise<unknown>;
  };
};

interface ApprovalCardProbe {
  readonly approvalId: string;
  readonly command: string;
  readonly paths: readonly string[];
  readonly status: string;
  readonly readOnly?: boolean;
  readonly readOnlyExited?: boolean;
  readonly why?: string;
}

interface DebugState {
  readonly dispatchStates: readonly { readonly readOnly: boolean }[];
  readonly approvalStates: readonly {
    readonly sessionId: string;
    readonly queue: readonly ApprovalCardProbe[];
  }[];
}

function readDebug(electronApp: ElectronApplication): Promise<DebugState | undefined> {
  return electronApp.evaluate(
    () => (globalThis as typeof globalThis & { __fengAppDebug?: DebugState }).__fengAppDebug,
  );
}

async function dispatch(page: Page, payload: Record<string, unknown>): Promise<void> {
  await page.evaluate(async (body) => {
    await (window as unknown as TestWindow).fengApp.dispatchCommand(body);
  }, payload);
}

/**
 * 点名派给假成员前先把它登记进派活规则名单：名单里没有的成员不进派活候选，
 * 没登记就派会被当场挡下，成员会话不起，写文件的签条自然也出不来。
 */
async function registerFakeMember(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await (window as unknown as TestWindow).fengApp.dispatchRulesCommand({
      op: 'set',
      data: {
        members: [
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
        defaultMemberOrder: ['fake-member'],
      },
    });
  });
}

async function groups(page: Page, payload: Record<string, unknown>): Promise<void> {
  await page.evaluate(async (body) => {
    await (window as unknown as TestWindow).fengApp.groupsCommand(body);
  }, payload);
}

async function approval(
  page: Page,
  op: string,
  payload: Record<string, unknown> = {},
): Promise<void> {
  await page.evaluate(
    async ({ op: commandOp, payload: commandPayload }) => {
      await (window as unknown as TestWindow).fengApp.approvalCommand({
        op: commandOp,
        ...commandPayload,
      });
    },
    { op, payload },
  );
}

async function pendingCards(
  electronApp: ElectronApplication,
): Promise<readonly ApprovalCardProbe[]> {
  const latest = new Map<string, readonly ApprovalCardProbe[]>();
  for (const state of (await readDebug(electronApp))?.approvalStates ?? []) {
    latest.set(state.sessionId, state.queue);
  }
  return [...latest.values()].flat().filter((card) => card.status === 'pending');
}

async function queueLength(electronApp: ElectronApplication): Promise<number> {
  const debug = await readDebug(electronApp);
  return (
    debug?.approvalStates.filter((state) => state.sessionId === 's29b2-readonly').at(-1)?.queue
      .length ?? 0
  );
}

test('S29b2 禁止改文件：状态栏切换后写操作逐条进审批', async () => {
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await page.setViewportSize({ width: 1280, height: 800 });

    const before = await queueLength(electronApp);
    await page.getByRole('button', { name: '禁止改文件', exact: true }).click();
    await expect(page.getByRole('button', { name: '允许改文件', exact: true })).toBeVisible();
    await expect(page.locator('.statusbar')).toContainText('已禁止改文件');
    await expect
      .poll(async () => (await readDebug(electronApp))?.dispatchStates.at(-1)?.readOnly)
      .toBe(true);

    const readonlyButton = page.getByRole('button', { name: '允许改文件', exact: true });
    await expect(readonlyButton).toHaveAttribute('aria-pressed', 'true');
    const scan = await page.evaluate(() => {
      const channels = (value: string): number[] => {
        const trimmed = value.trim();
        if (trimmed.startsWith('#')) {
          const hex = trimmed.slice(1);
          const full = hex.length === 3 ? hex.replace(/./g, (part) => part + part) : hex;
          return [0, 2, 4].map((at) => Number.parseInt(full.slice(at, at + 2), 16));
        }
        const found =
          trimmed
            .match(/[\d.]+/g)
            ?.slice(0, 3)
            .map(Number) ?? [];
        return found.length === 3 ? found : [0, 0, 0];
      };
      const luminance = (rgb: number[]): number => {
        const [red, green, blue] = rgb.map((channel) => {
          const value = channel / 255;
          return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * red! + 0.7152 * green! + 0.0722 * blue!;
      };
      const root = getComputedStyle(document.documentElement);
      const state = document.querySelector('.dispatch-state')!;
      const foreground = channels(getComputedStyle(state).color);
      const background = channels(root.getPropertyValue('--c-surface'));
      const first = luminance(foreground);
      const second = luminance(background);
      const group = document.querySelector('.statusbar-actions')!;
      return {
        contrast: (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05),
        gap: getComputedStyle(group).columnGap,
      };
    });
    expect(scan.contrast).toBeGreaterThanOrEqual(4.5);
    expect(scan.gap).toBe('8px');

    for (const command of ['write note.txt', 'write other.txt']) {
      await dispatch(page, {
        op: 'operation',
        kind: 'write',
        command,
        sessionId: 's29b2-readonly',
        taskId: 's29b2-readonly-task',
      });
    }
    await expect.poll(() => queueLength(electronApp)).toBe(before + 2);
    const commands = (await readDebug(electronApp))?.approvalStates
      .filter((state) => state.sessionId === 's29b2-readonly')
      .at(-1)
      ?.queue.map((card) => card.command);
    expect(commands).toContain('write note.txt');
    expect(commands).toContain('write other.txt');

    await page.getByRole('button', { name: '允许改文件', exact: true }).click();
    await expect(page.getByRole('button', { name: '禁止改文件', exact: true })).toBeVisible();
    await expect
      .poll(async () => (await readDebug(electronApp))?.dispatchStates.at(-1)?.readOnly)
      .toBe(false);
  } finally {
    await electronApp.close();
  }
});

test('S29b2 已禁止改文件群聊写文件与未知工具都出签条，批准后才写', async () => {
  const { electronApp, page, dataDir } = await launchApp();
  const chatFile = join(dataDir ?? '', 'u18-chat.txt');
  const unknownFile = join(dataDir ?? '', 'u18-unknown.txt');
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await page.getByRole('button', { name: '禁止改文件', exact: true }).click();
    await expect(page.getByRole('button', { name: '允许改文件', exact: true })).toBeVisible();
    await groups(page, {
      op: 'createGroup',
      id: 'g-u18-chat',
      name: '只读写文件',
      members: ['fake-member'],
    });
    await groups(page, {
      op: 'createSession',
      id: 's-u18-chat',
      groupId: 'g-u18-chat',
      appTitle: '只读写文件',
    });
    await groups(page, {
      op: 'send',
      sessionId: 's-u18-chat',
      memberIds: ['fake-member'],
      text: `u18-write:${chatFile} 群聊写文件`,
    });
    await expect.poll(() => pendingCards(electronApp).then((cards) => cards.length)).toBe(1);
    expect(existsSync(chatFile)).toBe(false);
    const card = (await pendingCards(electronApp))[0];
    expect(card?.readOnly).toBe(true);
    expect(card?.why).toBe('禁止改文件时，写操作一件件给你批');
    await approval(page, 'approve', {
      sessionId: card?.approvalId === undefined ? '' : 's-u18-chat~fake-member',
      approvalId: card?.approvalId,
      reason: '批准执行',
    });
    await expect.poll(() => existsSync(chatFile)).toBe(true);

    await groups(page, {
      op: 'send',
      sessionId: 's-u18-chat',
      memberIds: ['fake-member'],
      text: `u18-write:${unknownFile} u18-unknown 未知工具`,
    });
    await expect.poll(() => pendingCards(electronApp).then((cards) => cards.length)).toBe(1);
    expect(existsSync(unknownFile)).toBe(false);
    expect((await pendingCards(electronApp))[0]?.paths).toContain(unknownFile);
  } finally {
    await electronApp.close();
  }
});

test('S29b2 已禁止改文件任务中心写文件出签条，允许改文件后仍待批', async () => {
  const { electronApp, page, dataDir } = await launchApp();
  const taskFile = join(dataDir ?? '', 'u18-task.txt');
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await registerFakeMember(page);
    await page.getByRole('button', { name: '禁止改文件', exact: true }).click();
    await expect(page.getByRole('button', { name: '允许改文件', exact: true })).toBeVisible();
    await groups(page, {
      op: 'createGroup',
      id: 'g-u18-task',
      name: '只读派活',
      members: ['fake-member'],
    });
    await dispatch(page, {
      op: 'dispatch',
      taskId: 'u18-task',
      title: '只读派活写文件',
      groupId: 'g-u18-task',
      memberId: 'fake-member',
      memberIds: ['fake-member'],
      sessionId: 's-u18-task',
      text: `u18-write:${taskFile} 任务中心写文件`,
    });
    await expect.poll(() => pendingCards(electronApp).then((cards) => cards.length)).toBe(1);
    expect(existsSync(taskFile)).toBe(false);
    const card = (await pendingCards(electronApp))[0];
    expect(card?.readOnly).toBe(true);

    await page.getByRole('button', { name: '允许改文件', exact: true }).click();
    await expect(page.getByRole('button', { name: '禁止改文件', exact: true })).toBeVisible();
    await expect.poll(() => pendingCards(electronApp).then((cards) => cards.length)).toBe(1);
    expect((await pendingCards(electronApp))[0]?.readOnlyExited).toBe(true);
    expect(existsSync(taskFile)).toBe(false);
    await expect(page.getByText(/已允许改文件，之前禁止了/)).toBeVisible();
    const exitNotice = page.locator('.dispatch-pause-notice');
    await expect(exitNotice).toContainText(/禁止了.*分钟/);
    await expect(exitNotice).toContainText('期间来了 1 件事');
    await expect(exitNotice).toContainText('还有 1 条在等你批');
    await exitNotice.locator('.app-notice-details summary', { hasText: '查看详情 · 1 条' }).click();
    await expect(exitNotice).toContainText('写入测试文件');
    // 只看这条提示：并行跑时全局快捷键被另一个实例占用，界面上还会多一条快捷键提示条。
    await expect(exitNotice).not.toContainText(/ap-m9-/);
  } finally {
    await electronApp.close();
  }
});

test('S29b2 命令面板键盘切换禁止改文件', async () => {
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await page.setViewportSize({ width: 1024, height: 800 });

    await page.keyboard.press('Control+KeyK');
    await expect(page.getByTestId('command-palette')).toBeVisible();
    await page.keyboard.type('禁止改文件');
    await expect(page.getByRole('option', { name: '禁止改文件', exact: true })).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('command-palette')).toBeHidden();
    await expect(page.getByRole('button', { name: '允许改文件', exact: true })).toBeVisible();

    await page.keyboard.press('Control+KeyK');
    await page.keyboard.type('允许改文件');
    await expect(page.getByRole('option', { name: '允许改文件', exact: true })).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('command-palette')).toBeHidden();
    await expect(page.getByRole('button', { name: '禁止改文件', exact: true })).toBeVisible();
  } finally {
    await electronApp.close();
  }
});

test('S29b2 派活命令：危险字符一律送审，管道每段都只读才放行', async () => {
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await page.getByRole('button', { name: '禁止改文件', exact: true }).click();
    await expect(page.getByRole('button', { name: '允许改文件', exact: true })).toBeVisible();
    const before = await queueLength(electronApp);
    const commands = [
      'type note.txt > out.txt',
      'cat note.txt < in.txt',
      'type note.txt; remove-item out.txt',
      'type note.txt && remove-item out.txt',
      'type $(Get-Content note.txt)',
      'type `Get-Content note.txt`',
      'type note.txt\nremove-item out.txt',
      'type note.txt | remove-item out.txt',
      'find . -delete',
      'find . -exec rm {} +',
      'git diff --output=f.txt --stat',
      'sed -n 1w out.txt',
    ];
    for (const command of commands) {
      await dispatch(page, {
        op: 'operation',
        kind: 'read',
        command,
        sessionId: 's29b2-readonly',
        taskId: 'u18b-shell',
      });
    }
    await expect.poll(() => queueLength(electronApp)).toBe(before + commands.length);

    const safeCommands = [
      'type note.txt | findstr note',
      'Get-Content note.txt',
      'Select-String needle note.txt',
      'git log | head',
      'git log | wc -l',
      'find . -name *.ts -maxdepth 2',
    ];
    for (const command of safeCommands) {
      await dispatch(page, {
        op: 'operation',
        kind: 'read',
        command,
        sessionId: 's29b2-readonly',
        taskId: 'u18b-safe-pipe',
      });
    }
    expect(await queueLength(electronApp)).toBe(before + commands.length);
  } finally {
    await electronApp.close();
  }
});

test('S29b2 auto 成员切不成只读：先停成员，允许改文件才恢复', async () => {
  const { electronApp, page, dataDir } = await launchApp({
    env: { FAKE_AGENT_NO_MODE: '1' },
  });
  const file = join(dataDir ?? '', 'u18b-auto.txt');
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await groups(page, {
      op: 'createGroup',
      id: 'g-u18b-auto',
      name: 'auto 成员群',
      members: ['fake-member'],
    });
    // 当前群已经是自动建的「主对话」，新建的群要切过去才看得到。
    await groups(page, { op: 'switchGroup', groupId: 'g-u18b-auto' });
    await groups(page, {
      op: 'createSession',
      id: 's-u18b-auto',
      groupId: 'g-u18b-auto',
      appTitle: 'auto 成员',
    });
    await page.getByRole('button', { name: '禁止改文件', exact: true }).click();
    await expect(page.getByRole('button', { name: '允许改文件', exact: true })).toBeVisible();
    await groups(page, {
      op: 'send',
      sessionId: 's-u18b-auto',
      memberIds: ['fake-member'],
      text: `u18-write:${file} auto 成员写文件`,
    });

    const member = page.locator('[data-member-id="fake-member"]');
    await expect(member).toContainText('暂停中');
    expect(existsSync(file)).toBe(false);
    await expect(page.getByRole('button', { name: '允许改文件', exact: true })).toHaveAttribute(
      'title',
      /没法禁止，已停：假成员（M5）/,
    );
    await expect(page.locator('.dispatch-state')).toContainText('已禁止改文件 · 已停 1 个');
    await expect(
      page.getByText('已禁止改文件；这几个成员没法禁止，已停：假成员（M5）', { exact: true }),
    ).toBeVisible();

    await page.getByRole('button', { name: '允许改文件', exact: true }).click();
    await expect(page.getByRole('button', { name: '禁止改文件', exact: true })).toBeVisible();
    await expect(member).not.toContainText('已暂停');
    await expect.poll(() => existsSync(file)).toBe(true);
  } finally {
    await electronApp.close();
  }
});

test('S29b2 窄窗只收按钮，暂停和只读状态字留在状态栏外层', async () => {
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await page.setViewportSize({ width: 700, height: 800 });
    await page.getByTestId('statusbar-more').click();
    await page.locator('.statusbar-more').getByRole('button', { name: '禁止改文件' }).click();
    await expect(page.locator('.statusbar .dispatch-state')).toHaveCount(1);
    await expect(
      page.locator('.statusbar-more').getByRole('button', { name: '允许改文件' }),
    ).toBeVisible();
    await page.locator('.statusbar-more').getByRole('button', { name: '全部暂停' }).click();
    await expect(page.locator('.statusbar .dispatch-state')).toHaveCount(2);
    expect(await page.locator('.statusbar-actions .dispatch-pause-btn:visible').count()).toBe(0);
    await expect(
      page.locator('.statusbar-more').getByRole('button', { name: '全部继续' }),
    ).toBeVisible();
    await expect(
      page.locator('.statusbar-more').getByRole('button', { name: '允许改文件' }),
    ).toBeVisible();
  } finally {
    await electronApp.close();
  }
});

test('S29b2 暂停中打开只读会排队，恢复后生效', async () => {
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await page.getByRole('button', { name: '全部暂停', exact: true }).click();
    const statusbar = page.locator('.statusbar');
    await expect(statusbar.getByRole('button', { name: '全部继续', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '禁止改文件', exact: true }).click();
    await expect(
      page.getByRole('button', { name: '禁止改文件已排队，全部继续后生效', exact: true }),
    ).toBeVisible();
    await expect(page.getByText('已排队，恢复后生效', { exact: true })).toBeVisible();
    await statusbar.getByRole('button', { name: '全部继续', exact: true }).click();
    await expect(page.getByRole('button', { name: '允许改文件', exact: true })).toBeVisible();
  } finally {
    await electronApp.close();
  }
});
