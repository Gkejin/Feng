// 覆盖：plugins/dispatch plugins/health apps/ui/src/components/status apps/ui/src/components/settings
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import {
  launchApp,
  prepareShot,
  setWindowWidth,
  shotFileName,
  THEMES,
  SHOT_WIDTHS,
} from "./helpers/appWindow";

type TestWindow = Window & {
  fengApp: Window["fengApp"] & {
    acpCommand(payload: {
      op: string;
      payload?: Record<string, unknown>;
    }): Promise<unknown>;
  };
};

const CONNECTED = '.statusbar[data-connection="已连接"]';
const SAMPLE = JSON.stringify({
  说明: "S34 测试配置",
  派活名额: {
    成员: [
      { 名称: "风", 上限: 2, 锁前缀: "派命令行子代理-风-" },
      { 名称: "Marvis", 上限: 2, 锁前缀: "pai-marvis-" },
    ],
  },
});

const S34C_SAMPLE = JSON.stringify({
  说明: "S34c 并发测试配置",
  派活名额: {
    成员: [
      { 名称: "风", 上限: 4, 锁前缀: "派命令行子代理-风-" },
      { 名称: "Marvis", 上限: 2, 锁前缀: "pai-marvis-" },
    ],
  },
});

function healthReport(missing: readonly string[] = []) {
  const members = ["Claude Code", "Codex", "Antigravity", "风", "Marvis"];
  const ids = ["claude", "codex", "antigravity", "feng", "marvis"];
  return {
    checkedAt: Date.now(),
    rows: members.map((label, index) => {
      const installed = missing.includes(label) ? "有问题" : "正常";
      return {
        id: ids[index],
        label,
        status: installed,
        line: label + "：" + (installed === "正常" ? "正常" : "有问题"),
        fix:
          installed === "正常" ? null : "按这个成员的官方安装说明装好后重开风",
        checks: [
          {
            name: "installed",
            status: installed,
            detail: installed === "正常" ? "已找到" : "没找到",
            fix: installed === "正常" ? null : "按官方安装说明安装",
            executablePath: null,
            version: null,
          },
          {
            name: "login",
            status: "正常",
            detail: "已登录",
            fix: null,
            executablePath: null,
            version: null,
          },
        ],
      };
    }),
  };
}

function candidateHealthReport() {
  const report = healthReport();
  const checked = {
    status: "正常",
    line: "",
    fix: null,
    checks: [
      {
        name: "installed",
        status: "正常",
        detail: "已找到",
        fix: null,
        executablePath: null,
        version: null,
      },
      {
        name: "login",
        status: "正常",
        detail: "已登录",
        fix: null,
        executablePath: null,
        version: null,
      },
    ],
  };
  report.rows.push({ id: "fake-member", label: "假成员", ...checked });
  report.rows.push({ id: "haiku", label: "小海", ...checked });
  return report;
}

async function injectReport(
  app: Awaited<ReturnType<typeof launchApp>>["electronApp"],
  report: unknown,
): Promise<void> {
  await app.evaluate((_electron, value) => {
    const debug = globalThis as typeof globalThis & {
      __fengAppDebug?: { setHealthReport?: (value: unknown) => void };
    };
    if (debug.__fengAppDebug?.setHealthReport === undefined) {
      throw new Error("主进程体检探针不可用");
    }
    debug.__fengAppDebug.setHealthReport(value);
  }, report);
}

async function startupHealthDone(
  app: Awaited<ReturnType<typeof launchApp>>["electronApp"],
): Promise<void> {
  await expect
    .poll(
      async () =>
        app.evaluate(() => {
          const debug = globalThis as typeof globalThis & {
            __fengAppDebug?: {
              healthCheckCount?: number;
              getHealthReport?: () => unknown;
            };
          };
          return {
            count: debug.__fengAppDebug?.healthCheckCount ?? 0,
            landed:
              (debug.__fengAppDebug?.getHealthReport?.() ?? null) !== null,
          };
        }),
      // 等真结果落地：落地前摆的报告会被晚到的真结果盖掉
      { timeout: 60_000 },
    )
    .toMatchObject({ count: 1, landed: true });
}

async function injectNullHealth(
  app: Awaited<ReturnType<typeof launchApp>>["electronApp"],
): Promise<void> {
  await app.evaluate(() => {
    const debug = globalThis as typeof globalThis & {
      __fengAppDebug?: { setHealthReport?: (value: unknown) => void };
    };
    debug.__fengAppDebug?.setHealthReport?.(null);
  });
}

async function openSettings(page: Page): Promise<void> {
  await expect(page.locator(CONNECTED)).toBeVisible();
  await page.keyboard.press("Control+Comma");
  await expect(page.getByRole("dialog", { name: "设置" })).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() => document.querySelectorAll("[data-member]").length),
    )
    .toBeGreaterThan(0);
  // 云端没装 Claude Code 时这一行只显示安装入口，没有在岗开关；等注入假体检后再核开关。
  await expect(page.locator('[data-member="claude"]')).toBeVisible();
}

