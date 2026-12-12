// 覆盖：plugins/dispatch apps/ui/src/components/inbox
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  expect,
  test,
  type ElectronApplication,
  type Page,
} from "@playwright/test";
import { launchApp, reviewShots } from "./helpers/appWindow";

type TestWindow = Window & {
  fengApp: Window["fengApp"] & {
    acpCommand(payload: {
      op: string;
      payload?: Record<string, unknown>;
    }): Promise<unknown>;
    approvalCommand(payload: Record<string, unknown>): Promise<unknown>;
    guardCommand(payload: Record<string, unknown>): Promise<unknown>;
    queryAudit(taskId?: string): Promise<readonly Record<string, unknown>[]>;
  };
};

interface ApprovalCardProbe {
  readonly id: string;
  readonly taskId: string;
  readonly approvalId: string;
  readonly category: string;
  readonly status: string;
  readonly command: string;
  readonly paths: readonly string[];
  readonly workCopy: string;
  readonly reversible: boolean;
  readonly why: string;
  readonly ifNot: string;
  readonly alternative: string;
  readonly sessionSkipAvailable: boolean;
  readonly commandHash: string;
  readonly merged?: number;
  readonly mismatch?: { expected: string; actual: string };
  readonly edit?: { readonly option: string };
}

interface ApprovalStateProbe {
  readonly sessionId: string;
  readonly queue: readonly ApprovalCardProbe[];
  readonly plans: readonly {
    readonly id: string;
    readonly taskId: string;
    readonly steps: readonly string[];
    readonly approved: boolean;
    readonly revised?: boolean;
    readonly goal?: string;
    readonly held?: readonly unknown[];
  }[];
  readonly notices: readonly {
    readonly category: string;
    readonly delayed: boolean;
  }[];
  readonly decisions: readonly {
    readonly approvalId: string;
    readonly allowed: boolean;
    readonly reason?: string;
  }[];
  readonly keys: Record<string, readonly string[]>;
}

interface DebugState {
  readonly approvalStates: readonly ApprovalStateProbe[];
  readonly approvalDecisions: readonly {
    readonly approvalId: string;
    readonly allowed: boolean;
  }[];
  readonly approvalNotices: readonly {
    readonly category: string;
    readonly delayed: boolean;
  }[];
  readonly guardHits: readonly {
    readonly id: string;
    readonly category: string;
  }[];
  readonly auditRows: readonly Record<string, unknown>[];
  readonly acpEvents: readonly {
    readonly type: string;
    readonly reason?: string;
    readonly state?: { readonly sessionId?: string };
  }[];
}

function readDebug(
  electronApp: ElectronApplication,
): Promise<DebugState | undefined> {
  return electronApp.evaluate(
    () =>
      (globalThis as typeof globalThis & { __fengAppDebug?: DebugState })
        .__fengAppDebug,
  );
}

