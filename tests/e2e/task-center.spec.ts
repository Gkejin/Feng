// 覆盖：plugins/dispatch plugins/dispatch-rules plugins/task-board
import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import {
  capturing,
  launchApp,
  openTaskCenter,
  reviewShots,
  setWindowWidth,
} from './helpers/appWindow';

/**
 * 任务中心走一遍：调度发布 → 派活替假成员领走、起对话 → 成员说完自动交 → 调度验收通过；
 * 任务中心不自动派：发布不带 dispatchNow 的只排队，写「等主助手或你派」，用户点「派出」才派。
 * 改任务只有调度能做，界面只能发、派出、取消这几样。
 */

interface CenterTaskProbe {
  readonly id: string;
  readonly title: string;
  readonly status: string;
  readonly submission?: {
    readonly summary: string;
    readonly drafts?: readonly { readonly memberId: string; readonly ok: boolean }[];
  } | null;
  readonly lastSessionId?: string;
}

interface CenterProbe {
  readonly tasks?: readonly CenterTaskProbe[];
  readonly paused?: boolean;
  readonly lastResult?: {
    readonly action?: string;
    readonly page?: { readonly tasks?: readonly CenterTaskProbe[] };
  };
}

interface DebugProbe {
  readonly taskBoardStates?: readonly { readonly center?: CenterProbe }[];
  readonly taskCenterCommand?: (payload: Record<string, unknown>) => Promise<unknown>;
}

const SCHEDULER = { role: 'scheduler', memberId: 'main-brain' };

function readOnlyTask(title: string, extra: Record<string, unknown> = {}) {
  return {
    title,
    goal: '读一遍说说看',
    readOnly: true,
    steps: ['看一眼', '说一句看到了什么'],
    verify: '回复里说了看到什么',
    pinnedMember: 'fake-member',
    // 测试里调度发布就是点名派：带上 dispatchNow，派活程序有空位就派；要只排队的传 dispatchNow: false。
    dispatchNow: true,
    ...extra,
  };
}

async function schedule(electronApp: ElectronApplication, action: string, input: object) {
  await electronApp.evaluate(
    async (_electron, payload) => {
      const debug = (globalThis as typeof globalThis & { __fengAppDebug?: DebugProbe })
        .__fengAppDebug;
      await debug?.taskCenterCommand?.(payload);
    },
    { action, actor: SCHEDULER, input },
  );
}

async function center(electronApp: ElectronApplication): Promise<CenterProbe> {
  return await electronApp.evaluate(() => {
    const debug = (globalThis as typeof globalThis & { __fengAppDebug?: DebugProbe })
      .__fengAppDebug;
    return debug?.taskBoardStates?.at(-1)?.center ?? {};
  });
}

async function statusOf(electronApp: ElectronApplication, title: string): Promise<string> {
  return (await center(electronApp)).tasks?.find((task) => task.title === title)?.status ?? '';
}

/** 已结束的件不随状态广播发，按页要一页才拿得到；回执落在最近一次中心状态里。 */
async function finishedTasks(
  electronApp: ElectronApplication,
): Promise<readonly CenterTaskProbe[]> {
  await schedule(electronApp, 'finishedPage', { page: 1, pageSize: 50 });
  return await electronApp.evaluate(() => {
    const debug = (globalThis as typeof globalThis & { __fengAppDebug?: DebugProbe })
      .__fengAppDebug;
    const last = debug?.taskBoardStates?.at(-1)?.center?.lastResult;
    return last?.action === 'finishedPage' ? (last.page?.tasks ?? []) : [];
  });
}

/** 任务中心整页：没开就从左栏底打开；根节点是名为「任务中心」的区域，按名字认。 */
async function board(page: Page): Promise<Locator> {
  return await openTaskCenter(page);
}

/**
 * 点名派给假成员前先把它登记进派活规则名单：名单里没有的成员不进派活候选，
 * 没登记就派会被派活规则当场挡下，任务一直停在「待领」，后面等交回、等验收的断言全都等不到。
 */
