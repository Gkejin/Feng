// 覆盖：apps/知识库
import { expect, test } from "@playwright/test";
import type {
  SettingsRestoreResult,
  SettingsView,
} from "../../packages/contracts/src/index";
import { definitionOf } from "../../packages/contracts/src/settings";
import { launchApp } from "./helpers/appWindow";

interface BackendApi {
  restoreSetting(key: string): Promise<SettingsRestoreResult>;
  restoreSettingsGroup(group: string): Promise<SettingsRestoreResult>;
  restartBase(): Promise<boolean>;
}

interface SettingsWindow extends Window {
  __lastSettings: SettingsView | undefined;
}

test("设置声明、分级恢复与基座重启通路都走后端接口", async () => {
  const { electronApp, page } = await launchApp();
  try {
    await expect(
      page.locator('.statusbar[data-connection="已连接"]'),
    ).toBeVisible();

    const declarations = await page.evaluate(async () => {
      const response = await fetch("/settings/declarations");
      return (await response.json()) as {
        groups: readonly { group: string }[];
        index: readonly { id: string }[];
      };
    });
    // 设置页从上到下的组：加了新组要在这里写上，顺序就是界面上的顺序。
    expect(declarations.groups.map((group) => group.group)).toEqual([
      "成员",
      "记忆",
      "记忆同步",
      "远程同步",
      "技能同步",
      "对话复查",
      "外观",
      "阅读",
      "通知",
      "安全",
      "备份",
      "通用",
      "任务日记",
      "资料库",
    ]);
    expect(declarations.index.map((entry) => entry.id)).toContain(
      "reading.fontSize",
    );

    await page.evaluate(async () => {
      await window.fengApp.patchSettings({
        theme: "dark",
        "reading.fontSize": 150,
        "notify.sound": false,
      });
    });
    const keyRestored = await page.evaluate(async () =>
      (window.fengApp as unknown as BackendApi).restoreSetting("theme"),
    );
    expect(keyRestored.view.values["theme"]).toBe("system");
    expect(keyRestored.view.values["reading.fontSize"]).toBe(150);
    expect(keyRestored.view.values["notify.sound"]).toBe(false);

    // 字号、行距、版心宽度在「阅读」组：按组恢复只动这一组，别组改过的（提示音）照旧。
    const groupRestored = await page.evaluate(async () =>
      (window.fengApp as unknown as BackendApi).restoreSettingsGroup("阅读"),
    );
    // 按设置声明的默认值断言，默认改了这里不用跟着改数
    expect(groupRestored.view.values["reading.maxWidth"]).toBe(
      definitionOf("reading.maxWidth")?.defaultValue,
    );
    expect(definitionOf("reading.maxWidth")?.defaultValue).toEqual(
      expect.any(Number),
    );
    expect(groupRestored.view.values["reading.fontSize"]).toBe(100);
    expect(groupRestored.view.values["notify.sound"]).toBe(false);

    const before = await page.evaluate(() => window.fengApp.getHostStatus());
    await page.evaluate(async () => {
      await (window.fengApp as unknown as BackendApi).restartBase();
    });
    await expect
      .poll(
        async () => {
          const status = await page.evaluate(() =>
            window.fengApp.getHostStatus(),
          );
          return status.connected && status.pid !== before.pid;
        },
        // 实测重启后新基座连上要 4.8~5.1 秒（三次分别 5.047/4.984/5.058），贴着 5 秒会偶发超线，
        // 这里放宽到 15 秒，只影响等待上限，不放宽断言内容。
        { timeout: 15_000 },
      )
      .toBe(true);
    // 新基座刚连上时设置接口可能还没挂好，云端出现一次 fetch failed；按最终值重试，别拿连接状态代替接口可用。
    await expect
      .poll(async () => {
        try {
          return (await page.evaluate(() => window.fengApp.getSettings()))
            .values["theme"];
        } catch {
          return "";
        }
      })
      .toBe("system");
    const after = await page.evaluate(() => window.fengApp.getSettings());
    expect(after.values["theme"]).toBe("system");
    expect(after.values["notify.sound"]).toBe(false);
  } finally {
    await electronApp.close();
  }
});
test("设置读写走窄接口，变更推给界面", async () => {
  const { electronApp, page } = await launchApp();
  try {
    await expect(
      page.locator('.statusbar[data-connection="已连接"]'),
    ).toBeVisible();

    await page.evaluate(() => {
      const target = window as unknown as SettingsWindow;
      target.__lastSettings = undefined;
      window.fengApp.onSettingsChange((view) => {
        target.__lastSettings = view;
      });
    });

    const before = await page.evaluate(() => window.fengApp.getSettings());
    expect(before.values["theme"]).toBe("system");

    const result = await page.evaluate(async () =>
      window.fengApp.patchSettings({ theme: "dark", nope: 1 }),
    );
    expect(result.view.values["theme"]).toBe("dark");
    expect(result.applied).toContain("theme");
    expect(result.rejected).toHaveLength(1);

    const after = await page.evaluate(() => window.fengApp.getSettings());
    expect(after.values["theme"]).toBe("dark");
    await expect
      .poll(async () =>
        page.evaluate(
          () =>
            (window as unknown as SettingsWindow).__lastSettings?.values[
              "theme"
            ],
        ),
      )
      .toBe("dark");
  } finally {
    await electronApp.close();
  }
});