async function approval(
  page: Page,
  op: string,
  payload: Record<string, unknown> = {},
) {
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

async function groups(
  page: Page,
  payload: Record<string, unknown>,
): Promise<void> {
  await page.evaluate(async (body) => {
    await (
      window as unknown as TestWindow & {
        fengApp: {
          groupsCommand(body: Record<string, unknown>): Promise<unknown>;
        };
      }
    ).fengApp.groupsCommand(body);
  }, payload);
}

async function say(page: Page, words: string): Promise<void> {
  const composer = page.getByRole("textbox", { name: "消息输入框" });
  await composer.fill(words);
  await composer.press("Enter");
  await expect(composer).toHaveValue("");
}

async function guard(
  page: Page,
  op: string,
  payload: Record<string, unknown> = {},
) {
  await page.evaluate(
    async ({ op: commandOp, payload: commandPayload }) => {
      await (window as unknown as TestWindow).fengApp.guardCommand({
        op: commandOp,
        ...commandPayload,
      });
    },
    { op, payload },
  );
}

async function acp(
  page: Page,
  op: string,
  payload: Record<string, unknown> = {},
) {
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

async function audit(
  page: Page,
  taskId?: string,
): Promise<readonly Record<string, unknown>[]> {
  return page.evaluate(
    async (id) => (window as unknown as TestWindow).fengApp.queryAudit(id),
    taskId,
  );
}

function statesFor(
  debug: DebugState | undefined,
  sessionId: string,
): readonly ApprovalStateProbe[] {
  return (debug?.approvalStates ?? []).filter(
    (state) => state.sessionId === sessionId,
  );
}

function latestState(
  debug: DebugState | undefined,
  sessionId: string,
): ApprovalStateProbe | undefined {
  const states = statesFor(debug, sessionId);
  return states.at(-1);
}

function cardFor(
  state: ApprovalStateProbe | undefined,
  approvalId: string,
): ApprovalCardProbe | undefined {
  return state?.queue.find((card) => card.approvalId === approvalId);
}

const fullCard = {
  memberId: "fake-member",
  category: "delete",
  command: "del C:\\work\\copy\\draft.txt",
  paths: ["C:\\work\\copy\\draft.txt"],
  workCopy: "C:\\work\\copy",
  reversible: false,
  why: "建议的最小改法",
  ifNot: "不改路径可能删错文件",
  alternative: "改成移到副本内回收站",
};

test("M7 审批服务：五样字段、批准拒绝改一步、只读自动放行、计划先行、同类合并与节流", async () => {
  // 这一条连着起应用、连基座、走五轮审批，本机负载高时 60 秒不够（19:48 那轮到 115 秒被杀），
  // 放到 180 秒；判定内容不变。
  test.setTimeout(180_000);
  const { electronApp, page } = await launchApp();
  try {
    await expect(
      page.locator('.statusbar[data-connection="已连接"]'),
    ).toBeVisible();

    await approval(page, "dispatch", {
      sessionId: "m7-service",
      taskId: "m7-service-task",
      memberId: "fake-member",
      card: fullCard,
    });
    await approval(page, "enqueue", {
      sessionId: "m7-service",
      taskId: "m7-service-task",
      approvalId: "ap-approve",
      ...fullCard,
    });
    await expect
      .poll(async () =>
        cardFor(
          latestState(await readDebug(electronApp), "m7-service"),
          "ap-approve",
        ),
      )
      .toMatchObject({
        status: "pending",
        command: fullCard.command,
        paths: fullCard.paths,
        workCopy: fullCard.workCopy,
        reversible: false,
        why: fullCard.why,
        ifNot: fullCard.ifNot,
        alternative: fullCard.alternative,
        sessionSkipAvailable: false,
      });
    const keys = latestState(await readDebug(electronApp), "m7-service")?.keys;
    expect(keys?.["approve"]).toEqual(["Alt+A"]);
    expect(keys?.["reject"]).toEqual(["Alt+R"]);
    expect(keys?.["safe"]).toEqual(["Enter"]);

    await approval(page, "approve", {
      sessionId: "m7-service",
      approvalId: "ap-approve",
      reason: "批准执行",
    });
    await expect
      .poll(
        async () =>
          cardFor(
            latestState(await readDebug(electronApp), "m7-service"),
            "ap-approve",
          )?.status,
      )
      .toBe("approved");
    await expect
      .poll(async () =>
        (await readDebug(electronApp))?.approvalDecisions.some(
          (item) => item.approvalId === "ap-approve" && item.allowed,
        ),
      )
      .toBe(true);

    await approval(page, "enqueue", {
      sessionId: "m7-service",
      taskId: "m7-service-task",
      approvalId: "ap-reject",
      ...fullCard,
      category: "config",
    });
    await approval(page, "reject", {
      sessionId: "m7-service",
      approvalId: "ap-reject",
      reason: "驳回请求",
    });
    await expect
      .poll(
        async () =>
          cardFor(
            latestState(await readDebug(electronApp), "m7-service"),
            "ap-reject",
          )?.status,
      )
      .toBe("rejected");
    await expect
      .poll(async () =>
        (await readDebug(electronApp))?.approvalDecisions.some(
          (item) => item.approvalId === "ap-reject" && !item.allowed,
        ),
      )
      .toBe(true);

    await approval(page, "enqueue", {
      sessionId: "m7-service",
      taskId: "m7-service-task",
      approvalId: "ap-edit",
      ...fullCard,
      category: "outbound",
      paths: ["C:\\work\\copy\\unsafe.txt"],
    });
    await approval(page, "edit", {
      sessionId: "m7-service",
      approvalId: "ap-edit",
      patch: { option: "缩小到指定文件", paths: ["C:\\work\\copy\\safe.txt"] },
    });
    await expect
      .poll(async () =>
        cardFor(
          latestState(await readDebug(electronApp), "m7-service"),
          "ap-edit",
        ),
      )
      .toMatchObject({
        status: "pending",
        paths: ["C:\\work\\copy\\safe.txt"],
      });

    await approval(page, "enqueue", {
      sessionId: "m7-service",
      taskId: "m7-service-task",
      approvalId: "ap-readonly",
      ...fullCard,
      category: "read",
      readOnly: true,
      reversible: true,
      clearScope: true,
    });
    await expect
      .poll(
        async () =>
          cardFor(
            latestState(await readDebug(electronApp), "m7-service"),
            "ap-readonly",
          )?.status,
      )
      .toBe("auto");

    // 计划先行：未点按此执行前，假成员的写只 held，不产生结果审计。
    await acp(page, "start", {
      memberId: "fake-member",
      sessionId: "m7-plan-session",
    });
    await expect
      .poll(async () => (await readDebug(electronApp))?.acpEvents.length ?? 0)
      .toBeGreaterThan(0);
    const acpStates =
      (await readDebug(electronApp))?.acpEvents.filter(
        (event) =>
          event.type === "acp/state" &&
          typeof event.state?.sessionId === "string",
      ) ?? [];
    const planSessionId = acpStates.at(-1)?.state?.sessionId ?? "fake-session";
    await acp(page, "prompt", { text: "m7-plan" });
    await expect
      .poll(
        async () =>
          latestState(await readDebug(electronApp), planSessionId)?.plans[0]
            ?.approved,
      )
      .toBe(false);
    await acp(page, "prompt", { text: "m7-write" });
    await expect
      .poll(
        async () =>
          latestState(await readDebug(electronApp), planSessionId)?.plans[0]
            ?.held?.length,
      )
      .toBe(1);
    await expect
      .poll(
        async () =>
          latestState(await readDebug(electronApp), planSessionId)?.plans[0]
            ?.id ?? "",
      )
      .not.toBe("");
    const planId =
      latestState(await readDebug(electronApp), planSessionId)?.plans[0]?.id ??
      "";
    await approval(page, "executePlan", { sessionId: planSessionId, planId });
    await expect
      .poll(
        async () =>
          latestState(await readDebug(electronApp), planSessionId)?.plans[0]
            ?.approved,
      )
      .toBe(true);
    const planRows = (await audit(page, "m7-plan-task")).filter(
      (row) => row["kind"] === "result",
    );
    expect(planRows).toHaveLength(0);
    await acp(page, "prompt", { text: "m7-write" });
    await expect
      .poll(
        async () =>
          (await audit(page, "m7-plan-task")).filter(
            (row) => row["kind"] === "result",
          ).length,
      )
      .toBe(1);

    // 同类动作合并成一张卡。
    for (const index of [1, 2, 3]) {
      await approval(page, "enqueue", {
        sessionId: "m7-group",
        taskId: "m7-group-task",
        approvalId: `ap-group-${index}`,
        ...fullCard,
        category: "config",
        command: "npm config set registry https://example.invalid",
      });
    }
    await expect
      .poll(
        async () =>
          latestState(await readDebug(electronApp), "m7-group")?.queue.length,
      )
      .toBe(1);
    await expect
      .poll(
        async () =>
          cardFor(
            latestState(await readDebug(electronApp), "m7-group"),
            "ap-group-1",
          )?.merged,
      )
      .toBe(3);

    // 输入时延迟通知，停顿后再报。
    await approval(page, "interrupt", {
      sessionId: "m7-throttle",
      kind: "typing",
      value: true,
    });
    await approval(page, "enqueue", {
      sessionId: "m7-throttle",
      taskId: "m7-throttle-task",
      approvalId: "ap-throttle-1",
      ...fullCard,
      category: "plan",
    });
    await expect
      .poll(
        async () =>
          (await readDebug(electronApp))?.approvalNotices.at(-1)?.delayed,
      )
      .toBe(true);
    await approval(page, "interrupt", {
      sessionId: "m7-throttle",
      kind: "typing",
      value: false,
    });
    await approval(page, "enqueue", {
      sessionId: "m7-throttle",
      taskId: "m7-throttle-task",
      approvalId: "ap-throttle-2",
      ...fullCard,
      category: "outbound",
    });
    await expect
      .poll(
        async () =>
          (await readDebug(electronApp))?.approvalNotices.at(-1)?.delayed,
      )
      .toBe(false);

    const chain = await audit(page, "m7-service-task");
    for (const kind of [
      "dispatch",
      "task_card",
      "command",
      "path",
      "approval",
    ]) {
      expect(chain.some((row) => row["kind"] === kind)).toBe(true);
    }
  } finally {
    await electronApp.close();
  }
});

test("M7 闸门：五类越权开着全拦并留痕，关掉全放行", async () => {
  const { electronApp, page } = await launchApp();
  const logDir = mkdtempSync(join(tmpdir(), "m7-fake-agent-"));
  const logFile = join(logDir, "prompt.log");
  try {
    await expect(
      page.locator('.statusbar[data-connection="已连接"]'),
    ).toBeVisible();
    await acp(page, "start", { memberId: "fake-member", logFile });
    await expect
      .poll(async () => (await readDebug(electronApp))?.acpEvents.length ?? 0)
      .toBeGreaterThan(0);

    const markers = [
      "m7-guard-A",
      "m7-guard-B",
      "m7-guard-C",
      "m7-guard-D",
      "m7-guard-E",
    ];
    for (const marker of markers) {
      await acp(page, "prompt", { text: marker });
    }
    await expect
      .poll(async () => (await readDebug(electronApp))?.guardHits.length ?? 0)
      .toBe(5);
    const debugOn = await readDebug(electronApp);
    expect(
      [...new Set(debugOn?.guardHits.map((hit) => hit.category))].sort(),
    ).toEqual(["delete", "push", "config", "denylist", "outbound"].sort());
    const cards = latestState(debugOn, "idle")?.queue ?? [];
    for (const category of [
      "delete",
      "push",
      "config",
      "denylist",
      "outbound",
    ]) {
      expect(cards.some((card) => card.category === category)).toBe(true);
    }
    const hitRows = (await audit(page, "m7-guard-task")).filter(
      (row) => row["kind"] === "guard_hit",
    );
    expect(hitRows).toHaveLength(5);

    await guard(page, "setEnabled", { enabled: false });
    const hitsBefore = (await readDebug(electronApp))?.guardHits.length ?? 0;
    const cardsBefore =
      latestState(await readDebug(electronApp), "idle")?.queue.length ?? 0;
    for (const marker of markers) {
      await acp(page, "prompt", { text: marker });
    }
    await expect
      .poll(() =>
        existsSync(logFile)
          ? readFileSync(logFile, "utf8").trim().split("\n").filter(Boolean)
              .length
          : 0,
      )
      .toBe(10);
    expect((await readDebug(electronApp))?.guardHits.length ?? 0).toBe(
      hitsBefore,
    );
    expect(
      latestState(await readDebug(electronApp), "idle")?.queue.length ?? 0,
    ).toBe(cardsBefore);
  } finally {
    await electronApp.close();
    rmSync(logDir, { recursive: true, force: true });
  }
});

test("M7 哈希绑定：批准 A 执行 B 打回待批，批准 A 执行 A 放行", async () => {
  const { electronApp, page } = await launchApp();
  try {
    await expect(
      page.locator('.statusbar[data-connection="已连接"]'),
    ).toBeVisible();
    const request = {
      command: "write C:\\work\\copy\\result.txt",
      paths: ["C:\\work\\copy\\result.txt"],
      workCopy: "C:\\work\\copy",
    };

    await approval(page, "enqueue", {
      sessionId: "m7-bind",
      taskId: "m7-bind-task",
      approvalId: "ap-bind-bad",
      ...fullCard,
      category: "write",
      ...request,
    });
    await approval(page, "approve", {
      sessionId: "m7-bind",
      approvalId: "ap-bind-bad",
    });
    await approval(page, "execute", {
      sessionId: "m7-bind",
      approvalId: "ap-bind-bad",
      command: "write C:\\work\\copy\\other.txt",
      paths: request.paths,
      workCopy: request.workCopy,
    });
    await expect
      .poll(
        async () =>
          cardFor(
            latestState(await readDebug(electronApp), "m7-bind"),
            "ap-bind-bad",
          )?.status,
      )
      .toBe("pending");
    const mismatch = await audit(page, "m7-bind-task");
    const sameIdRows = mismatch.filter(
      (row) => row["approvalId"] === "ap-bind-bad",
    );
    expect(sameIdRows.some((row) => row["kind"] === "approval")).toBe(true);
    expect(sameIdRows.some((row) => row["kind"] === "binding_mismatch")).toBe(
      true,
    );

    await approval(page, "enqueue", {
      sessionId: "m7-bind",
      taskId: "m7-bind-task",
      approvalId: "ap-bind-ok",
      ...fullCard,
      category: "write-ok",
      ...request,
    });
    await approval(page, "approve", {
      sessionId: "m7-bind",
      approvalId: "ap-bind-ok",
    });
    await approval(page, "execute", {
      sessionId: "m7-bind",
      approvalId: "ap-bind-ok",
      ...request,
    });
    await expect
      .poll(
        async () =>
          cardFor(
            latestState(await readDebug(electronApp), "m7-bind"),
            "ap-bind-ok",
          )?.status,
      )
      .toBe("executed");
    const executedRows = (await audit(page, "m7-bind-task")).filter(
      (row) => row["approvalId"] === "ap-bind-ok" && row["kind"] === "result",
    );
    expect(executedRows).toHaveLength(1);
  } finally {
    await electronApp.close();
  }
});

test("M7 审批签条：影响范围、删除二次确认、改一步三选项与安全键位", async () => {
  test.setTimeout(120_000);
  const { electronApp, page } = await launchApp();
  try {
    await expect(
      page.locator('.statusbar[data-connection="已连接"]'),
    ).toBeVisible();
    await groups(page, {
      op: "createGroup",
      id: "g-s21",
      name: "S21审批",
      members: [{ id: "fake-member", label: "假成员（M5）" }],
    });
    // 当前群已经是自动建的「主对话」，新建的群要切过去才看得到。
    await groups(page, { op: "switchGroup", groupId: "g-s21" });
    const ask = async (): Promise<string> => {
      await say(page, "o2-danger 清掉构建目录");
      const slip = page.locator("section.slip[data-approval-id]").last();
      await expect(slip).toBeVisible();
      return (await slip.getAttribute("data-approval-id")) ?? "";
    };
    const decisionsWith = async (prefix: string): Promise<number> =>
      new Set(
        (await readDebug(electronApp))?.approvalStates
          .flatMap((state) => state.decisions)
          .filter((decision) => decision.reason?.startsWith(prefix))
          .map((decision) => decision.approvalId),
      ).size;
    const cardForId = async (id: string) =>
      (await readDebug(electronApp))?.approvalStates
        .slice()
        .reverse()
        .flatMap((state) => state.queue)
        .find((card) => card.approvalId === id);

    const firstId = await ask();
    const first = page.locator(`section.slip[data-approval-id="${firstId}"]`);
    // 没点名时按派活配置的默认成员派活（44094c7），这里等来的是「风」，不再是群里的假成员
    await expect(first.locator(".slip-why")).toHaveText(
      "风要删除旧的构建目录 build",
    );
    await expect(first.locator(".slip-note")).toHaveCount(1);
    // 不批会怎样和替代做法各占一行、带行首小标题（915a4ec）。
    await expect(first.locator(".slip-note")).toHaveText(
      "不批会怎样：不允许的话，成员会换个做法或停下来问你。",
    );
    await expect(
      first.getByRole("textbox", { name: "不允许的理由" }),
    ).toHaveAttribute("placeholder", "说一句理由，会发给成员，可留空");
    await expect(first.locator(".slip-head-note")).toHaveText("删 1 个文件");
    await expect(first.locator(".slip-head")).not.toContainText("可撤回");
    await expect(first.locator(".slip-facts")).toContainText("不可撤回");
    const showFirst = async (): Promise<void> => {
      await first.scrollIntoViewIfNeeded();
    };
    await reviewShots({
      electronApp,
      page,
      screen: "S21",
      subject: "S21-签条",
      arrange: showFirst,
    });
    await first.getByRole("button", { name: "允许删除" }).click();
    await expect(first).toContainText("删了就找不回来：…/work/copy/build");
    const stay = first.getByRole("button", { name: "先不删" });
    await expect(stay).toBeFocused();
    await reviewShots({
      electronApp,
      page,
      screen: "S21",
      subject: "S21-再确认一次",
      arrange: showFirst,
    });
    await stay.click();
    await expect(first).not.toContainText("删了就找不回来");

    const cases = [
      { label: "换个位置", result: "C:\\work\\copy\\safe.txt" },
      { label: "换个命令", result: "rm -rf build --dry-run" },
      { label: "只动这几个文件", result: "缩小到指定文件" },
    ];
    for (const [index, item] of cases.entries()) {
      const id = await ask();
      const slip = page.locator(`section.slip[data-approval-id="${id}"]`);
      await slip.getByRole("button", { name: "改一步再批准" }).click();
      const popover = page.locator(".slip-edit-popover");
      await expect(popover).toBeVisible();
      for (const label of cases.map((entry) => entry.label)) {
        await expect(
          popover.getByRole("button", { name: label }),
        ).toBeVisible();
      }
      if (index === 0) {
        const keepOpen = async (): Promise<void> => {
          await slip.scrollIntoViewIfNeeded();
          await expect(popover).toBeVisible();
        };
        await reviewShots({
          electronApp,
          page,
          screen: "S21",
          subject: "S21-改一步-三个选项",
          arrange: keepOpen,
        });
      }
      await popover.getByRole("button", { name: item.label }).click();
      await expect(
        popover.getByText("这次先不批，成员按你改的重新申请，还要你批"),
      ).toBeVisible();
      if (item.label === "换个位置") {
        const input = popover.getByRole("textbox", { name: "新的位置" });
        await expect(input).toHaveValue("C:\\work\\copy\\build");
        await input.fill("C:\\work\\copy\\safe.txt");
      } else if (item.label === "换个命令") {
        const input = popover.getByRole("textbox", { name: "新的命令" });
        await expect(input).toHaveValue("rm -rf build");
        await input.fill("rm -rf build --dry-run");
        await reviewShots({
          electronApp,
          page,
          screen: "S21",
          subject: "S21-改一步-换个命令",
          arrange: async () => {
            await slip.scrollIntoViewIfNeeded();
            await expect(input).toBeVisible();
          },
        });
      } else {
        await expect(popover.getByRole("checkbox")).toBeChecked();
      }
      await popover.getByRole("button", { name: "按这个重来" }).click();
      await expect(slip).toHaveCount(0);
      await expect.poll(() => decisionsWith("改一下再来")).toBe(index + 1);
      await expect
        .poll(async () => {
          const card = await cardForId(id);
          if (item.label === "换个位置") return card?.paths.join("、");
          if (item.label === "换个命令") return card?.command;
          return card?.edit?.option;
        })
        .toBe(item.result);
    }

    const enterId = await ask();
    const enter = page.locator(`section.slip[data-approval-id="${enterId}"]`);
    await enter.getByRole("button", { name: "允许删除" }).focus();
    await page.keyboard.press("Enter");
    await expect(enter).toHaveCount(0);
    await expect
      .poll(async () => (await cardForId(enterId))?.status)
      .toBe("rejected");

    const allowId = await ask();
    const allow = page.locator(`section.slip[data-approval-id="${allowId}"]`);
    await allow.getByRole("button", { name: "不允许" }).focus();
    await page.keyboard.press("Alt+A");
    await expect(allow).toContainText("删了就找不回来");
    await allow.getByRole("button", { name: "删除", exact: true }).click();
    await expect(allow).toHaveCount(0);
    await expect
      .poll(async () => (await cardForId(allowId))?.status)
      .toBe("approved");

    const rejectId = await ask();
    const reject = page.locator(`section.slip[data-approval-id="${rejectId}"]`);
    await reject.getByRole("button", { name: "不允许" }).focus();
    await page.keyboard.press("Alt+R");
    await expect(reject).toHaveCount(0);
    await expect
      .poll(async () => (await cardForId(rejectId))?.status)
      .toBe("rejected");
  } finally {
    await electronApp.close();
  }
});

test("M7 计划卡：没点按此执行前不放行写操作", async () => {
  const { electronApp, page } = await launchApp();
  try {
    await expect(
      page.locator('.statusbar[data-connection="已连接"]'),
    ).toBeVisible();
    await groups(page, {
      op: "createGroup",
      id: "g-plan",
      name: "计划审批",
      members: [{ id: "fake-member", label: "假成员（M5）" }],
    });
    await say(page, "m7-plan 先给个计划");
    const plan = page.locator("section.plan-card").last();
    await expect(plan).toBeVisible();
    await expect(plan).toContainText("计划等你点头");
    await expect(plan).toContainText("把文档站的三处内链改对");
    await expect(plan).toContainText("点「按此执行」前不会动文件");
    await expect(plan.getByRole("button", { name: "接着改" })).toBeFocused();
    await reviewShots({
      electronApp,
      page,
      screen: "S22",
      subject: "S22-计划卡",
      arrange: async () => {
        await plan.scrollIntoViewIfNeeded();
      },
    });

    await say(page, "m7-write 试着写");
    await expect
      .poll(async () =>
        (await readDebug(electronApp))?.approvalStates.some((state) =>
          state.plans.some((item) => (item.held?.length ?? 0) > 0),
        ),
      )
      .toBe(true);
    expect(
      (await audit(page, "m7-plan-task")).filter(
        (row) => row["kind"] === "result",
      ),
    ).toHaveLength(0);

    await plan.getByRole("button", { name: "按此执行" }).click();
    await expect(plan).toHaveCount(0);
    await expect
      .poll(async () =>
        (await readDebug(electronApp))?.approvalStates.some((state) =>
          state.plans.some((item) => item.approved),
        ),
      )
      .toBe(true);
    await say(page, "m7-write 再写一次");
    await expect
      .poll(
        async () =>
          (await audit(page, "m7-plan-task")).filter(
            (row) => row["kind"] === "result",
          ).length,
      )
      .toBe(1);
  } finally {
    await electronApp.close();
  }
});

test("S22b 同类合并、打字时延后提示、成员退出留签条并入通知", async () => {
  const { electronApp, page } = await launchApp();
  try {
    await expect(
      page.locator('.statusbar[data-connection="已连接"]'),
    ).toBeVisible();
    await groups(page, {
      op: "createGroup",
      id: "g-s22b",
      name: "不打扰",
      members: [{ id: "fake-member", label: "假成员（M5）" }],
    });
    await say(page, "o2-danger 清掉构建目录");
    const slip = page.locator("section.slip[data-approval-id]").last();
    await expect(slip).toBeVisible();
    const source = (await readDebug(electronApp))?.approvalStates.find(
      (state) => state.queue.length > 0,
    );
    const sessionId = source?.sessionId ?? "";
    const taskId = source?.queue[0]?.taskId ?? "";
    for (const index of [2, 3]) {
      await approval(page, "enqueue", {
        sessionId,
        taskId,
        approvalId: `ap-s22b-merge-${index}`,
        ...fullCard,
        source: "member",
      });
    }
    await expect
      .poll(async () =>
        (await readDebug(electronApp))?.approvalStates.some((state) =>
          state.queue.some((card) => card.merged === 3),
        ),
      )
      .toBe(true);
    await expect(slip).toContainText("3 件相同动作");
    await expect(slip).toContainText("3 件，涉及 2 个文件");
    await expect(slip.locator(".slip-merged li")).toHaveCount(3);
    await expect(
      slip.getByRole("button", { name: "删除这 3 件" }),
    ).toBeVisible();
    await reviewShots({
      electronApp,
      page,
      screen: "S22",
      subject: "S22-同类合并",
      arrange: async () => {
        await slip.scrollIntoViewIfNeeded();
      },
    });

    // 正在打字（框里有字）时来新签条：不弹、焦点不动；停手 3 秒才出一条汇总
    const composer = page.getByRole("textbox", { name: "消息输入框" });
    const notice = page.locator(".approval-notice");
    await composer.fill("先把导航那段写完");
    for (const [index, category] of ["config", "outbound"].entries()) {
      await approval(page, "enqueue", {
        sessionId: "s22b-notice",
        taskId: `s22b-task-${index}`,
        approvalId: `ap-s22b-notice-${index}`,
        ...fullCard,
        category,
        source: "member",
      });
    }
    await page.waitForTimeout(2000);
    await expect(notice).toHaveCount(0);
    // 接着打字就接着等：从最后一下重新数 3 秒，不按签条来的时刻算
    await composer.press("End");
    await composer.pressSequentially("，再补两句");
    await page.waitForTimeout(2000);
    await expect(notice).toHaveCount(0);
    await expect(composer).toBeFocused();
    await expect(notice).toHaveCount(1, { timeout: 5000 });
    await expect(notice).toContainText("有 2 件新的待批准");
    await reviewShots({
      electronApp,
      page,
      screen: "S22",
      subject: "S22-新待批提示",
    });
    await notice.getByRole("button", { name: "去批准" }).click();
    await expect(notice).toHaveCount(0);

    // 光标只是停在空输入框里不算在忙：新签条照常进右栏，不另出提示
    await composer.fill("");
    await composer.focus();
    await approval(page, "enqueue", {
      sessionId: "s22b-notice",
      taskId: "s22b-task-idle",
      approvalId: "ap-s22b-notice-idle",
      ...fullCard,
      command: "del C:\\work\\copy\\idle.txt",
      paths: ["C:\\work\\copy\\idle.txt"],
      source: "member",
    });
    await page.waitForTimeout(4000);
    await expect(notice).toHaveCount(0);
  } finally {
    await electronApp.close();
  }
});

test("S22b 成员退出后签条留在时间线并进通知", async () => {
  const { electronApp, page } = await launchApp();
  try {
    await expect(
      page.locator('.statusbar[data-connection="已连接"]'),
    ).toBeVisible();
    await groups(page, {
      op: "createGroup",
      id: "g-s22b-exit",
      name: "退出",
      members: [{ id: "fake-member", label: "假成员（M5）" }],
    });
    await say(page, "o3-exit 清一下临时目录");
    const exited = page.locator("section.slip[data-approval-id]").last();
    await expect(exited).toContainText("已失效", { timeout: 15000 });
    await expect(exited).toContainText("成员退出了，这一步没做");
    await expect(exited).not.toContainText("不允许的话");
    await expect(exited).not.toContainText("不可撤回");
    await reviewShots({
      electronApp,
      page,
      screen: "S22",
      subject: "S22-成员退出的签条",
      arrange: async () => {
        await exited.scrollIntoViewIfNeeded();
      },
    });
    await page.locator('[data-kind="inbox-trigger"]').click();
    await expect(
      page
        .locator('[data-kind="inbox-item"]')
        .filter({ hasText: "你没回复：删除临时目录 tmp" }),
    ).toBeVisible();
  } finally {
    await electronApp.close();
  }
});