async function registerFakeMember(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await (
      window as unknown as {
        fengApp: { dispatchRulesCommand(payload: Record<string, unknown>): Promise<unknown> };
      }
    ).fengApp.dispatchRulesCommand({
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

test('任务中心：发布后派给成员，说完自动交，调度验收通过；界面看得到每一步', async () => {
  test.setTimeout(180_000);
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await registerFakeMember(page);
    await schedule(electronApp, 'publish', readOnlyTask('看一眼说明'));
    // 派活每 30 秒也会自己查一次；发布后任务清单一变就派，不用等。
    await expect
      .poll(() => statusOf(electronApp, '看一眼说明'), { timeout: 60_000 })
      .toBe('submitted');
    const task = (await center(electronApp)).tasks?.find((item) => item.title === '看一眼说明');
    expect(task?.submission?.summary).not.toBe('');

    // 页面宽 1280 起三栏并排；窗口 1280 时页面不到 1280，右栏收进抽屉，所以拉到 1440。
    await setWindowWidth(electronApp, 1440);
    const region = await board(page);
    // 待验收默认收着，点组头展开才看得见那件
    const review = region.locator('section[aria-label="待验收"]');
    await expect(review.locator('.tc-head-name')).toHaveText('待验收');
    await review.locator('button.tc-fold').click();
    await expect(review.getByText('看一眼说明')).toBeVisible();

    await schedule(electronApp, 'accept', { taskId: task?.id, note: '看过了' });
    await expect
      .poll(
        async () =>
          (await finishedTasks(electronApp)).find((item) => item.title === '看一眼说明')?.status ??
          '',
      )
      .toBe('accepted');
    // 已结束的也收着，组头写着件数。
    await expect(region.locator('section[aria-label="已结束"] .tc-count')).toHaveText('1');
  } finally {
    await electronApp.close();
  }
});

test('任务中心：发布不点名派的只排队，界面点「派出」才派；界面改不了任务', async () => {
  test.setTimeout(180_000);
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await registerFakeMember(page);
    await schedule(electronApp, 'publish', readOnlyTask('先等着'));
    await expect.poll(() => statusOf(electronApp, '先等着'), { timeout: 60_000 }).toBe('submitted');
    await setWindowWidth(electronApp, 1440);
    const region = await board(page);
    // 「自动派给成员」开关去掉了：栏顶只剩全部暂停。
    await expect(region.getByText('自动派给成员')).toHaveCount(0);

    await schedule(electronApp, 'publish', readOnlyTask('没点名派的', { dispatchNow: false }));
    await page.waitForTimeout(3_000);
    expect(await statusOf(electronApp, '没点名派的')).toBe('open');

    // 界面那条路只认用户：冒充调度验收被主进程挡在动作白名单外。
    const forged = await page.evaluate(async () => {
      try {
        await (
          window as unknown as {
            fengApp: { taskBoardCommand(payload: object): Promise<unknown> };
          }
        ).fengApp.taskBoardCommand({
          op: 'center',
          action: 'accept',
          actor: { role: 'scheduler', memberId: 'main-brain' },
          input: { taskId: 'x', note: '冒充' },
        });
        return 'sent';
      } catch (error) {
        return String(error);
      }
    });
    expect(forged).toContain(
      '任务中心里界面能做的只有：state、pause、resume、publish、cancel、reassign、reopen、finishedPage、watchDecision、report、release、lookup',
    );

    // 排队那一行写在等谁派；点开有「派出」，点了才派。
    const queued = region.locator('section[aria-label="排队中"]');
    const row = queued.locator('.tc-item', { hasText: '没点名派的' });
    await expect(row).toContainText('等主助手或你派');
    await row.locator('.tc-row').click();
    await region.getByRole('button', { name: '派出', exact: true }).click();
    await expect
      .poll(() => statusOf(electronApp, '没点名派的'), { timeout: 60_000 })
      .toBe('submitted');
  } finally {
    await electronApp.close();
  }
});

test('任务中心：在做的活会话没了（风或电脑中途关掉）标「中断了」，不自动重派；点「接着做」才接着派', async () => {
  test.setTimeout(180_000);
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await registerFakeMember(page);
    await schedule(
      electronApp,
      'publish',
      readOnlyTask('关机前在做的', { id: 'zhongduan', dispatchNow: false }),
    );
    await expect.poll(() => statusOf(electronApp, '关机前在做的')).toBe('open');
    // 照关机前的样子摆好：这件被领走、领它的会话现在已经不在了（相当于重启后对不上会话）。
    await electronApp.evaluate(
      async (_electron, payload) => {
        const debug = (globalThis as typeof globalThis & { __fengAppDebug?: DebugProbe })
          .__fengAppDebug;
        await debug?.taskCenterCommand?.(payload);
      },
      {
        action: 'claim',
        actor: { role: 'dispatcher' },
        input: {
          taskId: 'zhongduan',
          memberId: 'fake-member',
          sessionId: '关机前的会话',
          manual: true,
        },
      },
    );
    // 派活对账：放回排队、记中断，不自动重派。
    await expect
      .poll(
        async () =>
          String(
            (
              (await center(electronApp)).tasks?.find((task) => task.id === 'zhongduan') as
                { blocked?: string } | undefined
            )?.blocked ?? '',
          ),
        { timeout: 60_000 },
      )
      .toContain('中断了');
    await page.waitForTimeout(3_000);
    expect(await statusOf(electronApp, '关机前在做的')).toBe('open');

    await setWindowWidth(electronApp, 1440);
    const region = await board(page);
    const row = region.locator('section[aria-label="排队中"] .tc-item', {
      hasText: '关机前在做的',
    });
    await expect(row).toContainText('中断了');
    await row.locator('.tc-row').click();
    // 丢掉会当场删副本、撤销救不回：先原地问一句，点「先不丢」什么都不动。
    await region.getByRole('button', { name: '丢掉', exact: true }).click();
    await expect(region.getByText('删了拿不回。确定丢掉？')).toBeVisible();
    await region.getByRole('button', { name: '先不丢', exact: true }).click();
    await expect(region.getByText('删了拿不回。确定丢掉？')).toHaveCount(0);
    expect(await statusOf(electronApp, '关机前在做的')).toBe('open');
    await region.getByRole('button', { name: '接着做', exact: true }).click();
    await expect
      .poll(() => statusOf(electronApp, '关机前在做的'), { timeout: 60_000 })
      .toBe('submitted');
  } finally {
    await electronApp.close();
  }
});

