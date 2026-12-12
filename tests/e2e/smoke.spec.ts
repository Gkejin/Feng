// 覆盖：全部
import { execFileSync } from "node:child_process";
import { expect, test } from "@playwright/test";
import { launchApp } from "./helpers/appWindow";

test("窗口显示中文占位与连接状态", async () => {
  const { electronApp, page } = await launchApp();
  try {
    await expect(page).toHaveTitle("风");
    await expect(
      page.getByRole("heading", { name: "风", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "主对话", level: 2 }),
    ).toBeVisible();
    await expect(
      page.getByRole("textbox", { name: "消息输入框" }),
    ).toBeVisible();
    await expect(
      page.locator('.statusbar[data-connection="已连接"]'),
    ).toBeVisible();
  } finally {
    await electronApp.close();
  }
});

// 分步写：关窗后那步若再超时，报告里写着卡在哪一步（2026-12-03 有次卡在关窗后 evaluate 上）。
test("关窗后基座仍在托盘运行", async () => {
  test.skip(
    process.env["CI"] === "true",
    "GitHub runner 的会话没有系统托盘，关窗会直接退回无窗口状态",
  );
  const { electronApp, page } = await test.step("起应用", () => launchApp());
  try {
    const before = await test.step("等第一次连上并记下基座 pid", async () => {
      await expect(
        page.locator('.statusbar[data-connection="已连接"]'),
      ).toBeVisible();
      const status = await page.evaluate(() => window.fengApp.getHostStatus());
      expect(status.pid).toBeGreaterThan(0);
      return status;
    });

    await test.step("关窗口", () =>
      electronApp.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0]?.close();
      }));

    await test.step("等窗口不可见", () =>
      expect
        .poll(async () =>
          electronApp.evaluate(
            ({ BrowserWindow }) =>
              BrowserWindow.getAllWindows()[0]?.isVisible() ?? false,
          ),
        )
        .toBe(false));

    await test.step("基座仍在跑", () => {
      // 关窗后 page 的渲染进程已销毁，再在它上面 page.evaluate 会一直挂着（getHostStatus 的
      // invoke 没人回执），所以改用关窗前记下的 pid 在 Node 侧查进程：还活着就说明基座留着。
      const listing = execFileSync(
        "tasklist",
        ["/FI", `PID eq ${before.pid}`, "/NH"],
        {
          encoding: "utf8",
        },
      );
      expect(listing).toContain(String(before.pid));
    });
  } finally {
    await test.step("关应用", () => electronApp.close());
  }
});

// 2026-11-30 全量里这条超时过一次，报告里只有「超时」看不出卡在哪；单跑、并发重跑 18 遍都没复现。
// 分步写：下次再超时，报告里写着卡在哪一步。
test("基座退出后 3 秒内重启并自动重连", async () => {
  const { electronApp, page } = await test.step("起应用", () => launchApp());
  try {
    const before = await test.step("等第一次连上", async () => {
      await expect(
        page.locator('.statusbar[data-connection="已连接"]'),
      ).toBeVisible();
      const status = await page.evaluate(() => window.fengApp.getHostStatus());
      expect(status.pid).toBeGreaterThan(0);
      return status;
    });

    await test.step("结束基座进程，等换上新的", async () => {
      process.kill(before.pid);
      await expect
        .poll(
          async () =>
            (await page.evaluate(() => window.fengApp.getHostStatus())).pid,
          {
            timeout: 3000,
            intervals: [100, 200, 500],
          },
        )
        .not.toBe(before.pid);
    });
    await test.step("等重新连上", async () => {
      await expect(
        page.locator('.statusbar[data-connection="已连接"]'),
      ).toBeVisible();
    });
  } finally {
    await test.step("关应用", () => electronApp.close());
  }
});
