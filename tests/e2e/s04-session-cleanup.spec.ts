// 覆盖：plugins/session-cleanup
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { launchApp, reviewShots } from "./helpers/appWindow";

const CLEAN_SCRIPT = join(
  process.cwd(),
  "plugins",
  "session-cleanup",
  "scripts",
  "清理辅助蜂群会话.cjs",
);

/** 临时回收站里有没有这一份：按名字开头认。 */
function trashHas(trash: string, name: string): boolean {
  return (
    existsSync(trash) &&
    readdirSync(trash).some((entry) => entry.startsWith(name))
  );
}

interface Fixture {
  readonly root: string;
  readonly fengDir: string;
  readonly home: string;
  readonly trash: string;
  /** 三条风的对话：前两条 8 天前，第三条 5 分钟内（15 分钟规格按规则留下）。 */
  readonly names: readonly string[];
  readonly chatName: string;
  readonly chatFile: string;
  readonly claudeName: string;
  readonly env: Record<string, string>;
}

/**
 * 一份临时的清理现场：三条登记过的风对话、一条没登记的风群聊、一条 Claude 对话、一条 Marvis 对话（假 Marvis 脚本答话）；
 * 回收站换成临时目录（清理脚本认 PAI_CLEAN_TRASH），不往真回收站里塞东西。
 */
function makeFixture(): Fixture {
  const stamp = String(Date.now());
  const root = mkdtempSync(join(tmpdir(), "s04-cleanup-"));
  // 风会话目录：脚本扫这里（PAI_CLEAN_FENG），风成员也删这里（FENG_HOME/sessions），两边对上。
  const fengDir = join(root, "sessions");
  const home = join(root, "home");
  const marvisUser = join(root, "marvis-user");
  const ledger = join(root, "ledger");
  const receipts = join(root, "receipts");
  const temp = join(root, "temp");
  const trash = join(root, "trash");
  for (const dir of [
    fengDir,
    join(home, ".claude"),
    marvisUser,
    ledger,
    receipts,
    temp,
  ]) {
    mkdirSync(dir, { recursive: true });
  }
  const names = [
    "s04-feng-a-" + stamp + ".jsonl",
    "s04-feng-b-" + stamp + ".jsonl",
    "s04-feng-c-" + stamp + ".jsonl",
  ];
  // 群里跟风聊天留下的会话没登记，不进清理集合；也改到 8 天前，验它不会被清掉
  const chatName = "s04-feng-chat-" + stamp + ".jsonl";
  // 现行规格：15 分钟内动过的留着、没有时间证据的留着；前两条改到 8 天前照删，第三条 5 分钟内验「留下」写原因
  for (const [index, name] of names.entries()) {
    const file = join(fengDir, name);
    writeFileSync(file, JSON.stringify({ at: "2026-01-01 00:00" }) + "\n");
    const ageMs = index < 2 ? 8 * 24 * 60 * 60 * 1000 : 5 * 60 * 1000;
    const old = new Date(Date.now() - ageMs);
    utimesSync(file, old, old);
  }
  const chatFile = join(fengDir, chatName);
  writeFileSync(chatFile, JSON.stringify({ at: "2026-01-01 00:00" }) + "\n");
  const chatOld = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
  utimesSync(chatFile, chatOld, chatOld);
  const claudeName = "s04-claude-" + stamp;
  const marvisName = "s04-marvis-" + stamp;
  writeFileSync(join(home, ".claude", claudeName), "{}\n");
  const registry = join(root, "registry.json");
  writeFileSync(
    registry,
    JSON.stringify({
      [names[0]!.replace(".jsonl", "")]: {
        cli: "风",
        cwd: fengDir,
        at: "2026-01-01 00:00",
      },
      [names[1]!.replace(".jsonl", "")]: {
        cli: "风",
        cwd: fengDir,
        at: "2026-01-01 00:00",
      },
      [names[2]!.replace(".jsonl", "")]: {
        cli: "风",
        cwd: fengDir,
        at: "2026-01-01 00:00",
      },
      [claudeName]: {
        cli: "claude",
        cwd: join(home, ".claude"),
        at: "2026-01-01 00:00",
      },
      [marvisName]: { cli: "marvis", cwd: marvisUser, at: "2026-01-01 00:00" },
    }),
  );
  const marvisScript = join(root, "fake-marvis.cjs");
  writeFileSync(
    marvisScript,
    `if (process.argv.includes('--list-convs')) {
  // 带上时间证据（1 小时前），否则按现行规格「拿不到时间的留着」不会被清掉
  process.stdout.write(JSON.stringify({ ok: true, convs: [{ id: '${marvisName}', status: 'completed', time: Date.now() - 60 * 60 * 1000 }] }));
} else if (process.argv.includes('--delete')) {
  process.stdout.write('{}');
}
`,
  );
  writeFileSync(join(root, "queue.json"), "[]");
  return {
    root,
    fengDir,
    home,
    trash,
    names,
    chatName,
    chatFile,
    claudeName,
    env: {
      PAI_CLEAN_HOME: home,
      PAI_CLEAN_FENG: fengDir,
      FENG_HOME: root,
      PAI_CLEAN_REGISTRY: registry,
      PAI_CLEAN_MARVIS: marvisScript,
      PAI_CLEAN_MARVIS_USER: marvisUser,
      PAI_CLEAN_LEDGER_ROOT: ledger,
      PAI_CLEAN_QUEUE: join(root, "queue.json"),
      PAI_CLEAN_RECEIPTS: receipts,
      PAI_CLEAN_TEMP: temp,
      PAI_CLEAN_SCRIPT: CLEAN_SCRIPT,
      PAI_CLEAN_TRASH: trash,
      // 基座和插件宿主送回收站时移进这个测试目录（重名加 .1 .2），不进用户真的回收站。
      FENG_TEST_TRASH_DIR: trash,
    },
  };
}