test('任务中心：点「新任务」写一句发出，栏里露出刚发的那件', async () => {
  test.setTimeout(120_000);
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await setWindowWidth(electronApp, 1440);
    const region = await board(page);
    // 还没有任务时页头不出「新任务」，只留空状态里「写下要做的事」。
    await expect(region.getByRole('button', { name: '新任务' })).toHaveCount(0);
    await region.getByRole('button', { name: '写下要做的事' }).click();
    const compose = page.getByRole('form', { name: '新任务' });
    await expect(compose).toBeVisible();
    const title = '端到端新任务：写一句总结';
    await compose.getByLabel('要做什么').fill(title);
    await compose.getByLabel('要做什么').press('Enter');
    // 发出后表单收起，那件在栏里就地展开：先说它现在怎样
    await expect(compose).toHaveCount(0);
    const row = region.locator('li.tc-item').filter({ hasText: title });
    await expect(row.locator('.tc-row-title')).toHaveText(title);
    await expect(row.locator('button.tc-row')).toHaveAttribute('aria-expanded', 'true');
    await expect(row.locator('.tc-detail')).toBeVisible();
    await expect(row.locator('.tc-lead')).toBeVisible();
  } finally {
    await electronApp.close();
  }
});

test('任务中心：通过后排在后面的那件接着在同一个对话里做', async () => {
  test.setTimeout(180_000);
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await registerFakeMember(page);
    await schedule(electronApp, 'publish', readOnlyTask('先看甲', { id: 'jia' }));
    await schedule(
      electronApp,
      'publish',
      readOnlyTask('接着看乙', { dependsOn: ['jia'], sessionPolicy: 'continue' }),
    );
    await expect.poll(() => statusOf(electronApp, '先看甲'), { timeout: 60_000 }).toBe('submitted');
    expect(await statusOf(electronApp, '接着看乙')).toBe('open');
    await schedule(electronApp, 'accept', { taskId: 'jia', note: '看过了' });
    await expect
      .poll(() => statusOf(electronApp, '接着看乙'), { timeout: 60_000 })
      .toBe('submitted');
    const tasks = [
      ...((await center(electronApp)).tasks ?? []),
      ...(await finishedTasks(electronApp)),
    ];
    const first = tasks.find((task) => task.title === '先看甲');
    const second = tasks.find((task) => task.title === '接着看乙');
    expect(second?.lastSessionId).not.toBe('');
    expect(second?.lastSessionId).toBe(first?.lastSessionId);
  } finally {
    await electronApp.close();
  }
});

