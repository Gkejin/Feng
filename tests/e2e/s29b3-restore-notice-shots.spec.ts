// 覆盖：plugins/dispatch
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import {
  expect,
  test,
  type ElectronApplication,
  type Locator,
  type Page,
} from "@playwright/test";
import {
  prepareShot,
  shotFileName,
  SHOT_WIDTHS,
  THEMES,
} from "./helpers/appWindow";
import { launchShotApp, SHOT_MEMBERS } from "./helpers/shotFixture";

type TestWindow = Window & {
  fengApp: Window["fengApp"] & {
    dispatchCommand(payload: Record<string, unknown>): Promise<unknown>;
    dispatchRulesCommand(payload: Record<string, unknown>): Promise<unknown>;
    groupsCommand(payload: Record<string, unknown>): Promise<unknown>;
  };
};

async function command(
  page: Page,
  channel: "dispatchCommand" | "groupsCommand",
  payload: Record<string, unknown>,
): Promise<void> {
  await page.evaluate(
    async ({ name, body }) => {
      await (window as unknown as TestWindow).fengApp[name](body);
    },
    { name: channel, body: payload },
  );
}

interface DebugState {
  readonly approvalStates: readonly {
    readonly queue: readonly { readonly status: string }[];
  }[];
}

async function expectPanelAboveStatusbar(
  page: Page,
  notice: Locator,
): Promise<void> {
  const panel = notice.locator(".app-notice-details ul");
  await expect(panel).toBeVisible();
  const box = await panel.boundingBox();
  const statusTop = await page
    .locator(".statusbar")
    .evaluate((element) => element.getBoundingClientRect().top);
  expect(box).not.toBeNull();
  if (box !== null) {
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(statusTop + 0.5);
  }
  expect(
    await notice.evaluate((element) => getComputedStyle(element).paddingRight),
  ).toBe("12px");
}

async function waitForPendingCard(
  electronApp: ElectronApplication,
): Promise<void> {
  await expect
    .poll(async () => {
      const debug = await electronApp.evaluate(
        () =>
          (globalThis as typeof globalThis & { __fengAppDebug?: DebugState })
            .__fengAppDebug,
      );
      return (debug?.approvalStates ?? []).reduce(
        (count, state) =>
          count +
          state.queue.filter((card) => card.status === "pending").length,
        0,
      );
    })
    .toBeGreaterThan(0);
}