type Launched = Awaited<ReturnType<typeof launchApp>>;

/** 起应用、给插件指好清理脚本、开设置：停在「清理帮手对话」那一组，汇总里风和 Marvis 各一行。 */
async function openCleanup(fixture: Fixture): Promise<Launched> {
  const launched = await launchApp({ env: fixture.env });
  const page = launched.page;
  const pluginData = join(launched.dataDir ?? fixture.root, "session-cleanup");
  mkdirSync(pluginData, { recursive: true });
  writeFileSync(
    join(pluginData, "设置.json"),
    JSON.stringify({ script: CLEAN_SCRIPT }),
  );
  await page.keyboard.press("Control+Comma");
  await expect(page.getByRole("dialog", { name: "设置" })).toBeVisible();
  await expect(page.getByTestId("s04-session-cleanup")).toBeVisible();
  await expect(page.getByTestId("s04-summary-row")).toHaveCount(2);
  return launched;
}

function summaryRow(page: Page, cli: string) {
  return page.locator(`[data-testid="s04-summary-row"][data-cli="${cli}"]`);
}

test("S04：清理帮手对话按程序汇总，按条挑里单选和批量都进回收站", async () => {
  test.setTimeout(300_000);
  const fixture = makeFixture();
  const { names, fengDir, trash, home, chatFile, chatName, claudeName } =
    fixture;
  let electronApp: Launched["electronApp"] | undefined;
  try {
    const launched = await openCleanup(fixture);
    electronApp = launched.electronApp;
    const page = launched.page;
    const section = page.getByTestId("s04-session-cleanup");

    // 汇总：风三条、Marvis 一条；Claude 的对话和没登记的风群聊根本不进来。
    await expect(summaryRow(page, "风")).toContainText("风");
    await expect(summaryRow(page, "风")).toContainText(/3 条/);
    await expect(summaryRow(page, "marvis")).toContainText(/1 条/);
    await expect(summaryRow(page, "claude")).toHaveCount(0);
    await expect(page.getByTestId("s04-clean-all")).toHaveText(
      /^全部删除（\d+ 条）$/,
    );
    await expect(
      summaryRow(page, "风").getByRole("button", {
        name: "删除风的全部帮手对话",
      }),
    ).toBeEnabled();

    // 按条挑默认收起，点开才是一条一行的表。
    const pick = page.getByTestId("s04-pick");
    await expect(page.getByTestId("s04-session-row").first()).toBeHidden();
    await pick.locator("summary").click();
    await expect(page.getByTestId("s04-session-row")).toHaveCount(4);
    await expect(page.getByTestId("s04-count")).toHaveText("共 4 条");
    await expect(section.getByText(claudeName)).toHaveCount(0);
    await expect(section.getByText(chatName.replace(".jsonl", ""))).toHaveCount(
      0,
    );
    await expect(
      section.getByTestId("s04-session-cli").filter({ hasText: "Marvis" }),
    ).toHaveCount(1);
    // 最后活动时间只写本地时间，不露 ISO 原样。
    const when = page.getByTestId("s04-session-time").first();
    await expect(when).toHaveText(
      /^(今天 \d{2}:\d{2}|\d{2}-\d{2} \d{2}:\d{2})$/,
    );
    await expect(when).not.toContainText("T");
    // 大小只写 KB / MB
    await expect(page.getByTestId("s04-session-size").first()).toHaveText(
      /^(\d+ KB|\d+(\.\d)? MB)$/,
    );

    // 截图开关只认 CAPTURE_UI_SHOTS：平时跑用例不拍；拍的话浅深两色 × 1280、1024 各一张
    const shots = (stage: string): Promise<void> =>
      reviewShots({
        electronApp: electronApp!,
        page,
        screen: "S04",
        subject: "辅助蜂群对话-" + stage,
        arrange: async () => {
          if (!(await pick.evaluate((el) => (el as HTMLDetailsElement).open))) {
            await pick.locator("summary").click();
          }
          await section.evaluate((el) =>
            el.scrollIntoView({ block: "center", inline: "nearest" }),
          );
        },
      });
    await shots("列表");

    // 单选：只勾风的第一条，清掉后原位置没了、回收站里有。
    // 行按最近活动排，云端时间戳可能和本机不同，按成员找第一条，别假定风一定在第一行。
    const first = page
      .getByTestId("s04-session-row")
      .filter({ hasText: "风" })
      .first();
    await expect(first.getByText("风")).toBeVisible();
    await first.locator("input[type=checkbox]").check();
    await expect(page.getByTestId("s04-clean-selected")).toHaveText(
      "清理选中的 1 条",
    );
    await page.getByTestId("s04-clean-selected").click();
    await expect(page.getByTestId("s04-cleaned")).toHaveText(
      "清掉了 1 条：风的进了回收站，能从那里还原",
    );
    await expect.poll(() => existsSync(join(fengDir, names[0]!))).toBe(false);
    await expect.poll(() => trashHas(trash, names[0]!)).toBe(true);
    await expect(page.getByTestId("s04-session-row")).toHaveCount(3);
    await expect(page.getByTestId("s04-count")).toHaveText("共 3 条");
    await expect(section.getByText(claudeName)).toHaveCount(0);

    // 批量：全选剩下三条；8 天前的风对话和 Marvis 对话清掉，5 分钟内那条留着，按原因数条数；Claude 的原文件还在。
    await expect(page.getByTestId("s04-clean-selected")).toHaveText(
      "清理选中的",
    );
    await page.getByTestId("s04-select-all").click();
    await expect(page.getByTestId("s04-clean-selected")).toHaveText(
      "清理选中的 3 条",
    );
    await shots("选中几条");
    await page.getByTestId("s04-clean-selected").click();
    await expect(page.getByTestId("s04-cleaned")).toHaveText(
      "清掉了 2 条：风的进了回收站，能从那里还原；Marvis 的由它自己删，不能还原",
    );
    await expect.poll(() => existsSync(join(fengDir, names[1]!))).toBe(false);
    await expect.poll(() => trashHas(trash, names[1]!)).toBe(true);
    const kept = page.getByTestId("s04-kept");
    await expect(kept).toHaveText(/^留下 1 条：.+ 1 条$/);
    await expect(kept).not.toContainText(names[2]!.replace(".jsonl", ""));
    expect(existsSync(join(fengDir, names[2]!))).toBe(true);
    // 没登记的风群聊会话既没进列表，也没被清理碰到
    expect(existsSync(chatFile)).toBe(true);
    expect(trashHas(trash, chatName)).toBe(false);
    await expect
      .poll(() => existsSync(join(home, ".claude", claudeName)))
      .toBe(true);
    await shots("清理后");
  } finally {
    if (electronApp) await electronApp.close();
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("S04：点「全部删除（N 条）」一次删干净全部成员的，留下的写原因，Claude 的不碰", async () => {
  test.setTimeout(300_000);
  const fixture = makeFixture();
  const { names, fengDir, trash, home, claudeName } = fixture;
  let electronApp: Launched["electronApp"] | undefined;
  try {
    const launched = await openCleanup(fixture);
    electronApp = launched.electronApp;
    const page = launched.page;
    const cleanAll = page.getByTestId("s04-clean-all");
    await expect(cleanAll).toBeEnabled();
    await cleanAll.click();

    // 一次点完：先演示再真删，不弹确认框；风的两条旧对话进回收站，Marvis 那条由它自己删。
    await expect(page.getByTestId("s04-cleaned")).toHaveText(
      "清掉了 3 条：风的进了回收站，能从那里还原；Marvis 的由它自己删，不能还原",
    );
    await expect.poll(() => trashHas(trash, names[0]!)).toBe(true);
    await expect.poll(() => trashHas(trash, names[1]!)).toBe(true);
    expect(existsSync(join(fengDir, names[0]!))).toBe(false);
    expect(existsSync(join(fengDir, names[1]!))).toBe(false);
    // 5 分钟内那条按规则留下，按原因数条数
    await expect(page.getByTestId("s04-kept")).toHaveText(
      /^留下 1 条：.+ 1 条$/,
    );
    expect(existsSync(join(fengDir, names[2]!))).toBe(true);
    // 汇总跟着刷新：Marvis 那行没了，风只剩一条
    await expect(summaryRow(page, "marvis")).toHaveCount(0);
    await expect(summaryRow(page, "风")).toContainText(/1 条/);
    await expect
      .poll(() => existsSync(join(home, ".claude", claudeName)))
      .toBe(true);
  } finally {
    if (electronApp) await electronApp.close();
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("S04：点某一家那行的「全部删除」只删这一家的，别家的还在", async () => {
  test.setTimeout(300_000);
  const fixture = makeFixture();
  const { names, fengDir, trash } = fixture;
  let electronApp: Launched["electronApp"] | undefined;
  try {
    const launched = await openCleanup(fixture);
    electronApp = launched.electronApp;
    const page = launched.page;
    await summaryRow(page, "风")
      .getByRole("button", { name: "删除风的全部帮手对话" })
      .click();

    // 只清到风的：结果行不提 Marvis；Marvis 那行和它的对话照旧在。
    await expect(page.getByTestId("s04-cleaned")).toHaveText(
      "清掉了 2 条：风的进了回收站，能从那里还原",
    );
    await expect.poll(() => trashHas(trash, names[0]!)).toBe(true);
    await expect.poll(() => trashHas(trash, names[1]!)).toBe(true);
    expect(existsSync(join(fengDir, names[0]!))).toBe(false);
    expect(existsSync(join(fengDir, names[1]!))).toBe(false);
    expect(existsSync(join(fengDir, names[2]!))).toBe(true);
    // 按一家删只发这一家「可清理」的那几条（和「清理选中的」一个做法）：5 分钟内那条本来就不在里面，
    // 不出「留下」那行；它照旧列在风那行里。
    await expect(page.getByTestId("s04-kept")).toHaveCount(0);
    await expect(summaryRow(page, "风")).toContainText(/1 条/);
    await expect(summaryRow(page, "marvis")).toContainText(/1 条/);
    await expect(
      summaryRow(page, "marvis").getByRole("button", {
        name: "删除Marvis的全部帮手对话",
      }),
    ).toBeEnabled();
  } finally {
    if (electronApp) await electronApp.close();
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("S04：清理脚本跑不起来时，组底红字写原因，不只是没反应", async () => {
  const root = mkdtempSync(join(tmpdir(), "s04-broken-"));
  const { electronApp, page } = await launchApp({
    env: {
      PAI_CLEAN_SCRIPT: join(root, "没有这个脚本.cjs"),
      PAI_CLEAN_TRASH: join(root, "trash"),
    },
  });
  try {
    await page.keyboard.press("Control+Comma");
    await expect(page.getByRole("dialog", { name: "设置" })).toBeVisible();
    const error = page.getByTestId("s04-error");
    await expect(error).toContainText(
      /^没能读到帮手对话列表：自动清理没能完成（原因：/,
    );
    // 只写一行，不把整段堆栈放到设置页上
    expect((await error.innerText()).includes("\n")).toBe(false);
  } finally {
    await electronApp.close();
    rmSync(root, { recursive: true, force: true });
  }
});