test('任务中心审查截图：分组、在等前面、待验收、已取消、暂停、点开详情', async () => {
  test.skip(!capturing('S27'), '只在拍审查截图时跑：CAPTURE_UI_SHOTS 写 S27');
  test.setTimeout(240_000);
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await schedule(electronApp, 'publish', {
      id: 'zu',
      title: '把说明拆成两步',
      goal: '说明分两步写完',
      container: true,
    });
    await schedule(
      electronApp,
      'publish',
      readOnlyTask('第一步：读一遍说明', { id: 'yi', parentId: 'zu' }),
    );
    await schedule(
      electronApp,
      'publish',
      readOnlyTask('第二步：写一句总结', {
        parentId: 'zu',
        dependsOn: ['yi'],
        pinnedMember: '没人',
      }),
    );
    await schedule(electronApp, 'publish', readOnlyTask('看一眼更新日志', { id: 'kan' }));
    await schedule(
      electronApp,
      'publish',
      readOnlyTask('旧需求：改标题', { id: 'jiu', pinnedMember: '没人' }),
    );
    await schedule(electronApp, 'cancel', { taskId: 'jiu', reason: '需求改了，不做了' });
    await expect
      .poll(() => statusOf(electronApp, '看一眼更新日志'), { timeout: 60_000 })
      .toBe('submitted');
    await expect
      .poll(() => statusOf(electronApp, '第一步：读一遍说明'), { timeout: 60_000 })
      .toBe('submitted');
    await schedule(electronApp, 'accept', { taskId: 'yi', note: '读过了' });
    await setWindowWidth(electronApp, 1440);
    const show = async (): Promise<void> => {
      const region = await board(page);
      const fold = region.locator('section[aria-label="待验收"] button.tc-fold');
      if ((await fold.getAttribute('aria-expanded')) !== 'true') await fold.click();
      const row = region.getByRole('button', { name: /看一眼更新日志/u });
      if ((await row.getAttribute('aria-expanded')) !== 'true') await row.click();
      const extra = region.locator('details.tc-extra');
      if ((await extra.getAttribute('open')) === null)
        await extra.locator('summary').first().click();
      await expect(region.locator('.tc-detail')).toBeVisible();
      await page.mouse.move(-1, -1);
    };
    await (await board(page)).getByRole('button', { name: '关掉', exact: true }).click();
    await reviewShots({ electronApp, page, screen: 'S27', subject: 'S27-任务中心', arrange: show });
  } finally {
    await electronApp.close();
  }
});