async function injectHealth(
  app: Awaited<ReturnType<typeof launchApp>>["electronApp"],
  missing: readonly string[] = [],
): Promise<void> {
  await app.evaluate((_electron, report) => {
    const debug = globalThis as typeof globalThis & {
      __fengAppDebug?: { setHealthReport?: (value: unknown) => void };
    };
    if (debug.__fengAppDebug?.setHealthReport === undefined) {
      throw new Error("主进程体检探针不可用");
    }
    debug.__fengAppDebug.setHealthReport(report);
  }, healthReport(missing));
}

async function shot(
  app: Awaited<ReturnType<typeof launchApp>>["electronApp"],
  page: Page,
  theme: "light" | "dark",
  width: number,
  state: string,
): Promise<void> {
  await setWindowWidth(app, width);
  await prepareShot({ electronApp: app, page, theme, width });
  await page.locator(".settings-page").evaluate((node) => {
    node.scrollTop = 0;
  });
  await page.locator('[data-group="成员"]').scrollIntoViewIfNeeded();
  await page.locator(".settings-page").evaluate((node) => {
    node.scrollTop = 0;
  });
  await expect(page.locator('[data-group="成员"]')).toBeInViewport();
  await page.locator('[data-group="成员"]').screenshot({
    path: test
      .info()
      .outputPath(shotFileName("成员注册表-" + state, theme, width)),
  });
}

/** 成员注册表对外截图：整页视口 + 避开吸顶头，1024 与 1280 才是真两种宽度。 */
async function shotSettingsPage(
  app: Awaited<ReturnType<typeof launchApp>>["electronApp"],
  page: Page,
  theme: "light" | "dark",
  width: number,
  state: string,
): Promise<void> {
  await setWindowWidth(app, width);
  await prepareShot({ electronApp: app, page, theme, width });
  // 视口高度放到 920，让两层成员和末行「加一个帮手」都在一张图里。
  await page.setViewportSize({ width, height: 920 });
  await page.evaluate(() => document.fonts.ready);
  await page.locator(".settings-page").evaluate((node) => {
    const scroller = node;
    const group = scroller.querySelector('[data-group="成员"]');
    const sticky = scroller.querySelector(".settings-sticky");
    if (group === null || sticky === null) return;
    const stickyHeight = sticky.getBoundingClientRect().height;
    scroller.scrollTop =
      group.getBoundingClientRect().top + scroller.scrollTop - stickyHeight - 8;
  });
  await expect(
    page.locator('[data-group="成员"] > .settings-group-title'),
  ).toBeVisible();
  await expect(
    page.locator('[data-tier="主力层"] > .settings-member-tier-title'),
  ).toBeVisible();
  await expect(
    page.locator('[data-tier="辅助蜂群"] > .settings-member-tier-title'),
  ).toBeVisible();
  await expect(
    page.locator('[data-member="claude"] .settings-member-head'),
  ).toBeVisible();
  await expect(
    page.locator(
      '[data-tier="辅助蜂群"] .settings-member-list > .settings-member-add',
    ),
  ).toBeVisible();
  await page.locator(".settings-page").screenshot({
    path: test
      .info()
      .outputPath(shotFileName("成员注册表-" + state, theme, width)),
  });
}