test("截图：S29b3 恢复提示 · 浅深两色 · 1280 与 1024", async () => {
  test.skip(
    process.env["CI"] === "true",
    "截图用例依赖本机假成员与原生窗口时序，云端不作为门禁",
  );
  test.setTimeout(600_000);
  const pauseShotDir = test.info().outputPath("全部暂停");
  const readonlyShotDir = test.info().outputPath("禁止改文件");
  await mkdir(pauseShotDir, { recursive: true });
  await mkdir(readonlyShotDir, { recursive: true });
  const pauseTextByTheme: Record<string, string> = {};
  const shotMember = SHOT_MEMBERS[0];
  if (shotMember === undefined) throw new Error("截图假成员没备齐");
  for (const theme of THEMES) {
    for (const width of SHOT_WIDTHS) {
      // 每档用全新应用，排队任务和恢复提示不跨主题累积，浅深两色才是同一状态。
      const { electronApp, page } = await launchShotApp();
      try {
        await expect(
          page.locator('.statusbar[data-connection="已连接"]'),
        ).toBeVisible();
        await prepareShot({ electronApp, page, theme, width });
        // 386172f 起不在派活名单里的成员不派活：先把截图假成员登记进名单（写法照 510d5be），
        // 暂停期间派的那件才会排上队，恢复提示才写得出「排队的 1 件」。
        await page.evaluate(async (memberId) => {
          await (window as unknown as TestWindow).fengApp.dispatchRulesCommand({
            op: "set",
            data: {
              members: [
                {
                  memberId,
                  enabled: true,
                  tags: [],
                  // 恢复后先跑暂停时排队的那件，只读那件要同时派出去才等得到签条：给两个名额。
                  maxConcurrent: 2,
                  keepSession: true,
                  modelSelectable: true,
                },
              ],
              assignmentRules: [],
              defaultMemberOrder: [memberId],
            },
          });
        }, shotMember.id);

        await page
          .getByRole("button", { name: "全部暂停", exact: true })
          .click();
        await expect(
          page.getByRole("button", { name: "全部继续", exact: true }),
        ).toBeVisible();
        await command(page, "groupsCommand", {
          op: "createGroup",
          id: `g-pause-resume-${theme}-${width}`,
          name: "暂停恢复截图群",
          members: [shotMember.id],
        });
        await page.screenshot({
          path: join(pauseShotDir, shotFileName("全部暂停中", theme, width)),
          animations: "disabled",
        });
        await command(page, "dispatchCommand", {
          op: "dispatch",
          taskId: `t-pause-resume-${theme}-${width}`,
          title: "暂停期间排队的工作",
          groupId: `g-pause-resume-${theme}-${width}`,
          memberId: shotMember.id,
          memberIds: [shotMember.id],
          text: "等恢复后再做",
        });
        await page
          .getByRole("button", { name: "全部继续", exact: true })
          .click();
        const pauseNotice = page.locator(".dispatch-pause-notice");
        await expect(pauseNotice).toContainText(/已全部恢复，停了.*分钟/);
        await expect(pauseNotice).toContainText("排队的");
        expect(
          await pauseNotice.locator(".app-notice-text").innerText(),
        ).toContain("停了不到 1 分钟");
        expect(
          await pauseNotice.locator(".app-notice-text").innerText(),
        ).toContain("排队的 1 件没动");
        pauseTextByTheme[theme] = await pauseNotice
          .locator(".app-notice-text")
          .innerText();
        await page.screenshot({
          path: join(
            pauseShotDir,
            shotFileName("全部暂停恢复提示", theme, width),
          ),
          animations: "disabled",
        });
        await pauseNotice.getByText("查看详情（").click();
        await expectPanelAboveStatusbar(page, pauseNotice);
        await expect(
          pauseNotice.locator(".app-notice-details ul"),
        ).not.toContainText(/m9-t-pause-resume|t-pause-resume/);
        await page.screenshot({
          path: join(
            pauseShotDir,
            shotFileName("全部暂停恢复提示展开", theme, width),
          ),
          animations: "disabled",
        });
        await pauseNotice.getByRole("button", { name: "关上" }).click();

        await page
          .getByRole("button", { name: "禁止改文件", exact: true })
          .click();
        await expect(
          page.getByRole("button", { name: "允许改文件", exact: true }),
        ).toBeVisible();
        const groupId = `g-readonly-resume-${theme}-${width}`;
        await command(page, "groupsCommand", {
          op: "createGroup",
          id: groupId,
          name: "只读恢复截图群",
          members: [shotMember.id],
        });
        await page.screenshot({
          path: join(
            readonlyShotDir,
            shotFileName("禁止改文件中", theme, width),
          ),
          animations: "disabled",
        });
        await command(page, "dispatchCommand", {
          op: "dispatch",
          taskId: `t-readonly-resume-${theme}-${width}`,
          title: "只读期间来的工作",
          groupId,
          memberId: shotMember.id,
          memberIds: [shotMember.id],
          text: `u18-write:${join(test.info().outputDir, `readonly-${theme}-${width}.txt`)} 只读截图写文件`,
        });
        await waitForPendingCard(electronApp);
        await page
          .getByRole("button", { name: "允许改文件", exact: true })
          .click();
        const readonlyNotice = page.locator(".dispatch-pause-notice");
        await expect(readonlyNotice).toContainText(/禁止了.*分钟/);
        await expect(readonlyNotice).toContainText("期间来了");
        expect(
          await readonlyNotice.locator(".app-notice-text").innerText(),
        ).toContain("已允许改文件，之前禁止了不到 1 分钟");
        expect(
          await readonlyNotice.locator(".app-notice-text").innerText(),
        ).toContain("期间来了 1 件事");
        await page.screenshot({
          path: join(
            readonlyShotDir,
            shotFileName("禁止改文件恢复提示", theme, width),
          ),
          animations: "disabled",
        });
        await readonlyNotice.locator("summary").click();
        await expectPanelAboveStatusbar(page, readonlyNotice);
        await page.screenshot({
          path: join(
            readonlyShotDir,
            shotFileName("禁止改文件恢复提示展开", theme, width),
          ),
          animations: "disabled",
        });
        await readonlyNotice.getByRole("button", { name: "关上" }).click();
      } finally {
        await electronApp.close();
      }
    }
  }
  expect(pauseTextByTheme["dark"]).toBe(pauseTextByTheme["light"]);
});