test('任务中心：方案并行稿——几家各出一份、整合的那家合成一份交上来，详情里并排看几份初稿', async () => {
  test.setTimeout(240_000);
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    // 方案类的活由 Claude Code 和 Codex 各出一份、Claude Code 整合：出稿的只认主力；端到端里驱动给真成员都换成假成员。
    await page.evaluate(async () => {
      const app = (
        window as unknown as {
          fengApp: { dispatchRulesCommand(payload: Record<string, unknown>): Promise<unknown> };
        }
      ).fengApp;
      await app.dispatchRulesCommand({
        op: 'set',
        data: {
          members: ['claude', 'codex', 'fake-member'].map((memberId) => ({
            memberId,
            enabled: true,
            tags: [],
            maxConcurrent: 2,
            keepSession: true,
            modelSelectable: false,
          })),
          defaultMemberOrder: ['fake-member'],
          // 规则整份替换：标签也要给，不然没有「方案」这个标签可命中。
          taskTags: [{ id: 'plan', name: '方案', keywords: ['方案'] }],
          proposalRules: [
            {
              id: 'e2e-plan',
              when: { tags: ['plan'] },
              drafters: ['claude', 'codex'],
              integrator: 'claude',
              enabled: true,
            },
          ],
        },
      });
    });
    await schedule(electronApp, 'publish', {
      title: '出一份整理说明的方案',
      goal: '方案写清怎么整理',
      readOnly: true,
      steps: ['看现状', '写出做法'],
      verify: '方案写清了改什么、验收标准',
      // 调度发布就是点名派：任务中心不自动派。
      dispatchNow: true,
    });
    await expect
      .poll(() => statusOf(electronApp, '出一份整理说明的方案'), { timeout: 150_000 })
      .toBe('submitted');
    const task = (await center(electronApp)).tasks?.find(
      (item) => item.title === '出一份整理说明的方案',
    );
    expect(task?.submission?.drafts?.map((draft) => draft.memberId)).toEqual(['claude', 'codex']);
    expect(task?.submission?.drafts?.every((draft) => draft.ok)).toBe(true);

    await setWindowWidth(electronApp, 1440);
    const region = await board(page);
    // 交回的件在待验收里，那组默认收着；点开一件后原稿收在「详细要求和改动」里
    const fold = region.locator('section[aria-label="待验收"] button.tc-fold');
    const row = region
      .locator('li.tc-item')
      .filter({ hasText: '出一份整理说明的方案' })
      .locator('button.tc-row');
    const extra = region.locator('details.tc-extra');
    const openDetail = async (): Promise<void> => {
      if ((await fold.getAttribute('aria-expanded')) !== 'true') await fold.click();
      if ((await row.getAttribute('aria-expanded')) !== 'true') await row.click();
      if ((await extra.getAttribute('open')) === null)
        await extra.locator('summary').first().click();
    };
    await openDetail();
    await expect(region.getByRole('heading', { name: '整合前各成员的初稿' })).toBeVisible();
    await expect(region.getByRole('region', { name: 'Claude Code 的初稿' })).toBeVisible();
    await expect(region.locator('.tc-draft')).toHaveCount(2);
    // 换了窗口宽度整页还开着；被关了就重新打开。
    const openBoard = async (): Promise<void> => {
      await board(page);
      await openDetail();
    };
    await reviewShots({
      electronApp,
      page,
      screen: '任务中心初稿',
      subject: '任务中心-初稿',
      arrange: async () => {
        await openBoard();
        await region.getByRole('heading', { name: '整合前各成员的初稿' }).scrollIntoViewIfNeeded();
      },
    });
    // 并排看：整合后的放第一栏，几家原稿跟在后面。
    await region.getByRole('button', { name: '并排看' }).click();
    const compare = page.getByRole('dialog', { name: /并排看初稿/u });
    await expect(compare.locator('.tc-compare-column')).toHaveCount(3);
    await expect(compare.getByRole('region', { name: 'Codex 的初稿' })).toBeVisible();
    await reviewShots({
      electronApp,
      page,
      screen: '任务中心初稿',
      subject: '任务中心-并排看',
      arrange: async () => {
        if (!(await compare.isVisible())) {
          await openBoard();
          await region.getByRole('button', { name: '并排看' }).click();
        }
        await expect(compare).toBeVisible();
      },
    });
    await compare.getByRole('button', { name: '关闭' }).click();
    await expect(compare).toHaveCount(0);
  } finally {
    await electronApp.close();
  }
});

test('任务中心：宽屏铺开；「已结束」一页 20 件，上一页、下一页翻看', async () => {
  test.setTimeout(240_000);
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await setWindowWidth(electronApp, 1920);
    // 发布不点名派的只排队，不会被派走；再一件件取消，攒 45 件已结束。
    for (let index = 1; index <= 45; index += 1) {
      const id = `jieshu${String(index)}`;
      await schedule(
        electronApp,
        'publish',
        readOnlyTask(`结束的第 ${String(index)} 件`, { id, dispatchNow: false }),
      );
      await schedule(electronApp, 'cancel', { taskId: id, reason: '测翻页' });
    }
    const region = await board(page);
    // 宽屏不再只用中间 1200 宽：内容列跟着铺开。
    const inner = await region.locator('.tc-page-inner').boundingBox();
    expect(inner?.width ?? 0).toBeGreaterThan(1400);
    const finished = region.locator('section[aria-label="已结束"]');
    await expect(finished.locator('.tc-count')).toHaveText('45');
    await finished.getByRole('button', { name: /已结束/ }).click();
    const rows = finished.locator('.tc-list').first().locator('.tc-item');
    await expect(rows).toHaveCount(20);
    const pager = finished.getByRole('navigation', { name: '已结束翻页' });
    await expect(pager).toContainText('第 1 / 3 页');
    await expect(pager.getByRole('button', { name: '上一页' })).toBeDisabled();
    await pager.getByRole('button', { name: '下一页' }).click();
    await expect(pager).toContainText('第 2 / 3 页');
    await expect(rows).toHaveCount(20);
    await pager.getByRole('button', { name: '下一页' }).click();
    await expect(pager).toContainText('第 3 / 3 页');
    await expect(rows).toHaveCount(5);
    await expect(pager.getByRole('button', { name: '下一页' })).toBeDisabled();
    await pager.getByRole('button', { name: '回到最近的' }).click();
    await expect(pager).toContainText('第 1 / 3 页');
    await expect(rows).toHaveCount(20);
  } finally {
    await electronApp.close();
  }
});