test("S34：两层顺序固定，在岗开关重启保持，没装成员不可用", async () => {
  test.setTimeout(180_000);
  const root = mkdtempSync(join(tmpdir(), "s34-registry-"));
  const file = join(root, "派活配置.json");
  writeFileSync(file, SAMPLE, "utf8");
  let app: Awaited<ReturnType<typeof launchApp>>["electronApp"] | undefined;
  try {
    const launched = await launchApp({
      env: { FENG_DISPATCH_CONFIG: file },
    });
    app = launched.electronApp;
    const { page } = launched;
    await startupHealthDone(app);
    await openSettings(page);
    await injectHealth(app);
    expect(
      await page
        .locator('[data-tier="主力层"] [data-member]')
        .evaluateAll((nodes) =>
          nodes.map((node) => node.getAttribute("data-member")),
        ),
    ).toEqual(["claude", "codex", "antigravity"]);
    expect(
      await page
        .locator('[data-tier="辅助蜂群"] [data-member]')
        .evaluateAll((nodes) =>
          nodes.map((node) => node.getAttribute("data-member")),
        ),
    ).toEqual(["feng", "marvis"]);
    await expect(page.locator('[data-group="成员"]')).not.toContainText(
      "Haiku",
    );
    // 主助手默认是风的管家，标在风身上；职责按新分工写。
    await expect(
      page.locator('[data-member="feng"] .settings-member-name'),
    ).toContainText("管家 · 主助手");
    await expect(
      page.locator('[data-member="claude"] .settings-member-role'),
    ).toHaveCount(0);
    await expect(page.locator('[data-member="codex"]')).toContainText(
      "擅长查安全问题、审代码、写后台程序",
    );
    await expect(page.locator('[data-member="feng"]')).toContainText(
      "帮忙查资料",
    );

    const accessibility = await page.evaluate(() => {
      const switches = [...document.querySelectorAll('[role="switch"]')];
      const buttons = [
        ...document.querySelectorAll(".settings-member-block button"),
      ];
      const tier = document.querySelector(".settings-member-tier-title");
      const style = tier === null ? null : getComputedStyle(tier);
      return {
        unnamedSwitches: switches.filter((node) => {
          const labelledBy = node.getAttribute("aria-labelledby");
          const labelText = (
            node.getAttribute("aria-label") ??
            node.textContent ??
            ""
          ).trim();
          const referencedText =
            labelledBy === null
              ? ""
              : (document.getElementById(labelledBy)?.textContent ?? "").trim();
          return labelText === "" && referencedText === "";
        }).length,
        unnamedButtons: buttons.filter((node) => {
          const labelledBy = node.getAttribute("aria-labelledby");
          const describedBy = node.getAttribute("aria-describedby");
          const text = (
            node.getAttribute("aria-label") ??
            node.textContent ??
            ""
          ).trim();
          const references = [labelledBy, describedBy]
            .filter((id): id is string => id !== null)
            .map((id) =>
              (document.getElementById(id)?.textContent ?? "").trim(),
            )
            .join(" ");
          return text === "" && references === "";
        }).length,
        positiveTabIndexes: document.querySelectorAll(
          '[tabindex]:not([tabindex="0"]):not([tabindex="-1"])',
        ).length,
        letterSpacing: style?.letterSpacing ?? "",
        fontWeight: style?.fontWeight ?? "",
      };
    });
    expect(accessibility.unnamedSwitches).toBe(0);
    expect(accessibility.unnamedButtons).toBe(0);
    expect(accessibility.positiveTabIndexes).toBe(0);
    expect(accessibility.letterSpacing).not.toBe("");
    expect(accessibility.fontWeight).toBe("600");

    await expect
      .poll(async () => page.evaluate(() => window.fengApp.getDispatchConfig()))
      .toMatchObject({ health: expect.anything() });
    await expect(
      page.locator('[data-member="claude"] .settings-member-description'),
    ).toContainText("现在能干活");
    await expect(page.locator('[data-group="成员"]')).toContainText("体检于");
    await expect(page.locator('[data-member="feng"]')).toContainText(
      "正在干 0 件",
    );
    await expect(
      page.getByRole("button", { name: "+ 加一个帮手" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "+ 加一个帮手" }).click();
    await expect(
      page.getByRole("dialog", { name: "选一个成员加进帮手" }),
    ).toContainText("暂时没有装好、还没加进帮手的成员");
    await page.getByRole("button", { name: "+ 加一个帮手" }).click();

    const codex = page.getByRole("switch", { name: "Codex在岗" });
    await page
      .evaluate(() => window.fengApp.getDispatchConfig())
      .then((view) => view);
    await codex.click();
    await expect(page.locator('[data-member="codex"]')).not.toContainText(
      "这次改动没存上",
    );
    await expect
      .poll(() => {
        const saved = JSON.parse(readFileSync(file, "utf8")) as {
          ["成员注册表"]: { ["在岗"]: Record<string, boolean> };
        };
        return saved["成员注册表"]["在岗"]["codex"];
      })
      .toBe(false);
    await expect(codex).toHaveAttribute("aria-checked", "false");

    await app.close();
    app = undefined;
    const restarted = await launchApp({
      env: { FENG_DISPATCH_CONFIG: file },
    });
    app = restarted.electronApp;
    // 重启后真体检会再跑一遍，这台电脑没装 Codex 就没有开关：等它落地再摆回同一份报告
    await startupHealthDone(app);
    await injectHealth(app);
    await openSettings(restarted.page);
    await expect(
      restarted.page.getByRole("switch", { name: "Codex在岗" }),
    ).toHaveAttribute("aria-checked", "false");

    // Antigravity 接进来以后和别的主力一样：装了就写能干活
    await expect(
      restarted.page.locator('[data-member="antigravity"]'),
    ).toContainText("现在能干活");
    // 没装的成员不放在岗开关，说明写没装，「看怎么装」给装法
    await injectHealth(app, ["Codex"]);
    await expect(
      restarted.page.getByRole("switch", { name: "Codex在岗" }),
    ).toHaveCount(0);
    await expect(restarted.page.locator('[data-member="codex"]')).toContainText(
      "这台电脑上还没装 Codex 命令行（codex），装完就能一起干活",
    );
    await restarted.page
      .locator('[data-member="codex"]')
      .getByRole("button", { name: "看怎么装" })
      .click();
    await expect(restarted.page.locator('[data-member="codex"]')).toContainText(
      "按这个成员的官方安装说明装好后重开风",
    );
  } finally {
    if (app) await app.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("S34：写失败时开关回到原值并就地显示原因", async () => {
  const root = mkdtempSync(join(tmpdir(), "s34-write-failure-"));
  const file = join(root, "派活配置.json");
  writeFileSync(file, SAMPLE, "utf8");
  let app: Awaited<ReturnType<typeof launchApp>>["electronApp"] | undefined;
  try {
    const launched = await launchApp({ env: { FENG_DISPATCH_CONFIG: file } });
    app = launched.electronApp;
    const { page } = launched;
    await startupHealthDone(app);
    await openSettings(page);
    await injectHealth(app);
    await expect(
      page.locator('[data-member="claude"] .settings-member-description'),
    ).toContainText("现在能干活");
    rmSync(file);
    const codex = page.getByRole("switch", { name: "Codex在岗" });
    await codex.click();
    await expect(codex).toHaveAttribute("aria-checked", "true");
    await expect(page.locator('[data-member="codex"]')).toContainText(
      "这次改动没存上",
    );
    await expect(page.locator('[data-member="codex"]')).not.toContainText(
      "没能读到成员设置",
    );
    await expect(page.locator('[data-member="claude"]')).toBeVisible();
    await expect(
      page.locator('[data-member="claude"] .settings-member-description'),
    ).not.toContainText("正在查能不能干活");
  } finally {
    if (app) await app.close();
    rmSync(root, { recursive: true, force: true });
  }
});

async function startRunningSession(page: Page, id: string): Promise<void> {
  await page.evaluate(async (sessionId) => {
    await (window as unknown as TestWindow).fengApp.acpCommand({
      op: "start",
      payload: { memberId: "feng", sessionId },
    });
  }, id);
}

async function runningSessionsOf(
  app: Awaited<ReturnType<typeof launchApp>>["electronApp"],
): Promise<
  readonly { sessionId: string; memberId: string; status?: string }[]
> {
  return app.evaluate(() => {
    const debug = globalThis as typeof globalThis & {
      __fengAppDebug?: {
        dispatchStates?: readonly {
          runningSessions?: readonly {
            sessionId: string;
            memberId: string;
            status?: string;
          }[];
        }[];
      };
    };
    return debug.__fengAppDebug?.dispatchStates?.at(-1)?.runningSessions ?? [];
  });
}

test("S34c：在跑数、上限改小超出提示与在跑对话保持", async () => {
  test.setTimeout(180_000);
  const root = mkdtempSync(join(tmpdir(), "s34c-concurrency-"));
  const file = join(root, "派活配置.json");
  writeFileSync(file, S34C_SAMPLE, "utf8");
  let app: Awaited<ReturnType<typeof launchApp>>["electronApp"] | undefined;
  try {
    const launched = await launchApp({
      env: { FENG_DISPATCH_CONFIG: file },
    });
    app = launched.electronApp;
    const { page } = launched;
    await startupHealthDone(app);
    await openSettings(page);
    await injectHealth(app);

    for (const id of ["s34c-1", "s34c-2", "s34c-3"])
      await startRunningSession(page, id);
    const feng = page.locator('.settings-member-block[data-member="feng"]');
    await expect(feng).toContainText("正在干 3 件");
    await expect(feng).not.toContainText("超过新上限");

    const limit = page.locator("#dispatch-limit-feng");
    await limit.fill("2");
    await limit.blur();
    await expect
      .poll(() => {
        const saved = JSON.parse(readFileSync(file, "utf8")) as {
          ["派活名额"]: { ["成员"]: { ["名称"]: string; ["上限"]: number }[] };
        };
        return saved["派活名额"]["成员"][0]?.["上限"];
      })
      .toBe(2);
    await expect(feng).toContainText("正在处理 3 件事");
    await expect(feng).toContainText(
      "正在处理 3 件事，超过新设定的 2 件；手头做完后不再新接",
    );

    const running = await runningSessionsOf(app);
    const fengSessions = running.filter(
      (session) => session.memberId === "feng" && session.status !== "closed",
    );
    expect(fengSessions.map((session) => session.sessionId)).toEqual([
      "s34c-1",
      "s34c-2",
      "s34c-3",
    ]);
  } finally {
    if (app) await app.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("S34c 截图：并发正常、上限改小超出，浅深两色与两种宽度", async () => {
  test.setTimeout(180_000);
  const root = mkdtempSync(join(tmpdir(), "s34c-shots-"));
  const file = join(root, "派活配置.json");
  writeFileSync(file, S34C_SAMPLE, "utf8");
  let app: Awaited<ReturnType<typeof launchApp>>["electronApp"] | undefined;
  try {
    const launched = await launchApp({
      env: { FENG_DISPATCH_CONFIG: file },
    });
    app = launched.electronApp;
    const { page } = launched;
    await startupHealthDone(app);
    await openSettings(page);
    await injectHealth(app);

    await startRunningSession(page, "s34c-shot-1");
    await expect(
      page.locator('.settings-member-block[data-member="feng"]'),
    ).toContainText("正在干 1 件");
    for (const theme of THEMES) {
      for (const width of SHOT_WIDTHS) {
        await shot(launched.electronApp, page, theme, width, "并发正常");
      }
    }

    await startRunningSession(page, "s34c-shot-2");
    await startRunningSession(page, "s34c-shot-3");
    await expect(
      page.locator('.settings-member-block[data-member="feng"]'),
    ).toContainText("正在干 3 件");
    const limit = page.locator("#dispatch-limit-feng");
    await limit.fill("2");
    await limit.blur();
    await expect(
      page.locator('.settings-member-block[data-member="feng"]'),
    ).toContainText("正在处理 3 件事，超过新设定的 2 件；手头做完后不再新接");
    for (const theme of THEMES) {
      for (const width of SHOT_WIDTHS) {
        await shot(launched.electronApp, page, theme, width, "上限改小超出");
      }
    }
  } finally {
    if (app) await app.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("S34 截图：正常、体检还没出结果、有成员没装，浅深两色与两种宽度", async () => {
  test.setTimeout(180_000);
  const root = mkdtempSync(join(tmpdir(), "s34-shots-"));
  const file = join(root, "派活配置.json");
  writeFileSync(file, SAMPLE, "utf8");
  let app: Awaited<ReturnType<typeof launchApp>>["electronApp"] | undefined;
  try {
    const launched = await launchApp({
      env: { FENG_DISPATCH_CONFIG: file },
    });
    app = launched.electronApp;
    const { page } = launched;
    await startupHealthDone(app);
    await openSettings(page);
    await injectNullHealth(app);
    await expect(
      page.locator('[data-member="claude"] .settings-member-description'),
    ).toContainText("正在查能不能干活");
    await expect(
      page.getByRole("switch", { name: "Claude Code在岗" }),
    ).toBeVisible();
    for (const theme of THEMES) {
      for (const width of SHOT_WIDTHS) {
        const overflow = await page.evaluate(
          () =>
            document.documentElement.scrollWidth <=
            document.documentElement.clientWidth,
        );
        expect(overflow, theme + " " + width + " 宽不该横向溢出").toBe(true);
        await shotSettingsPage(
          launched.electronApp,
          page,
          theme,
          width,
          "体检还没出结果",
        );
      }
    }

    await injectHealth(app);
    await expect(
      page.locator('[data-member="claude"] .settings-member-description'),
    ).toContainText("现在能干活");
    const restLine = await page
      .locator('[data-member="feng"] .settings-dispatch-rest-row')
      .evaluate((node) => {
        const label = node.querySelector(".settings-field-label");
        const desc = node.querySelector(".settings-field-description");
        if (label === null || desc === null) return null;
        return Math.abs(
          label.getBoundingClientRect().top - desc.getBoundingClientRect().top,
        );
      });
    expect(restLine, "定时休息说明要和标签同一行").not.toBeNull();
    expect(restLine!).toBeLessThan(4);
    for (const theme of THEMES) {
      for (const width of SHOT_WIDTHS) {
        await shotSettingsPage(
          launched.electronApp,
          page,
          theme,
          width,
          "正常",
        );
      }
    }

    await injectHealth(app, ["Codex"]);
    await expect(page.locator('[data-member="codex"]')).toContainText(
      "这台电脑上还没装 Codex 命令行（codex），装完就能一起干活",
    );
    for (const theme of THEMES) {
      for (const width of SHOT_WIDTHS) {
        await shotSettingsPage(
          launched.electronApp,
          page,
          theme,
          width,
          "有成员没装",
        );
      }
    }
  } finally {
    if (app) await app.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("S34 截图：写入失败，浅深两色与两种宽度", async () => {
  test.setTimeout(180_000);
  const root = mkdtempSync(join(tmpdir(), "s34-write-failure-shots-"));
  const file = join(root, "派活配置.json");
  writeFileSync(file, SAMPLE, "utf8");
  let app: Awaited<ReturnType<typeof launchApp>>["electronApp"] | undefined;
  try {
    const launched = await launchApp({
      env: { FENG_DISPATCH_CONFIG: file },
    });
    app = launched.electronApp;
    const { page } = launched;
    await startupHealthDone(app);
    await openSettings(page);
    await injectHealth(app);
    rmSync(file);
    await page.getByRole("switch", { name: "Codex在岗" }).click();
    await expect(page.locator('[data-member="codex"]')).toContainText(
      "这次改动没存上",
    );
    await expect(page.locator('[data-member="codex"]')).not.toContainText(
      "没能读到成员设置",
    );
    for (const theme of THEMES) {
      for (const width of SHOT_WIDTHS) {
        await shotSettingsPage(
          launched.electronApp,
          page,
          theme,
          width,
          "写入失败",
        );
      }
    }
  } finally {
    if (app) await app.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("S34d：加一个假成员进辅助蜂群，重启后还在且 Haiku 不在候选", async () => {
  test.setTimeout(180_000);
  const root = mkdtempSync(join(tmpdir(), "s34d-add-member-"));
  const file = join(root, "派活配置.json");
  writeFileSync(file, SAMPLE, "utf8");
  let app: Awaited<ReturnType<typeof launchApp>>["electronApp"] | undefined;
  try {
    const launched = await launchApp({
      env: { FENG_DISPATCH_CONFIG: file },
    });
    app = launched.electronApp;
    const { page } = launched;
    await startupHealthDone(app);
    await openSettings(page);
    await injectReport(app, candidateHealthReport());

    await page.getByRole("button", { name: "+ 加一个帮手" }).click();
    const candidates = page.getByRole("dialog", { name: "选一个成员加进帮手" });
    await expect(candidates).toContainText("假成员");
    await expect(candidates).toContainText("现在能干活");
    await expect(candidates).not.toContainText("小海");
    await expect(candidates).not.toContainText("Haiku");
    await candidates.getByRole("button", { name: /假成员/ }).click();

    await expect(page.locator('[data-member="fake-member"]')).toBeVisible();
    await expect(page.locator("#dispatch-limit-fake-member")).toHaveValue("1");
    await page.getByRole("button", { name: "+ 加一个帮手" }).click();
    await expect(
      page.getByRole("dialog", { name: "选一个成员加进帮手" }),
    ).toContainText("暂时没有装好、还没加进帮手的成员");
    await page.getByRole("button", { name: "+ 加一个帮手" }).click();
    await expect
      .poll(() => {
        const saved = JSON.parse(readFileSync(file, "utf8")) as {
          ["派活名额"]: {
            ["成员"]: {
              ["编号"]?: string;
              ["名称"]?: string;
              ["上限"]?: number;
            }[];
          };
        };
        return saved["派活名额"]["成员"].find(
          (member) => member["编号"] === "fake-member",
        );
      })
      .toMatchObject({ 名称: "假成员", 上限: 1 });

    await app.close();
    app = undefined;
    const restarted = await launchApp({
      env: { FENG_DISPATCH_CONFIG: file },
    });
    app = restarted.electronApp;
    await openSettings(restarted.page);
    await expect(
      restarted.page.locator('[data-member="fake-member"]'),
    ).toBeVisible();
    await expect(
      restarted.page.locator("#dispatch-limit-fake-member"),
    ).toHaveValue("1");
  } finally {
    if (app) await app.close();
    rmSync(root, { recursive: true, force: true });
  }
});

async function shotPopover(
  app: Awaited<ReturnType<typeof launchApp>>["electronApp"],
  page: Page,
  theme: "light" | "dark",
  width: number,
): Promise<void> {
  await setWindowWidth(app, width);
  await prepareShot({ electronApp: app, page, theme, width });
  await page.locator(".settings-member-add").scrollIntoViewIfNeeded();
  await expect(
    page.getByRole("dialog", { name: "选一个成员加进帮手" }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth <=
        document.documentElement.clientWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: test
      .info()
      .outputPath(shotFileName("加一个执行成员浮层打开", theme, width)),
  });
}

test("S34d 截图：浮层打开，浅深两色与两种宽度", async () => {
  test.setTimeout(180_000);
  const root = mkdtempSync(join(tmpdir(), "s34d-shots-"));
  const file = join(root, "派活配置.json");
  writeFileSync(file, SAMPLE, "utf8");
  let app: Awaited<ReturnType<typeof launchApp>>["electronApp"] | undefined;
  try {
    const launched = await launchApp({
      env: { FENG_DISPATCH_CONFIG: file },
    });
    app = launched.electronApp;
    const { page } = launched;
    await startupHealthDone(app);
    await openSettings(page);
    await injectReport(app, candidateHealthReport());
    await page.getByRole("button", { name: "+ 加一个帮手" }).click();
    const candidates = page.getByRole("dialog", { name: "选一个成员加进帮手" });
    await expect(candidates).toContainText("假成员");
    await expect(candidates).not.toContainText("小海");
    for (const theme of THEMES) {
      for (const width of SHOT_WIDTHS) {
        await shotPopover(launched.electronApp, page, theme, width);
      }
    }
  } finally {
    if (app) await app.close();
    rmSync(root, { recursive: true, force: true });
  }
});

function removeLink(page: Page, id: string) {
  return page.locator('[data-member="' + id + '"] .settings-member-remove');
}

async function showRemoveLink(page: Page, id: string): Promise<void> {
  await page
    .locator('[data-member="' + id + '"] .settings-member-head')
    .hover();
  await expect(removeLink(page, id)).toHaveCSS("opacity", "1");
}

test("S34e：没有在跑的直接移出，撤销恢复原配置", async () => {
  test.setTimeout(180_000);
  const root = mkdtempSync(join(tmpdir(), "s34e-remove-"));
  const file = join(root, "派活配置.json");
  writeFileSync(file, SAMPLE, "utf8");
  let app: Awaited<ReturnType<typeof launchApp>>["electronApp"] | undefined;
  try {
    const launched = await launchApp({ env: { FENG_DISPATCH_CONFIG: file } });
    app = launched.electronApp;
    const { page } = launched;
    await startupHealthDone(app);
    await openSettings(page);

    await expect(page.locator('[data-member="feng"]')).toContainText(
      "正在干 0 件",
    );
    await showRemoveLink(page, "feng");
    await removeLink(page, "feng").click();
    await expect(page.locator('[data-member="feng"]')).toHaveCount(0);
    const notice = page
      .getByRole("status")
      .filter({ hasText: "已把风移出帮手" });
    await expect(notice).toBeVisible();
    const removed = (
      JSON.parse(readFileSync(file, "utf8")) as {
        ["成员注册表"]: { ["移出辅助蜂群"]: readonly string[] };
      }
    )["成员注册表"]["移出辅助蜂群"];
    expect(removed).toContain("feng");

    await notice.getByRole("button", { name: "撤销" }).click();
    await expect(page.locator('[data-member="feng"]')).toBeVisible();
    await expect(page.locator("#dispatch-limit-feng")).toHaveValue("2");
    const restored = (
      JSON.parse(readFileSync(file, "utf8")) as {
        ["成员注册表"]: { ["移出辅助蜂群"]: readonly string[] };
      }
    )["成员注册表"]["移出辅助蜂群"];
    expect(restored).not.toContain("feng");
  } finally {
    if (app) await app.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("S34e：有在跑的先确认，选先不移什么都不动", async () => {
  test.setTimeout(180_000);
  const root = mkdtempSync(join(tmpdir(), "s34e-confirm-"));
  const file = join(root, "派活配置.json");
  writeFileSync(file, SAMPLE, "utf8");
  let app: Awaited<ReturnType<typeof launchApp>>["electronApp"] | undefined;
  try {
    const launched = await launchApp({ env: { FENG_DISPATCH_CONFIG: file } });
    app = launched.electronApp;
    const { page } = launched;
    await startupHealthDone(app);
    await startRunningSession(page, "s34e-running");
    await openSettings(page);
    await expect(
      page.locator('.settings-member-block[data-member="feng"]'),
    ).toContainText("正在干 1 件");

    await showRemoveLink(page, "feng");
    await removeLink(page, "feng").click();
    const confirm = page.locator(".settings-member-remove-confirm");
    await expect(confirm).toContainText(
      "会先停下风在跑的 1 个对话，记录都留着",
    );
    await expect(
      confirm.getByRole("button", { name: "停下并移出" }),
    ).toBeVisible();
    const cancel = confirm.getByRole("button", { name: "先不移" });
    await expect(cancel).toBeFocused();
    await cancel.click();

    await expect(confirm).toHaveCount(0);
    await expect(
      page.locator('.settings-member-block[data-member="feng"]'),
    ).toBeVisible();
    await expect(
      page.locator('.settings-member-block[data-member="feng"]'),
    ).toContainText("正在干 1 件");
    const untouched = (
      JSON.parse(readFileSync(file, "utf8")) as {
        ["成员注册表"]?: { ["移出辅助蜂群"]?: readonly string[] };
      }
    )["成员注册表"]?.["移出辅助蜂群"];
    expect(untouched).toBeUndefined();
    const running = await runningSessionsOf(app);
    expect(
      running.some((session) => session.sessionId === "s34e-running"),
    ).toBe(true);
  } finally {
    if (app) await app.close();
    rmSync(root, { recursive: true, force: true });
  }
});

async function shotRemove(
  app: Awaited<ReturnType<typeof launchApp>>["electronApp"],
  page: Page,
  theme: "light" | "dark",
  width: number,
  state: string,
  prepared = false,
): Promise<void> {
  if (!prepared) {
    await setWindowWidth(app, width);
    await prepareShot({ electronApp: app, page, theme, width });
    await page.locator('[data-group="成员"]').scrollIntoViewIfNeeded();
  }
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth <=
        document.documentElement.clientWidth,
    ),
  ).toBe(true);
  await page.locator('[data-group="成员"]').screenshot({
    path: test
      .info()
      .outputPath(shotFileName("移出辅助蜂群-" + state, theme, width)),
  });
}

test("S34e 截图：悬停出链接、就地确认，浅深两色与两种宽度", async () => {
  test.setTimeout(180_000);
  const root = mkdtempSync(join(tmpdir(), "s34e-shots-"));
  const file = join(root, "派活配置.json");
  writeFileSync(file, SAMPLE, "utf8");
  let app: Awaited<ReturnType<typeof launchApp>>["electronApp"] | undefined;
  try {
    const launched = await launchApp({ env: { FENG_DISPATCH_CONFIG: file } });
    app = launched.electronApp;
    const { page } = launched;
    await startupHealthDone(app);
    await startRunningSession(page, "s34e-shot");
    await openSettings(page);
    await expect(
      page.locator('.settings-member-block[data-member="feng"]'),
    ).toContainText("正在干 1 件");

    for (const theme of THEMES) {
      for (const width of SHOT_WIDTHS) {
        await setWindowWidth(app, width);
        await prepareShot({ electronApp: app, page, theme, width });
        await page.locator('[data-group="成员"]').scrollIntoViewIfNeeded();
        await showRemoveLink(page, "feng");
        await shotRemove(app, page, theme, width, "悬停出链接", true);
      }
    }

    await showRemoveLink(page, "feng");
    await removeLink(page, "feng").click();
    await expect(page.locator(".settings-member-remove-confirm")).toBeVisible();
    for (const theme of THEMES) {
      for (const width of SHOT_WIDTHS) {
        await setWindowWidth(app, width);
        await prepareShot({ electronApp: app, page, theme, width });
        await page.locator('[data-group="成员"]').scrollIntoViewIfNeeded();
        await expect(
          page.locator(".settings-member-remove-confirm"),
        ).toBeVisible();
        await shotRemove(app, page, theme, width, "就地确认");
      }
    }
  } finally {
    if (app) await app.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("S34f：并发上限 2 时第三个被挡，去改上限落到那一项", async () => {
  test.setTimeout(180_000);
  const root = mkdtempSync(join(tmpdir(), "s34f-limit-"));
  const file = join(root, "派活配置.json");
  writeFileSync(file, SAMPLE, "utf8");
  let app: Awaited<ReturnType<typeof launchApp>>["electronApp"] | undefined;
  try {
    const launched = await launchApp({ env: { FENG_DISPATCH_CONFIG: file } });
    app = launched.electronApp;
    const { page } = launched;
    await startupHealthDone(app);
    await page.evaluate(async () => {
      await window.fengApp.groupsCommand({
        op: "createGroup",
        id: "g-s34f",
        name: "上限提示群",
        members: [{ id: "feng", label: "风" }],
      });
      // 当前群已经是自动建的「主对话」，新建的群要切过去才看得到。
      await window.fengApp.groupsCommand({
        op: "switchGroup",
        groupId: "g-s34f",
      });
      await window.fengApp.groupsCommand({
        op: "createSession",
        id: "s-s34f",
        groupId: "g-s34f",
        appTitle: "上限提示对话",
      });
    });
    await expect(
      page.getByRole("heading", { name: "上限提示群" }),
    ).toBeVisible();
    await expect
      .poll(async () =>
        launched.electronApp.evaluate(() => {
          const debug = globalThis as typeof globalThis & {
            __fengAppDebug?: { dispatchStates?: readonly unknown[] };
          };
          return debug.__fengAppDebug?.dispatchStates?.length ?? 0;
        }),
      )
      .toBeGreaterThan(0);
    for (const id of ["s34f-1", "s34f-2"]) await startRunningSession(page, id);
    await expect
      .poll(
        async () =>
          (await runningSessionsOf(launched.electronApp)).filter(
            (session) => session.memberId === "feng",
          ).length,
      )
      .toBe(2);

    const dispatchResult = await page.evaluate(async () => {
      try {
        await window.fengApp.dispatchCommand({
          op: "dispatch",
          taskId: "s34f-third",
          sessionId: "s-s34f",
          memberId: "feng",
          title: "第三个对话",
          text: "这是第三个对话，应当被并发上限挡下。",
          groupId: "g-s34f",
        });
        return "ok";
      } catch (error: unknown) {
        return error instanceof Error ? error.message : String(error);
      }
    });
    expect(dispatchResult).toBe("ok");
    const notice = page
      .locator('.entry-notice[data-kind="concurrency"]')
      .last();
    await expect(notice).toContainText(
      "风已经有 2 个对话在跑，等一个跑完再派，或者调高上限",
    );
    await expect(
      notice.getByRole("button", { name: "去改同时最多干几件" }),
    ).toBeVisible();

    for (const theme of THEMES) {
      for (const width of SHOT_WIDTHS) {
        await setWindowWidth(app, width);
        await prepareShot({ electronApp: app, page, theme, width });
        await page.screenshot({
          path: test
            .info()
            .outputPath(shotFileName("并发上限时间线提示", theme, width)),
        });
      }
    }

    await notice.getByRole("button", { name: "去改同时最多干几件" }).click();
    await expect(page.getByRole("dialog", { name: "设置" })).toBeVisible();
    const limit = page.locator('[data-settings-key="dispatch.feng.limit"]');
    await expect(limit).toBeVisible();
    await expect(limit).toHaveClass(/is-flash/);
    for (const theme of THEMES) {
      for (const width of SHOT_WIDTHS) {
        await setWindowWidth(app, width);
        await prepareShot({ electronApp: app, page, theme, width });
        await page.screenshot({
          path: test
            .info()
            .outputPath(shotFileName("并发上限设置定位", theme, width)),
        });
      }
    }
  } finally {
    if (app) await app.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("S34g：两个应用实例同时启动都能连上基座", async () => {
  test.setTimeout(180_000);
  // 一个起不来时另一个照样关掉：allSettled 等两个都有结果，再逐个关起成功的那个。
  const settled = await Promise.allSettled([launchApp(), launchApp()]);
  const launched = settled.flatMap((item) =>
    item.status === "fulfilled" ? [item.value] : [],
  );
  try {
    for (const item of settled) {
      if (item.status === "rejected") throw item.reason;
    }
    for (const { page } of launched) {
      await expect(
        page.locator('.statusbar[data-connection="已连接"]'),
      ).toBeVisible();
    }
  } finally {
    for (const { electronApp } of launched) {
      await electronApp.close().catch(() => undefined);
    }
  }
});
