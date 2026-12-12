/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return */
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  MEMORY_STATE_EVENT,
  parseMemoryCommandPayload,
  parseMemoryStateEvent,
} from "../../packages/contracts/src/index";
import { createPluginCapabilities } from "../../apps/base/src/kernel/capabilities";
import { MEMORY_STORE_SERVICE } from "../../packages/store/src/index";

const { default: applyMemoryPlugin } =
  await import("../../plugins/memory/server/index.mjs");

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

interface Harness {
  readonly root: string;
  readonly repo: string;
  readonly target: string;
  command(payload: Record<string, unknown>): Promise<Record<string, any>>;
}

async function harness(initial: string): Promise<Harness> {
  const root = mkdtempSync(join(tmpdir(), "memory-file-history-"));
  dirs.push(root);
  const repo = join(root, "记忆仓库");
  const pluginData = join(root, "插件数据");
  mkdirSync(repo, { recursive: true });
  mkdirSync(pluginData, { recursive: true });
  const rules = join(repo, "规则.md");
  const target = join(repo, "项目.md");
  writeFileSync(rules, "# 规则\n", "utf8");
  writeFileSync(target, initial, "utf8");
  writeFileSync(join(root, "越界.md"), "外面的文件", "utf8");

  const values: Record<string, unknown> = { "memory.rulesPath": rules };
  const states: Record<string, any>[] = [];
  let listener: ((payload: Record<string, unknown>) => void) | undefined;
  await applyMemoryPlugin(
    {
      [MEMORY_STORE_SERVICE]: {
        list: () => [],
        changes: () => [],
        listDeleted: () => [],
        write: () => ({ ok: true }),
      },
      fs: createPluginCapabilities("memory", {
        pluginDir: fileURLToPath(
          new URL("../../plugins/memory/", import.meta.url),
        ),
        dataDir: pluginData,
      }).fs,
      "settings:service": { all: () => ({ values }) },
      on: (
        _type: string,
        handler: (payload: Record<string, unknown>) => void,
      ) => {
        listener = handler;
        return () => undefined;
      },
      effect: (register: () => () => void) => register(),
      emit: (_type: string, payload: { state: Record<string, unknown> }) => {
        states.push(payload.state);
      },
    },
    { dataDir: pluginData },
  );
  return {
    root,
    repo,
    target,
    async command(payload) {
      const requestId = `unit-${states.length + 1}`;
      listener!({ ...payload, requestId });
      for (let index = 0; index < 1_000; index += 1) {
        const state = states.find((item) => item["requestId"] === requestId);
        if (state !== undefined) return state;
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      throw new Error("没收到命令回包");
    },
  };
}

async function write(
  h: Harness,
  content: string,
): Promise<Record<string, any>> {
  const opened = await h.command({ op: "readProjectFile", path: h.target });
  const result = await h.command({
    op: "writeProjectFile",
    path: h.target,
    content,
    documentVersion: opened["document"].version,
  });
  expect(result["code"], String(result["error"] ?? "")).toBeUndefined();
  return result;
}

describe("记忆页文件旧版", () => {
  it("保存两次后 fileHistory 有两版，正文是每次写之前的内容", async () => {
    const h = await harness("原始正文\n");
    await write(h, "第一次改\n");
    await write(h, "第二次改\n");

    const history = await h.command({ op: "fileHistory", path: h.target });
    expect(history["code"], String(history["error"] ?? "")).toBeUndefined();
    const versions = history["fileVersions"] as Record<string, any>[];
    expect(versions.map((version) => version["versionId"])).toEqual([
      "v2",
      "v1",
    ]);
    expect(versions[0]).toMatchObject({
      path: h.target,
      chars: 5,
      lines: 1,
      excerpt: "第一次改\n",
    });

    const latest = await h.command({
      op: "fileVersion",
      path: h.target,
      versionId: versions[0]!["versionId"],
    });
    expect(latest["versionText"]).toBe("第一次改\n");
    const oldest = await h.command({
      op: "fileVersion",
      path: h.target,
      versionId: versions[1]!["versionId"],
    });
    expect(oldest["versionText"]).toBe("原始正文\n");
  });

  it("清空后 restoreFileVersion 找回原文，写回前的空内容不存档", async () => {
    const h = await harness("原文\n");
    await write(h, "中间版本\n");
    await write(h, "");
    expect(readFileSync(h.target, "utf8")).toBe("");

    const current = await h.command({ op: "readProjectFile", path: h.target });
    const restored = await h.command({
      op: "restoreFileVersion",
      path: h.target,
      versionId: "v1",
      documentVersion: current["document"].version,
    });
    expect(restored["code"], String(restored["error"] ?? "")).toBeUndefined();
    expect(readFileSync(h.target, "utf8")).toBe("原文\n");

    const history = await h.command({ op: "fileHistory", path: h.target });
    expect(history["fileVersions"]).toHaveLength(2);
    const texts = [];
    for (const version of history["fileVersions"] as Record<string, any>[]) {
      const opened = await h.command({
        op: "fileVersion",
        path: h.target,
        versionId: version["versionId"],
      });
      texts.push([version["versionId"], opened["versionText"]]);
    }
    expect(texts).toEqual([
      ["v2", "中间版本\n"],
      ["v1", "原文\n"],
    ]);
    expect(texts.map((item) => item[1])).not.toContain("");
  });

  it("存满 21 版只留最近 20 版，最旧一版没了", async () => {
    const h = await harness("第 0 版\n");
    for (let index = 1; index <= 21; index += 1) {
      await write(h, `第 ${index} 版\n`);
    }
    const history = await h.command({ op: "fileHistory", path: h.target });
    const versions = history["fileVersions"] as Record<string, any>[];
    expect(versions).toHaveLength(20);
    expect(versions[0]!["versionId"]).toBe("v21");
    expect(versions.at(-1)!["versionId"]).toBe("v2");
    const oldest = await h.command({
      op: "fileVersion",
      path: h.target,
      versionId: "v1",
    });
    expect(oldest["code"]).toBe("memory-file-version-missing");
  });

  it("restoreFileVersion 带过时的 documentVersion 报版本冲突，文件不变", async () => {
    const h = await harness("原文\n");
    await write(h, "改后\n");
    const opened = await h.command({ op: "readProjectFile", path: h.target });
    const stale = opened["document"].version;
    await write(h, "再改一次\n");

    const result = await h.command({
      op: "restoreFileVersion",
      path: h.target,
      versionId: "v1",
      documentVersion: stale,
    });
    expect(result["code"]).toBe("memory-file-version-conflict");
    expect(readFileSync(h.target, "utf8")).toBe("再改一次\n");
    const history = await h.command({ op: "fileHistory", path: h.target });
    expect(history["fileVersions"]).toHaveLength(2);
  });

  it("记忆文件夹外的路径被拒", async () => {
    const h = await harness("原文\n");
    await write(h, "改后\n");
    const outside = join(h.root, "越界.md");
    for (const op of [
      "fileHistory",
      "fileVersion",
      "restoreFileVersion",
    ] as const) {
      const result = await h.command({ op, path: outside, versionId: "v1" });
      expect(result["code"]).toBe("memory-project-path-outside");
      expect(result["fileVersions"]).toBeUndefined();
      expect(result["versionText"]).toBeUndefined();
    }
  });

  it("undoHistory 里有 kind: file 的文件条目", async () => {
    const h = await harness("原文\n");
    await write(h, "改后\n");
    const result = await h.command({ op: "undoHistory" });
    const fileItem = (result["undoHistory"] as Record<string, any>[]).find(
      (item) => item["kind"] === "file",
    );
    expect(fileItem!).toMatchObject({
      kind: "file",
      path: h.target,
      versionId: "v1",
      excerpt: "原文\n",
    });
    expect(typeof fileItem!["createdAt"]).toBe("number");
  });

  it("契约解析留住 versionId 和 fileVersions", () => {
    expect(
      parseMemoryCommandPayload({
        op: "fileVersion",
        path: "x.md",
        versionId: "v7",
        documentVersion: "abc",
      }),
    ).toMatchObject({
      op: "fileVersion",
      path: "x.md",
      versionId: "v7",
      documentVersion: "abc",
    });

    const fileVersion = {
      versionId: "v7",
      path: "x.md",
      createdAt: 1,
      lines: 2,
      chars: 3,
      excerpt: "正文",
    };
    const parsed = parseMemoryStateEvent({
      type: MEMORY_STATE_EVENT,
      pluginId: "memory",
      state: {
        op: "fileHistory",
        blocks: [],
        changes: [],
        fileVersions: [fileVersion],
        versionText: "完整正文",
        historyError: "旧版存档失败",
      },
    });
    expect(parsed?.state.fileVersions).toEqual([fileVersion]);
    expect(parsed?.state.versionText).toBe("完整正文");
    expect(parsed?.state.historyError).toBe("旧版存档失败");
    const withFileUndo = parseMemoryStateEvent({
      type: MEMORY_STATE_EVENT,
      pluginId: "memory",
      state: {
        op: "undoHistory",
        blocks: [],
        changes: [],
        undoHistory: [
          {
            kind: "file",
            path: "x.md",
            versionId: "v7",
            createdAt: 1,
            excerpt: "正文",
          },
        ],
      },
    });
    expect(withFileUndo?.state.undoHistory).toEqual([
      {
        kind: "file",
        path: "x.md",
        versionId: "v7",
        createdAt: 1,
        excerpt: "正文",
      },
    ]);
  });
});
