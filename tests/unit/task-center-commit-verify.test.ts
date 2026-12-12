import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createCenterService } from "../../plugins/task-board/center-service.mjs";

import * as centerModule from "../../plugins/task-board/center.mjs";

/** 纯判定函数还没写进 center.d.mts，这里按实现签名取用，不改动声明文件。 */
type MachineEligible = (
  task: unknown,
  submission: unknown,
  check: unknown,
) => { ok: boolean; reason: string };
const machineEligible = (
  centerModule as unknown as { machineEligible: MachineEligible }
).machineEligible;

interface ExecResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}
interface ExecCapability {
  run(
    command: string,
    args: readonly string[],
    options?: { readonly cwd?: string; readonly timeoutMs?: number },
  ): Promise<ExecResult>;
}
interface CheckResult {
  reason: string;
  verified: boolean;
  files: { status: string; path: string }[];
}
interface ResultLike {
  ok: boolean;
  error: string;
  returned?: boolean;
  task?: { id: string; status: string };
  commitCheck?: Promise<ResultLike[]>;
}
interface ActionLike {
  act(name: string, actor: unknown, input: unknown): ResultLike;
  card(taskId: string): string;
  sweep(): { commitCheck: Promise<ResultLike[]> };
}
interface TaskView {
  id: string;
  status: string;
  commitCheck?: { pending: boolean; hashes: string[]; gen?: number } | null;
  submission?: {
    commit?: string;
    branch?: string;
    changedFiles?: string[];
    check?: CheckResult;
  } | null;
}
interface ServiceLike {
  publish(actor: unknown, input: unknown): ResultLike;
  claim(actor: unknown, input: unknown): ResultLike;
  submit(actor: unknown, input: unknown): ResultLike;
  view(): { tasks: TaskView[]; events: { kind: string; text: string }[] };
}

const scheduler = { role: "scheduler", memberId: "main-brain" } as const;
const dispatcher = { role: "dispatcher" } as const;
const NOW = 1_000_000;

