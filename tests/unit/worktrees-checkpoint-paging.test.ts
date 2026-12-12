// 覆盖：plugins/worktrees、packages/store
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  WORKTREES_COMMAND_EVENT,
  WORKTREES_STATE_EVENT,
  type WorktreeCheckpointItem,
  type WorktreeUndoItem,
} from "../../packages/contracts/src/index";
import {
  createWorktreeStore,
  openStore,
  type Store,
  type WorktreeUndoRecord,
} from "../../packages/store/src/index";
import { removeTempDirSync } from "./helpers/remove-temp-dir";

const { default: applyWorktreesPlugin, UNDO_PAGE_SIZE } =
  await import("../../plugins/worktrees/server/index.mjs");
const { CHECKPOINT_RECORD_MARKER } =
  await import("../../plugins/worktrees/undo.mjs");

const root = fileURLToPath(new URL("../../", import.meta.url));
const migrationsDir = join(root, "packages/store/migrations");
const temporaryDirs: string[] = [];
const openedStores: Store[] = [];

const controlledFs = {
  mkdir: (path: string) => {
    mkdirSync(path, { recursive: true });
    return Promise.resolve();
  },
  exists: (path: string) => Promise.resolve(existsSync(path)),
  remove: (path: string) => {
    rmSync(path, { recursive: true, force: true });
    return Promise.resolve();
  },
  realpath: (path: string) => Promise.resolve(realpathSync.native(path)),
  linkDirectory: (path: string, target: string) => {
    mkdirSync(dirname(path), { recursive: true });
    symlinkSync(
      target,
      path,
      process.platform === "win32" ? "junction" : "dir",
    );
    return Promise.resolve();
  },
};

// 这份用例不碰真 git：没有登记行，插件的启动对账什么也不会做。
const controlledExec = {
  run: () =>
    Promise.resolve({ code: 0, stdout: "", stderr: "", timedOut: false }),
};

afterEach(() => {
  for (const store of openedStores.splice(0)) {
    store.close();
  }
  for (const dir of temporaryDirs.splice(0)) {
    removeTempDirSync(dir);
  }
});

function makeStore() {
  const scratch = mkdtempSync(join(tmpdir(), "pa-cp-paging-"));
  temporaryDirs.push(scratch);
  const store = openStore(join(scratch, "settings.db"), migrationsDir);
  openedStores.push(store);
  return createWorktreeStore(store);
}

function makeDataDir() {
  const scratch = mkdtempSync(join(tmpdir(), "pa-cp-paging-data-"));
  temporaryDirs.push(scratch);
  const dataDir = join(scratch, "data");
  mkdirSync(dataDir, { recursive: true });
  return dataDir;
}

