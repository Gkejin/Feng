// 覆盖：plugins/task-board plugins/groups apps/shell/src/plugin-command-whitelist.ts packages/contracts/src/plugin-event-owners.ts
import { expect, test, type ElectronApplication } from "@playwright/test";
import { launchApp, openTaskCenter, setWindowWidth } from "./helpers/appWindow";
import { groups, say } from "./helpers/chat";

/**
 * 看门狗预警的两处界面：
 * 任务中心在做的那件报了预警，详情里出预警条、一屏只有一个「停下」，点「停掉这条命令」「继续等」后台都收到；
 * 群聊会话在回话却 3 分钟没新事件，消息流末尾出停滞窄条，点「停止」就收起。
 */

interface CenterTaskProbe {
  readonly id: string;
  readonly title: string;
  readonly status: string;
  readonly claim?: {
    readonly watchAlert?: {
      readonly notifiedAt?: number;
      readonly snoozeUntil?: number;
    };
    readonly watchCommand?: { readonly action?: string };
  } | null;
}

interface DebugProbe {
  readonly taskBoardStates?: readonly {
    readonly center?: { readonly tasks?: readonly CenterTaskProbe[] };
  }[];
  readonly taskCenterCommand?: (
    payload: Record<string, unknown>,
  ) => Promise<unknown>;
}

const SCHEDULER = { role: "scheduler", memberId: "main-brain" };
const DISPATCHER = { role: "dispatcher", memberId: "dispatch" };
const TITLE = "把首页按钮文字统一";

async function center(
  electronApp: ElectronApplication,
  action: string,
  actor: Record<string, unknown>,
  input: Record<string, unknown>,
): Promise<void> {
  await electronApp.evaluate(
    async (_electron, payload) => {
      const debug = (
        globalThis as typeof globalThis & { __fengAppDebug?: DebugProbe }
      ).__fengAppDebug;
      await debug?.taskCenterCommand?.(payload);
    },
    { action, actor, input },
  );
}

async function taskOf(
  electronApp: ElectronApplication,
): Promise<CenterTaskProbe | undefined> {
  return await electronApp.evaluate((_electron, title) => {
    const debug = (
      globalThis as typeof globalThis & { __fengAppDebug?: DebugProbe }
    ).__fengAppDebug;
    return debug?.taskBoardStates
      ?.at(-1)
      ?.center?.tasks?.find((task) => task.title === title);
  }, TITLE);
}