function git(cwd: string, ...args: string[]): string {
  // 提交钩子里跑这份测试时，父进程带着 GIT_INDEX_FILE（按路径提交的临时索引）：
  // 不摘掉的话，测试在临时仓库的 git add/commit 会写进那份索引，钩子再读就撞不存在的对象。
  const env = { ...process.env };
  delete env["GIT_INDEX_FILE"];
  delete env["GIT_DIR"];
  delete env["GIT_WORK_TREE"];
  return execFileSync("git", args, {
    cwd,
    env,
    encoding: "utf8",
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

/** 单测照真实基座形态绑一个真起子进程的受控执行器：核提交号的 git 经它异步跑。 */
const realExec: ExecCapability = {
  run(command, args, options = {}) {
    return new Promise<ExecResult>((resolve) => {
      let child;
      try {
        child = spawn(command, [...args], {
          windowsHide: true,
          stdio: ["ignore", "pipe", "pipe"],
        });
      } catch (error) {
        resolve({
          code: -1,
          stdout: "",
          stderr: String(error),
          timedOut: false,
        });
        return;
      }
      let stdout = "";
      let stderr = "";
      let timedOut = false;
      let settled = false;
      const timer = setTimeout(
        () => {
          timedOut = true;
          child.kill();
        },
        typeof options.timeoutMs === "number"
          ? options.timeoutMs
          : 10 * 60 * 1000,
      );
      const finish = (code: number | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ code, stdout, stderr, timedOut });
      };
      child.stdout?.on("data", (chunk) => {
        stdout += String(chunk);
      });
      child.stderr?.on("data", (chunk) => {
        stderr += String(chunk);
      });
      child.on("error", (error) => {
        stderr += String(error);
        finish(-1);
      });
      child.on("close", (code) => {
        finish(typeof code === "number" ? code : -1);
      });
    });
  },
};

function newService(exec: ExecCapability = realExec): ServiceLike {
  return createCenterService({ exec, now: () => NOW });
}

// 核提交号要真问 git：当场建一个工作副本，假仓库骗不过。
const root = mkdtempSync(join(tmpdir(), "feng-commit-check-"));
// 测试自己建的临时目录，用完自己删。
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

git(root, "init", "-q");
git(root, "config", "user.email", "test@feng.local");
git(root, "config", "user.name", "测试");
mkdirSync(join(root, "src", "login"), { recursive: true });
mkdirSync(join(root, "docs"), { recursive: true });
writeFileSync(join(root, "src", "login", "a.ts"), "export const a = 1;\n");
git(root, "add", ".");
git(root, "commit", "-q", "-m", "改登录按钮");
/** 在写范围里的那次提交。 */
const insideHash = git(root, "rev-parse", "HEAD");
writeFileSync(join(root, "docs", "说明.md"), "# 说明\n");
git(root, "add", ".");
git(root, "commit", "-q", "-m", "补文档");
/** 改到写范围以外的提交。 */
const outsideHash = git(root, "rev-parse", "HEAD");
mkdirSync(join(root, "plugins", "acp-driver"), { recursive: true });
writeFileSync(
  join(root, "plugins", "acp-driver", "driver.d.mts"),
  "export type D = 1;\n",
);
git(root, "add", ".");
git(root, "commit", "-q", "-m", "补类型声明");
/** 改的是写范围里 driver.mjs 的同名类型声明。 */
const declHash = git(root, "rev-parse", "HEAD");

function leaf(extra: Record<string, unknown> = {}) {
  return {
    title: "改登录页",
    goal: "登录按钮点了有反应",
    repoPath: root,
    writeScope: ["src/login"],
    steps: ["改 src/login/a.ts 的点击处理", "跑单测"],
    verify: "npx vitest run src/login",
    ...extra,
  };
}

/** 发一件再让成员领走，返回任务号。 */
function claimed(
  service: ServiceLike,
  extra: Record<string, unknown> = {},
): string {
  const published = service.publish(scheduler, leaf(extra));
  expect(published.error).toBe("");
  const id = published.task!.id;
  expect(
    service.claim(dispatcher, { memberId: "feng", sessionId: "feng-s1" }).error,
  ).toBe("");
  return id;
}

function taskOf(service: ServiceLike, id: string): TaskView {
  const task = service.view().tasks.find((item) => item.id === id);
  expect(task).toBeDefined();
  return task!;
}

describe("任务中心：交回照收、异步核完提交号再决定退回", () => {
  it("不存在的提交号：交回当场照收转待验收，异步核完才退回、文案照旧", async () => {
    const service = newService();
    const id = claimed(service);
    const submitted = service.submit(dispatcher, {
      taskId: id,
      changedFiles: ["src/login/a.ts"],
      commit: "a3f9c21",
    });
    // 交回当场先照收，挂着待核，不同步跑 git。
    expect(submitted.ok).toBe(true);
    expect(submitted.error).toBe("");
    expect(taskOf(service, id).status).toBe("submitted");
    expect(taskOf(service, id).commitCheck).toMatchObject({
      pending: true,
      hashes: ["a3f9c21"],
    });
    // 等异步核完。
    const [rejected] = await submitted.commitCheck!;
    expect(rejected?.ok).toBe(true);
    expect(rejected?.returned).not.toBe(true);
    expect(taskOf(service, id).status).toBe("submitted");
    expect(taskOf(service, id).commitCheck?.pending).not.toBe(true);
    expect(taskOf(service, id).submission?.check).toMatchObject({
      verified: false,
    });
    expect(taskOf(service, id).submission?.check?.reason).toContain(
      "提交号 a3f9c21 在仓库里不存在",
    );
    expect(taskOf(service, id).submission?.check?.reason).toContain(
      "贴 git log -1 原文重交",
    );
  });

  it("核的途中被退回又重新交回：旧结果不落到新交回上，下一轮按新交回重新核", async () => {
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let blocked = false;
    const gatedExec: ExecCapability = {
      run(command, args, options) {
        if (!blocked) {
          blocked = true;
          return firstGate.then(() => realExec.run(command, args, options));
        }
        return realExec.run(command, args, options);
      },
    };
    const service = newService(gatedExec) as unknown as ServiceLike &
      ActionLike;
    const id = claimed(service);

    // 第一次交回贴一个不存在的提交号，核对被 gate 卡在第一次 git 调用上。
    const oldSubmit = service.submit(dispatcher, {
      taskId: id,
      changedFiles: ["src/login/a.ts"],
      commit: "a3f9c21",
    });
    expect(oldSubmit.ok).toBe(true);
    expect(taskOf(service, id).commitCheck).toMatchObject({
      pending: true,
      gen: 1,
    });

    // 核的途中退回原人原会话，成员改完直接重新交回一个真提交号：待核标记换成第二代。
    expect(taskOf(service, id).status).toBe("submitted");
    expect(
      service.act("reject", scheduler, { taskId: id, reason: "核的途中退回" })
        .ok,
    ).toBe(true);
    expect(taskOf(service, id).status).toBe("claimed");
    const newSubmit = service.submit(dispatcher, {
      taskId: id,
      changedFiles: ["src/login/a.ts"],
      commit: insideHash,
    });
    expect(newSubmit.ok).toBe(true);
    expect(taskOf(service, id).commitCheck).toMatchObject({
      pending: true,
      gen: 2,
    });
    expect(taskOf(service, id).submission?.commit).toBe(insideHash);

    // 放行第一次核对：旧结果（含旧 reason、旧文件清单）回来，代际对不上，不能落到新交回上。
    releaseFirst();
    await oldSubmit.commitCheck!;
    const stale = taskOf(service, id);
    expect(stale.submission?.check?.reason).not.toContain("a3f9c21");
    expect(stale.submission?.check?.verified).not.toBe(true);
    expect(stale.submission?.commit).toBe(insideHash);
    expect(stale.commitCheck).toMatchObject({ pending: true, gen: 2 });

    // 下一轮按新交回重新核：同一次交回的结果照旧落上，待核标记清掉。
    const swept = service.sweep();
    await swept.commitCheck;
    const fresh = taskOf(service, id);
    expect(fresh.submission?.check?.verified).toBe(true);
    expect(fresh.submission?.check?.reason).toBe("");
    expect(fresh.submission?.check?.files.map((file) => file.path)).toContain(
      "src/login/a.ts",
    );
    expect(fresh.commitCheck?.pending).not.toBe(true);
  });

  it("核对没过仍留待验收：机器不自动通过，task_accept 能过、task_reject 照常退回", async () => {
    const service = newService() as unknown as ServiceLike & ActionLike;
    const id = claimed(service);
    const submitted = service.submit(dispatcher, {
      taskId: id,
      changedFiles: ["src/login/a.ts"],
      commit: "a3f9c21",
    });
    await submitted.commitCheck!;
    const task = taskOf(service, id);
    expect(task.status).toBe("submitted");
    expect(task.submission?.check?.reason).toContain(
      "提交号 a3f9c21 在仓库里不存在",
    );
    expect(
      machineEligible(task, task.submission, task.submission?.check).ok,
    ).toBe(false);
    const swept = service.sweep();
    await swept.commitCheck;
    expect(taskOf(service, id).status).toBe("submitted");
    const accepted = service.act("accept", scheduler, {
      taskId: id,
      note: "核对没过，人工看过没问题",
    });
    expect(accepted.ok).toBe(true);
    expect(taskOf(service, id).status).toBe("accepted");

    const second = newService() as unknown as ServiceLike & ActionLike;
    const rejectedId = claimed(second);
    const bad = second.submit(dispatcher, {
      taskId: rejectedId,
      changedFiles: ["src/login/a.ts"],
      commit: "a3f9c21",
    });
    await bad.commitCheck!;
    const rejected = second.act("reject", scheduler, {
      taskId: rejectedId,
      reason: "核对原因照旧退回",
    });
    expect(rejected.ok).toBe(true);
    expect(taskOf(second, rejectedId).status).toBe("claimed");
  });

  it("写范围里有 driver.mjs 时改同名 driver.d.mts 不算越界（同步交回和异步核对同一套）", async () => {
    const service = newService() as unknown as ServiceLike & ActionLike;
    const id = claimed(service, {
      writeScope: ["plugins/acp-driver/driver.mjs"],
    });
    const submitted = service.submit(dispatcher, {
      taskId: id,
      changedFiles: ["plugins/acp-driver/driver.d.mts"],
      commit: declHash,
    });
    // 同步写范围判定先放行，不出现 returned_scope。
    expect(submitted.ok).toBe(true);
    expect(submitted.returned).not.toBe(true);
    await submitted.commitCheck!;
    expect(taskOf(service, id).status).toBe("submitted");
    expect(taskOf(service, id).submission?.check?.reason).toBe("");
  });

  it("正文里写的提交号一样核：交回摘要贴的假号核完留在待验收", async () => {
    const service = newService();
    const id = claimed(service);
    const submitted = service.submit(dispatcher, {
      taskId: id,
      changedFiles: ["src/login/a.ts"],
      summary: "改好了，提交 a3f9c21",
    });
    await submitted.commitCheck!;
    expect(taskOf(service, id).submission?.check?.reason).toContain(
      "提交号 a3f9c21 在仓库里不存在",
    );
    expect(taskOf(service, id).status).toBe("submitted");
  });

  it("真提交号、改动都在写范围里：核完照收转待验收，提交号与核出的改动文件照存", async () => {
    const service = newService();
    const id = claimed(service);
    const submitted = service.submit(dispatcher, {
      taskId: id,
      changedFiles: ["src/login/a.ts"],
      commit: insideHash,
      branch: "feat/login",
    });
    await submitted.commitCheck!;
    const task = taskOf(service, id);
    expect(task.status).toBe("submitted");
    expect(task.submission).toMatchObject({
      commit: insideHash,
      branch: "feat/login",
      changedFiles: ["src/login/a.ts"],
    });
    expect(task.submission?.check).toMatchObject({
      verified: true,
      reason: "",
    });
    expect(task.submission?.check?.files.map((file) => file.path)).toContain(
      "src/login/a.ts",
    );
    expect(task.commitCheck?.pending).not.toBe(true);
  });

  it("提交号真、但改了写范围以外的文件：核完退回并点名哪个提交改了哪个文件", async () => {
    const service = newService();
    const id = claimed(service);
    const submitted = service.submit(dispatcher, {
      taskId: id,
      changedFiles: ["src/login/a.ts"],
      commit: outsideHash,
    });
    await submitted.commitCheck!;
    expect(taskOf(service, id).status).toBe("submitted");
    expect(taskOf(service, id).submission?.check?.reason).toContain(
      "写范围以外",
    );
    // 退回文案要点出提交和越界文件；提交号可能按显示层截短，只核 git 短号前缀和文件名。
    expect(taskOf(service, id).submission?.check?.reason).toContain(
      outsideHash.slice(0, 7),
    );
    expect(taskOf(service, id).submission?.check?.reason).toContain(
      " 改了 docs/说明.md",
    );
    expect(
      taskOf(service, id).submission?.check?.files.map((file) => file.path),
    ).toContain("docs/说明.md");
  });

  it("要改文件的件写着做完却一个提交号都没有：核完退回让贴原文", async () => {
    const service = newService();
    const id = claimed(service);
    const submitted = service.submit(dispatcher, {
      taskId: id,
      changedFiles: ["src/login/a.ts"],
      summary: "做完了，都好了",
    });
    await submitted.commitCheck!;
    expect(taskOf(service, id).status).toBe("submitted");
    expect(taskOf(service, id).submission?.check?.reason).toContain(
      "没写提交号",
    );
    expect(taskOf(service, id).submission?.check?.reason).toContain(
      "贴 git log -1 原文重交",
    );
  });

  it("只读件没写提交号照收：这类活本来就不改文件", async () => {
    const service = newService();
    const id = claimed(service, { readOnly: true, writeScope: [] });
    const submitted = service.submit(dispatcher, {
      taskId: id,
      changedFiles: [],
      summary: "看过了，都好了",
    });
    await submitted.commitCheck!;
    const task = taskOf(service, id);
    expect(task.status).toBe("submitted");
    expect(task.submission?.check?.verified).toBe(true);
    expect(task.submission?.check?.files).toEqual([]);
  });

  it("仓库位置不是能读的工作副本时核不了：核完放行，不误拒", async () => {
    const service = newService();
    const id = claimed(service, { repoPath: join(root, "不存在的仓库") });
    const submitted = service.submit(dispatcher, {
      taskId: id,
      changedFiles: ["src/login/a.ts"],
      commit: "a3f9c21",
    });
    const [result] = await submitted.commitCheck!;
    expect(result?.ok).toBe(true);
    expect(result?.returned).not.toBe(true);
    const task = taskOf(service, id);
    expect(task.status).toBe("submitted");
    expect(task.commitCheck?.pending).not.toBe(true);
  });

  it("核对期间 setTimeout(0) 先回调：核确实异步跑，不卡基座事件循环", async () => {
    const slowExec: ExecCapability = {
      run(_command, args) {
        return new Promise<ExecResult>((resolve) => {
          setTimeout(() => {
            const stdout =
              args[2] === "cat-file"
                ? "commit"
                : args[2] === "show"
                  ? "M\tsrc/login/a.ts"
                  : "";
            resolve({ code: 0, stdout, stderr: "", timedOut: false });
          }, 50);
        });
      },
    };
    const service = newService(slowExec);
    const id = claimed(service);
    const order: string[] = [];
    const submitted = service.submit(dispatcher, {
      taskId: id,
      changedFiles: ["src/login/a.ts"],
      commit: "aaaaaaa",
    });
    // 交回当场还挂着待核，核对往后排。
    expect(taskOf(service, id).commitCheck?.pending).toBe(true);
    const checking = submitted.commitCheck!.then(() => {
      order.push("done");
    });
    const timer = new Promise<void>((resolve) => {
      setTimeout(() => {
        order.push("timer");
        resolve();
      }, 0);
    });
    await Promise.all([checking, timer]);
    expect(order[0]).toBe("timer");
    expect(taskOf(service, id).commitCheck?.pending).not.toBe(true);
    expect(taskOf(service, id).submission?.check?.verified).toBe(true);
  });
});

describe("任务中心：机器自动通过判定（纯判定，先不接入）", () => {
  function task(extra: Record<string, unknown> = {}) {
    return {
      repoPath: root,
      writeScope: ["src/login"],
      memoryRepoPath: "记忆仓库",
      ...extra,
    };
  }
  function check(extra: Record<string, unknown> = {}) {
    return {
      verified: true,
      reason: "",
      files: [{ path: "src/login/a.ts", status: "M" }],
      ...extra,
    };
  }
  const submission = { changedFiles: ["src/login/a.ts"] };

  it("核不了（verified 为假）不算，哪怕没报别的错", () => {
    const result = machineEligible(
      task(),
      submission,
      check({ verified: false, files: [] }),
    );
    expect(result.ok).toBe(false);
    expect(result.reason).toContain("核不了");
  });

  it("写范围或提交改动文件碰 apps/ui/ 都不算", () => {
    const byScope = machineEligible(
      task({ writeScope: ["apps/ui"] }),
      submission,
      check(),
    );
    expect(byScope.ok).toBe(false);
    const byFile = machineEligible(
      task(),
      { changedFiles: ["apps/ui/TaskBoard.tsx"] },
      check({ files: [{ path: "apps/ui/TaskBoard.tsx", status: "M" }] }),
    );
    expect(byFile.ok).toBe(false);
  });

  it("写范围或提交改动文件碰注入的记忆仓库路径都不算", () => {
    const byScope = machineEligible(
      task({ writeScope: ["记忆仓库"] }),
      submission,
      check(),
    );
    expect(byScope.ok).toBe(false);
    const byFile = machineEligible(
      task(),
      { changedFiles: ["记忆仓库/通用记忆.md"] },
      check({ files: [{ path: "记忆仓库/通用记忆.md", status: "M" }] }),
    );
    expect(byFile.ok).toBe(false);
  });

  it("提交里有删除的文件不算", () => {
    const result = machineEligible(
      task(),
      submission,
      check({ files: [{ path: "src/login/a.ts", status: "D" }] }),
    );
    expect(result.ok).toBe(false);
    expect(result.reason).toContain("删除");
  });

  it("核真过了、写范围和改动都不碰禁区、没有删除：可以自动通过", () => {
    const result = machineEligible(task(), submission, check());
    expect(result).toEqual({ ok: true, reason: "" });
  });

  it("记忆仓库路径从参数注入、不写死：换一条路径后原路径不再算禁区", () => {
    const result = machineEligible(
      task({ memoryRepoPath: "另一个记忆仓库" }),
      { changedFiles: ["记忆仓库/通用记忆.md"] },
      check({ files: [{ path: "记忆仓库/通用记忆.md", status: "M" }] }),
    );
    expect(result.ok).toBe(true);
  });
});