function sha(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function writeEntry(index: number, createdAt: number): WorktreeUndoRecord {
  const beforeText = `写入 ${index} 前`;
  const afterText = `写入 ${index} 后`;
  return {
    id: `w-${String(index).padStart(3, "0")}`,
    worktreeId: "wt-1",
    taskId: "t-write",
    memberId: "coder",
    path: join(tmpdir(), "pa-cp-paging-copy", `w-${index}.ts`),
    relativePath: `src/w-${index}.ts`,
    kind: "overwrite",
    risk: "danger",
    state: "available",
    reason: "",
    beforeText,
    afterText,
    beforeHash: sha(beforeText),
    afterHash: sha(afterText),
    createdAt,
    deadline: Date.now() + 60 * 60 * 1000,
    undoneAt: null,
  };
}

/** 恢复点：哨兵在 relative_path，元数据在 beforeText；taskId 传空串表示没挂任务。 */
function checkpointEntry(
  index: number,
  createdAt: number,
  taskId: string,
): WorktreeUndoRecord {
  const tree = sha(`恢复点 ${index} 的树`);
  return {
    ...writeEntry(index, createdAt),
    id: `c-${String(index).padStart(3, "0")}`,
    taskId,
    relativePath: CHECKPOINT_RECORD_MARKER,
    beforeText: JSON.stringify({
      tree,
      tool: "write",
      label: `恢复点 ${index}`,
    }),
    afterText: tree,
    beforeHash: null,
    afterHash: sha(tree),
    createdAt,
  };
}

// 250 个恢复点里两件任务：task A 最早那条在最旧 50（第二页），task B 最早那条在最新 200（第一页）。
const TASK_A = new Set([0, 100, 200, 249]);
const TASK_B = new Set([150, 180, 220]);
function taskOf(index: number): string {
  if (TASK_A.has(index)) return "t-A";
  if (TASK_B.has(index)) return "t-B";
  return "";
}

function seedCheckpoints(worktrees: ReturnType<typeof createWorktreeStore>) {
  for (let index = 0; index < 250; index += 1) {
    worktrees.insertUndo(checkpointEntry(index, 1000 + index, taskOf(index)));
  }
}

interface StateView {
  readonly op: string;
  readonly errors: readonly string[];
  readonly undoHistory: readonly WorktreeUndoItem[];
  readonly checkpoints?: readonly WorktreeCheckpointItem[];
  readonly checkpointTotal: number;
  readonly checkpointOffset: number;
}

async function makePluginHarness(
  worktrees: ReturnType<typeof createWorktreeStore>,
  dataDir: string,
) {
  const listeners = new Map<
    string,
    ((payload: unknown) => void | Promise<void>)[]
  >();
  const states: StateView[] = [];
  const ctx: Record<string, unknown> = {
    "worktrees:store": worktrees,
    fs: () => controlledFs,
  };
  ctx["on"] = (
    event: string,
    handler: (payload: unknown) => void | Promise<void>,
  ) => {
    const next = [...(listeners.get(event) ?? []), handler];
    listeners.set(event, next);
    return () =>
      listeners.set(
        event,
        next.filter((item) => item !== handler),
      );
  };
  ctx["emit"] = (event: string, payload: Record<string, unknown>) => {
    if (event === WORKTREES_STATE_EVENT) {
      states.push(payload["state"] as StateView);
    }
    for (const handler of [...(listeners.get(event) ?? [])]) {
      void handler(payload);
    }
  };
  ctx["effect"] = (run: () => void) => {
    run();
  };
  const resources = {
    dataDir,
    exec: controlledExec,
    file: {
      open: (path: string) =>
        Promise.resolve({
          write: (text: string) => {
            writeFileSync(path, text);
            return Promise.resolve();
          },
          dispose: () => undefined,
        }),
    },
  };
  await applyWorktreesPlugin(ctx, resources);
  return {
    lastState: () => {
      const state = states.at(-1);
      if (state === undefined) {
        throw new Error("插件没发出状态事件");
      }
      return state;
    },
    command: async (payload: Record<string, unknown>) => {
      for (const handler of [
        ...(listeners.get(WORKTREES_COMMAND_EVENT) ?? []),
      ]) {
        await handler(payload);
      }
    },
  };
}

describe("恢复点单独分页", () => {
  it("250 个恢复点加 300 条写入：第一页恰好 200 条新的在前、总数 250，第二页 50 条", async () => {
    const worktrees = makeStore();
    seedCheckpoints(worktrees);
    // 300 条写入记录比全部恢复点都新：旧做法取全表最新 200 条会把恢复点全挤掉。
    for (let index = 0; index < 300; index += 1) {
      worktrees.insertUndo(writeEntry(index, 10000 + index));
    }
    const harness = await makePluginHarness(worktrees, makeDataDir());

    await harness.command({ op: "state" });
    const first = harness.lastState();
    expect(first.checkpointTotal).toBe(250);
    expect(first.checkpointOffset).toBe(0);
    expect(first.errors).toEqual([]);
    expect(first.checkpoints).toHaveLength(UNDO_PAGE_SIZE);
    // 按时间新到旧：第一页最新那条是 c-249，最旧那条是 c-050；一条写入记录都不在里面。
    expect(first.checkpoints?.[0]?.id).toBe("c-249");
    expect(first.checkpoints?.[0]?.createdAt).toBeGreaterThan(
      first.checkpoints!.at(-1)!.createdAt,
    );
    expect(first.checkpoints?.some((item) => item.id === "c-000")).toBe(false);
    expect(first.undoHistory).toHaveLength(UNDO_PAGE_SIZE);

    await harness.command({
      op: "checkpointHistoryPage",
      offset: UNDO_PAGE_SIZE,
    });
    const second = harness.lastState();
    expect(second.op).toBe("checkpointHistoryPage");
    expect(second.errors).toEqual([]);
    expect(second.checkpointTotal).toBe(250);
    expect(second.checkpointOffset).toBe(200);
    expect(second.checkpoints).toHaveLength(50);
    expect(second.checkpoints?.map((item) => item.id)).toEqual(
      Array.from(
        { length: 50 },
        (_, index) => `c-${String(49 - index).padStart(3, "0")}`,
      ),
    );
  }, 90_000);

  it("每件任务最早那条标 firstOfTask，跨页也对；没有 taskId 的不标 true", async () => {
    const worktrees = makeStore();
    seedCheckpoints(worktrees);
    const harness = await makePluginHarness(worktrees, makeDataDir());

    await harness.command({ op: "state" });
    const first = harness.lastState();
    // task A 最早是 c-000（在第二页），task B 最早是 c-150（在第一页），所以第一页只有 c-150 为 true。
    expect(
      first.checkpoints
        ?.filter((item) => item.firstOfTask)
        .map((item) => item.id),
    ).toEqual(["c-150"]);
    expect(
      first.checkpoints?.find((item) => item.id === "c-200")?.firstOfTask,
    ).toBe(false);
    expect(
      first.checkpoints?.find((item) => item.id === "c-249")?.firstOfTask,
    ).toBe(false);

    await harness.command({
      op: "checkpointHistoryPage",
      offset: UNDO_PAGE_SIZE,
    });
    const second = harness.lastState();
    expect(
      second.checkpoints
        ?.filter((item) => item.firstOfTask)
        .map((item) => item.id),
    ).toEqual(["c-000"]);
    // 没挂任务的恢复点（c-001 等）两页都不标 true。
    expect(
      second.checkpoints?.find((item) => item.id === "c-001")?.firstOfTask,
    ).toBe(false);
    // 翻页不影响按 id 直接找恢复点：回到恢复点、预览那条路照旧能用。
    expect(worktrees.getUndo("c-000")?.relativePath).toBe(
      CHECKPOINT_RECORD_MARKER,
    );
  });
});