test("任务详情：看门狗预警条、一屏一个停下，停掉这条命令和继续等都送到后台", async () => {
  const { electronApp, page } = await launchApp();
  try {
    await expect(
      page.locator('.statusbar[data-connection="已连接"]'),
    ).toBeVisible();
    // 先关掉自动派给成员，这件由主助手自己标在做：没有成员会话，派活程序不会把它当孤儿放回队里。
    await center(electronApp, "pause", SCHEDULER, {});
    await center(electronApp, "publish", SCHEDULER, {
      title: TITLE,
      goal: "首页三个按钮的文字照文案表改",
      writeScope: ["apps/ui/src/"],
      steps: ["改字", "跑单测"],
      verify: "单测过",
    });
    await expect
      .poll(async () => (await taskOf(electronApp))?.id ?? "")
      .not.toBe("");
    const taskId = (await taskOf(electronApp))?.id ?? "";
    await center(electronApp, "startBySelf", SCHEDULER, {
      taskId,
      who: "前端会话",
    });
    await expect
      .poll(async () => (await taskOf(electronApp))?.status)
      .toBe("claimed");
    await center(electronApp, "watchAlert", DISPATCHER, {
      taskId,
      kind: "command_silent",
      reason: "command_silent",
      detail: "命令 3 分钟没有新输出，请上级定夺",
      elapsedMs: 180_000,
      command: "npx vitest run",
      tailOutput: "✓ 12 个测试通过",
    });
    await expect
      .poll(async () => (await taskOf(electronApp))?.claim?.watchAlert)
      .toBeTruthy();

    const board = await openTaskCenter(page);
    // 不点开也看得到：进行中那一行的小字换成多久没动静。
    const row = board.locator(".tc-row").filter({ hasText: TITLE }).first();
    await expect(row).toContainText("3 分钟没动静");
    await row.click();
    const detail = board.locator(".tc-detail");
    const bar = detail.getByTestId("tc-watch-alert");
    await expect(bar).toBeVisible();
    await expect(bar).toContainText("命令 3 分钟没有新输出");
    await expect(bar).toContainText("可能卡住了，也可能还在跑慢活");
    // 一屏只有一个停：原来的「停下」挪进了条里。
    await expect(
      detail.getByRole("button", { name: "停下", exact: true }),
    ).toHaveCount(1);
    await expect(
      bar.getByRole("button", { name: "停下", exact: true }),
    ).toBeVisible();

    await bar.getByText("看命令和最后几行输出").click();
    await expect(bar.locator(".tc-watch-command")).toHaveText("npx vitest run");

    await bar
      .getByRole("button", { name: "停掉这条命令（npx vitest run）" })
      .click();
    await expect(bar).toContainText("已让它停掉这条命令");
    await expect
      .poll(
        async () => (await taskOf(electronApp))?.claim?.watchCommand?.action,
      )
      .toBe("stop_command");

    // 只重问这一次：排在继续等后面，发出去的定夺是 retry_request，会话不停、条留着。
    const retry = bar.getByRole("button", {
      name: "只重问这一次",
      exact: true,
    });
    await expect(bar.locator(".tc-actions > button")).toHaveText([
      "继续等",
      "只重问这一次",
      "停掉这条命令",
      "停下",
    ]);
    await expect(retry).toHaveAccessibleDescription(/不停会话/u);
    await retry.click();
    await expect(bar).toContainText("已让它把卡住的那次请求重发一遍");
    await expect
      .poll(
        async () => (await taskOf(electronApp))?.claim?.watchCommand?.action,
      )
      .toBe("retry_request");
    await expect(
      detail.getByRole("button", { name: "停下", exact: true }),
    ).toHaveCount(1);

    // 1024、2000 两档宽：四个按钮排一行（顶边对齐），字不折行（高度都一样），各截一张。
    const buttons = bar.locator(".tc-actions > button");
    for (const width of [1024, 2000]) {
      await setWindowWidth(electronApp, width);
      await expect(bar).toBeVisible();
      const boxes = await buttons.evaluateAll((nodes) =>
        nodes.map((node) => {
          const rect = node.getBoundingClientRect();
          return { top: Math.round(rect.top), height: Math.round(rect.height) };
        }),
      );
      expect(boxes).toHaveLength(4);
      // 云端没有同款中文字体，按钮可能因字宽换行；这是字体差异，不改产品布局，像素/几何只在本机核。
      if (process.env["CI"] !== "true") {
        expect(
          new Set(boxes.map((box) => box.top)).size,
          `${width} 宽时按钮折成了两行`,
        ).toBe(1);
        expect(
          new Set(boxes.map((box) => box.height)).size,
          `${width} 宽时有按钮字折行`,
        ).toBe(1);
      }
      await bar.screenshot({
        path: test.info().outputPath(`看门狗预警条-${width}.png`),
      });
    }

    await bar.getByRole("button", { name: "继续等", exact: true }).click();
    await expect(bar).toBeHidden();
    // 后台收到 continue：预警留着、顺延按默认 10 分钟，比新报的 5 分钟长。
    await expect
      .poll(async () => {
        const alert = (await taskOf(electronApp))?.claim?.watchAlert;
        return (alert?.snoozeUntil ?? 0) - (alert?.notifiedAt ?? 0);
      })
      .toBeGreaterThan(5 * 60_000);
    await expect(
      detail.getByRole("button", { name: "停下", exact: true }),
    ).toHaveCount(1);
    await expect(row).not.toContainText("没动静");
  } finally {
    await electronApp.close();
  }
});

test("群聊：会话在回话却 3 分钟没新事件，消息流末尾出停滞窄条，点停止收起", async () => {
  // 后台满 3 分钟才提醒；每 30 秒查一次，头一回查只开始计时，所以最晚要近 4 分钟。
  // 成员停在等审批，这段时间不会有新事件。
  test.setTimeout(420_000);
  const { electronApp, page } = await launchApp();
  try {
    await expect(
      page.locator('.statusbar[data-connection="已连接"]'),
    ).toBeVisible();
    await groups(page, {
      op: "createGroup",
      id: "g-stale",
      name: "停滞提醒",
      members: [{ id: "fake-member", label: "假成员（M5）" }],
    });
    await groups(page, { op: "switchGroup", groupId: "g-stale" });
    await say(page, "approval 先等我批");
    await expect(
      page.locator("section.slip[data-approval-id]").last(),
    ).toBeVisible();

    const bar = page.getByTestId("group-stale-alert");
    await expect(bar).toBeVisible({ timeout: 300_000 });
    await expect(bar).toContainText("没有新进展，还在跑");
    await bar.getByRole("button", { name: "停止", exact: true }).click();
    await expect(bar).toBeHidden();
  } finally {
    await electronApp.close();
  }
});
