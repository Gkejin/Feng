// 覆盖：全部
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { launchApp } from './helpers/appWindow';

type TestWindow = Window & {
  fengApp: Window['fengApp'] & {
    groupsCommand(payload: Record<string, unknown>): Promise<unknown>;
    acpCommand(payload: { op: string; payload?: Record<string, unknown> }): Promise<unknown>;
    approvalCommand(payload: Record<string, unknown>): Promise<unknown>;
  };
};

interface DebugState {
  readonly acpEvents: readonly {
    readonly type: string;
    readonly sessionId?: string;
    readonly status?: string;
  }[];
  readonly groupStates: readonly {
    readonly page?: { readonly messages: readonly { readonly text: string }[] };
  }[];
  readonly approvalStates: readonly {
    readonly sessionId: string;
    readonly queue: readonly {
      readonly approvalId: string;
      readonly command: string;
      readonly status: string;
      readonly withdrawn?: boolean;
    }[];
  }[];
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
    async ({ op: name, payload: body }) => {
      await (window as unknown as TestWindow).fengApp.groupsCommand({
        op: name,
        ...body,
      });
    },
    { op, payload },
  );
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

async function acp(page: Page, op: string, payload: Record<string, unknown> = {}): Promise<void> {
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

async function seed(page: Page, pidFileA: string, pidFileB: string): Promise<void> {
  await groups(page, 'createGroup', {
    id: 'g-pause',
    name: '双成员暂停群',
    members: ['fake', 'fake-member'],
  });
  await groups(page, 'createSession', { id: 's-pause', groupId: 'g-pause', appTitle: '暂停验证' });
  // 成员列表只渲染当前激活的群：启动已建好「主对话」，新建的群不会自动切过去，先切到 g-pause。
  await groups(page, 'switchGroup', { groupId: 'g-pause' });
  // 甲卡在待批操作上，保证暂停按钮点下去时它确实还在这一轮；spawn 同时留下孙进程供验收。
  await acp(page, 'start', {
    memberId: 'fake',
    sessionId: 's-pause~fake',
    pidFile: pidFileA,
  });
  await acp(page, 'start', {
    memberId: 'fake-member',
    sessionId: 's-pause~fake-member',
    pidFile: pidFileB,
  });
  await groups(page, 'send', {
    sessionId: 's-pause',
    memberIds: ['fake', 'fake-member'],
    text: 'o2-danger spawn 两位成员等确认',
  });
  // 暂停入口在左栏「已接入的产品」（默认收起）。两位假成员显示名相同，名单按名字去重只列一行（fake）；
  // 乙（fake-member）的那一轮由下面的审批状态和孙进程守着。
  const products = page.getByRole('region', { name: '已接入的产品' });
  const fold = products.locator('.side-fold');
  if ((await fold.getAttribute('aria-expanded')) !== 'true') await fold.click();
  await expect(products.locator('[data-member-id="fake"]')).toContainText('等你批准');
}

test('S29c 左栏「已接入的产品」暂停一个假成员，另一个照常回话；恢复提示带时长', async () => {
  const { electronApp, page, dataDir } = await launchApp();
  const pidFileA = join(dataDir ?? '', 'member-pause-a-grand.pid');
  const pidFileB = join(dataDir ?? '', 'member-pause-b-grand.pid');
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await page.setViewportSize({ width: 1280, height: 800 });
    await seed(page, pidFileA, pidFileB);
    await expect
      .poll(() => {
        try {
          const parsed = JSON.parse(readFileSync(pidFileA, 'utf8')) as { grand?: number };
          return typeof parsed.grand === 'number' ? parsed.grand : 0;
        } catch {
          return 0;
        }
      })
      .toBeGreaterThan(0);
    const grandA = (JSON.parse(readFileSync(pidFileA, 'utf8')) as { grand: number }).grand;
    const grandB = (JSON.parse(readFileSync(pidFileB, 'utf8')) as { grand: number }).grand;
    expect(processState(grandA)).toBe('ALIVE');
    expect(processState(grandB)).toBe('ALIVE');

    const memberA = page
      .getByRole('region', { name: '已接入的产品' })
      .locator('[data-member-id="fake"]');
    // 观感：平时一行只有印章、名字、状态词，暂停入口透明不占位；悬停才在原位显出图标按钮，
    // 且名字宽度、右端槽宽度都不变（复审指出的常显按钮挤名字这一条要被 e2e 锁住）。
    await page.mouse.move(-1, -1);
    const before = await memberA.evaluate((li) => ({
      name: li.querySelector('.person-name')!.getBoundingClientRect().width,
      end: li.querySelector('.person-end')!.getBoundingClientRect().width,
      btnOpacity: getComputedStyle(li.querySelector('.member-pause')!).opacity,
    }));
    expect(Number(before.btnOpacity)).toBeLessThan(0.1);
    await memberA.hover();
    await expect
      .poll(() =>
        memberA.evaluate((li) =>
          Number(getComputedStyle(li.querySelector('.member-pause')!).opacity),
        ),
      )
      .toBeGreaterThan(0.9);
    const after = await memberA.evaluate((li) => ({
      name: li.querySelector('.person-name')!.getBoundingClientRect().width,
      end: li.querySelector('.person-end')!.getBoundingClientRect().width,
    }));
    expect(after.name).toBeCloseTo(before.name, 1);
    expect(after.end).toBeCloseTo(before.end, 1);
    await memberA.getByRole('button', { name: '暂停 假成员（M5） 这一轮' }).click();
    await expect(memberA).toContainText('暂停中');
    await expect(memberA.getByRole('button', { name: '继续 假成员（M5）' })).toBeVisible();
    await expect(page.getByRole('list', { name: '已接入的产品' })).toBeVisible();
    const pausedContrast = await page.evaluate(() => {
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
      const foreground = channels(
        getComputedStyle(document.querySelector('.person em.is-paused')!).color,
      );
      const background = channels(root.getPropertyValue('--c-surface'));
      const first = luminance(foreground);
      const second = luminance(background);
      return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
    });
    expect(pausedContrast).toBeGreaterThanOrEqual(4.5);
    await expect
      .poll(async () =>
        (await readDebug(electronApp))?.acpEvents.some(
          (event) =>
            event.type === 'acp/state' &&
            event.sessionId === 's-pause~fake' &&
            event.status === 'closed',
        ),
      )
      .toBe(true);
    await expect.poll(() => processState(grandA), { timeout: 10000 }).toBe('GONE');
    expect(processState(grandB)).toBe('ALIVE');

    // 乙仍在等待审批：先批准乙，证明暂停甲没有误伤乙的这一轮。
    const approvalState = (await readDebug(electronApp))?.approvalStates
      .filter((state) => state.sessionId === 's-pause~fake-member')
      .at(-1)
      ?.queue.find((card) => card.status === 'pending' && card.command.includes('rm -rf build'));
    expect(approvalState?.approvalId).toBeTruthy();
    await approval(page, 'approve', {
      sessionId: 's-pause~fake-member',
      approvalId: approvalState?.approvalId,
      reason: '批准执行',
    });
    await expect(page.getByText('已经删掉，接着往下做。', { exact: true })).toBeVisible();

    // 甲暂停期间发的话只进 driver 队列。
    await groups(page, 'send', {
      sessionId: 's-pause',
      memberIds: ['fake'],
      text: '甲暂停期间排队的话',
    });
    await expect
      .poll(async () =>
        (await readDebug(electronApp))?.groupStates.some(
          (state) =>
            state.page?.messages.some((message) => message.text === '甲暂停期间排队的话') === true,
        ),
      )
      .toBe(true);

    await memberA.getByRole('button', { name: '继续 假成员（M5）' }).click();
    await expect(page.getByText('收到第 1 轮：甲暂停期间排队的话', { exact: true })).toBeVisible();
    // 恢复后不再标「暂停中」；空闲时行里不写状态词。
    await expect(memberA).not.toContainText('暂停中');
    const resumeNotice = page.locator('.member-resume-notice').filter({ hasText: '停了' });
    const notice = resumeNotice;
    await expect(notice).toBeVisible();
    await expect(notice).toContainText('假成员（M5）已恢复，停了');
    await expect(notice).not.toContainText('fake已恢复');
    await expect(notice).toContainText(/停了.*分钟/);
    await expect(notice).toContainText('暂停时那一轮没回完');
    // 照排出来的文字验数字两侧半角空格，不只看源码字符串。
    expect(await notice.locator('.app-notice-text').innerText()).toContain('停了不到 1 分钟');
    expect(await notice.locator('.app-notice-text').innerText()).toContain('等着的 1 条现在发给它');
    const layout = await notice.evaluate((bar) => {
      const text = bar.querySelector('.app-notice-text')!;
      const button = bar.querySelector('button')!;
      const textStyle = getComputedStyle(text);
      const bodyRect = text.getBoundingClientRect();
      const buttonRect = button.getBoundingClientRect();
      const keeps = [...bar.querySelectorAll('.app-notice-num')].map((el) => ({
        text: el.textContent ?? '',
        lines: el.getClientRects().length,
      }));
      return {
        buttonWhiteSpace: getComputedStyle(button).whiteSpace,
        buttonWidth: buttonRect.width,
        bodyRight: bodyRect.right,
        buttonLeft: buttonRect.left,
        centerDiff: Math.abs(
          bodyRect.top + bodyRect.height / 2 - (buttonRect.top + buttonRect.height / 2),
        ),
        // 正文没有被截断：内容高度不超过可见高度。
        truncated: text.scrollHeight > text.clientHeight + 1,
        textWrap: textStyle.textWrap,
        wordBreak: textStyle.wordBreak,
        overflowWrap: textStyle.overflowWrap,
        lineBreak: textStyle.lineBreak,
        // 提示条进了提示条栈（NoticeStack）后自己不再固定定位，由栈固定在状态栏或输入框区上方。
        position: getComputedStyle(bar.closest('.notice-stack') ?? bar).position,
        width: bar.getBoundingClientRect().width,
        // 栈贴着输入框区（composer）时，每条撑满输入框那一栏；否则单条最宽 480。
        anchor: bar.closest('.notice-stack')?.getAttribute('data-anchor') ?? '',
        stackWidth: (bar.closest('.notice-stack') ?? bar).getBoundingClientRect().width,
        keeps,
      };
    });
    expect(layout.buttonWhiteSpace).toBe('nowrap');
    expect(layout.buttonWidth).toBeGreaterThanOrEqual(32);
    expect(layout.bodyRight).toBeLessThanOrEqual(layout.buttonLeft);
    // 共用提示条底部居中，按钮对多行正文垂直居中，不再要求顶部齐平。
    expect(layout.centerDiff).toBeLessThanOrEqual(2);
    expect(layout.truncated).toBe(false);
    // 正文用 pretty 收尾，末行不会只剩一两个字。
    expect(layout.textWrap).toBe('pretty');
    // 中文只在标点处折行：不在词中拆，也不把末行缩成一两个字。
    expect(layout.wordBreak).toBe('keep-all');
    expect(layout.overflowWrap).toBe('normal');
    expect(layout.lineBreak).toBe('strict');
    expect(layout.position).toBe('fixed');
    // 宽度：栈贴着输入框区时撑满输入框那一栏（t2044 定的，和正文、输入框共用左右边线），
    // 不超出栈；没贴输入框区时最宽 480。
    if (layout.anchor === 'composer') {
      expect(Math.abs(layout.width - layout.stackWidth)).toBeLessThanOrEqual(1);
    } else {
      expect(layout.width).toBeLessThanOrEqual(480);
    }
    // 「1 分钟」「1 条」整体不拆行：包住它们的元素只占一行。
    expect(layout.keeps.find((keep) => keep.text.includes('分钟'))?.lines).toBe(1);
    expect(layout.keeps.find((keep) => keep.text.includes('条'))?.lines).toBe(1);
    // 暂停通知留在原位会盖住恢复提示的关闭按钮：先把上面那条暂停通知关掉，再验恢复提示可点。
    const pauseNotice = page.locator('.dispatch-pause-notice');
    if (await pauseNotice.isVisible()) {
      await pauseNotice.getByRole('button', { name: '关上' }).click();
    }
    await notice.getByRole('button', { name: '关上' }).click();
    await expect(notice).toBeHidden();
  } finally {
    await electronApp.close();
  }
});
