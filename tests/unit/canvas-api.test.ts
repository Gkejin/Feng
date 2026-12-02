import { describe, expect, it, vi } from "vitest";
import {
  ask,
  canvasOf,
  errorText,
  replyOf,
  summariesOf,
  type Reply,
  type StoredCanvas,
} from "../../plugins/canvas/client/ui/api";
import type { PluginHost } from "../../apps/ui/src/host/define";

const targetFiles = [
  "apps/ui/src/host/contracts/slots.ts",
  "apps/ui/src/host/define.ts",
  "apps/ui/src/host/kit/icons.tsx",
  "apps/ui/src/host/react.tsx",
  "apps/ui/src/App.tsx",
  "apps/ui/src/components/plugin-page/PluginPage.tsx",
  "plugins/canvas/client/ui/index.ts",
  "plugins/canvas/client/ui/api.ts",
  "plugins/canvas/client/ui/CanvasPage.tsx",
  "plugins/canvas/client/ui/TextNode.tsx",
  "apps/ui/src/components/plugin-page/plugin-page.css",
  "plugins/canvas/client/ui/canvas.css",
  "tests/unit/canvas-api.test.ts",
];

function fakeHost(
  backendCommand: (payload: Record<string, unknown>) => Promise<unknown> = () =>
    Promise.resolve({}),
) {
  let listener: ((event: Record<string, unknown>) => void) | undefined;
  const command = vi.fn(backendCommand);
  const logError = vi.fn();
  const host = {
    pluginId: "canvas",
    events: {
      on: vi.fn(
        (_type: string, fn: (event: Record<string, unknown>) => void) => {
          listener = fn;
          return () => {
            if (listener === fn) listener = undefined;
          };
        },
      ),
    },
    backend: { command },
    log: { error: logError },
  } as unknown as PluginHost;
  return {
    host,
    command,
    logError,
    emit: (event: Record<string, unknown>): void => listener?.(event),
    getRequestId: (): string =>
      String(command.mock.calls[0]?.[0]?.["requestId"]),
  };
}

describe("canvas api 纯函数", () => {
  it("errorText 把已知码翻成人话，未知码原样带出", () => {
    expect(errorText("unknown-op")).toBe("画布后端还不认这个操作，更新后再试");
    expect(errorText("timeout")).toBe("画布后端一直没回话");
    expect(errorText("invalid-name")).toBe(
      "名字不能有斜杠、冒号这类符号，也不能超过 60 个字",
    );
    expect(errorText("exists")).toBe("已经有同名的画布了，换个名字");
    expect(errorText("not-found")).toBe("这个画布找不到了，可能被移走或删掉了");
    expect(errorText("bad-file")).toBe("画布文件坏了，读不出来");
    expect(errorText("")).toBe("原因不明");
    expect(errorText("E_CUSTOM")).toBe("E_CUSTOM");
  });

  it("replyOf 只认同一 requestId 的回执，认 state 包一层和不包两层", () => {
    expect(replyOf(null, "r1")).toBeNull();
    expect(replyOf([], "r1")).toBeNull();
    expect(replyOf({ requestId: "r2", ok: true }, "r1")).toBeNull();
    expect(replyOf({ requestId: "r1", ok: true, value: 7 }, "r1")).toEqual({
      ok: true,
      fields: { requestId: "r1", ok: true, value: 7 },
    });
    expect(
      replyOf({ state: { requestId: "r1", ok: true, value: 7 } }, "r1"),
    ).toEqual({
      ok: true,
      fields: { requestId: "r1", ok: true, value: 7 },
    });
    expect(
      replyOf({ requestId: "r1", ok: false, error: "not-found" }, "r1"),
    ).toEqual({
      ok: false,
      error: "这个画布找不到了，可能被移走或删掉了",
    });
    expect(replyOf({ state: { requestId: "r1", ok: false } }, "r1")).toEqual({
      ok: false,
      error: "原因不明",
    });
    expect(
      replyOf({ state: { requestId: "r1", ok: false, error: 5 } }, "r1"),
    ).toEqual({
      ok: false,
      error: "原因不明",
    });
  });

  it("summariesOf 丢掉坏项，缺 updatedAt 补 0", () => {
    expect(summariesOf(null)).toEqual([]);
    expect(summariesOf({})).toEqual([]);
    expect(
      summariesOf([
        null,
        42,
        { name: "" },
        { name: 5 },
        { name: "a", updatedAt: 123 },
        { name: "b", updatedAt: Number.NaN },
        { name: "c", updatedAt: "x" },
      ]),
    ).toEqual([
      { name: "a", updatedAt: 123 },
      { name: "b", updatedAt: 0 },
      { name: "c", updatedAt: 0 },
    ]);
  });

  it("canvasOf 只留合法 text 节点，并丢掉连到不存在节点的边", () => {
    const empty: StoredCanvas = { nodes: [], edges: [] };
    expect(canvasOf(null)).toEqual(empty);
    expect(canvasOf([])).toEqual(empty);
    expect(canvasOf({ nodes: {}, edges: {} })).toEqual(empty);
    const raw = {
      nodes: [
        null,
        {
          id: "n1",
          type: "image",
          position: { x: 1, y: 2 },
          data: { text: "x" },
        },
        { type: "text", position: { x: 1, y: 2 }, data: { text: "x" } },
        {
          id: "nan",
          type: "text",
          position: { x: Number.NaN, y: 2 },
          data: { text: "x" },
        },
        {
          id: "bad-y",
          type: "text",
          position: { x: 1, y: "2" },
          data: { text: "x" },
        },
        { id: "n1", type: "text", position: { x: 1, y: 2 }, data: null },
        {
          id: "n2",
          type: "text",
          position: { x: 3, y: 4 },
          data: { width: 8, height: 9 },
        },
      ],
      edges: [
        null,
        { id: "e0", source: "n1" },
        { id: "e1", source: 1, target: "n2" },
        { id: "e2", source: "n1", target: "missing" },
        { id: "e3", source: "n1", target: "n2" },
      ],
    };
    expect(canvasOf(raw)).toEqual({
      nodes: [
        {
          id: "n1",
          type: "text",
          position: { x: 1, y: 2 },
          data: { text: "" },
        },
        {
          id: "n2",
          type: "text",
          position: { x: 3, y: 4 },
          data: { text: "", width: 8, height: 9 },
        },
      ],
      edges: [{ id: "e3", source: "n1", target: "n2" }],
    });
    expect(
      canvasOf({
        nodes: [
          {
            id: "w",
            type: "text",
            position: { x: 0, y: 0 },
            data: { width: Number.NaN, height: Number.NaN },
          },
        ],
      }),
    ).toEqual({
      nodes: [
        { id: "w", type: "text", position: { x: 0, y: 0 }, data: { text: "" } },
      ],
      edges: [],
    });
  });
});

describe("canvas api ask", () => {
  it("收到同一 requestId 的回执就 resolve，并在完成后退订", async () => {
    const fake = fakeHost();
    const pending = ask(fake.host, "list", { name: "a" });
    const requestId = fake.getRequestId();
    expect(requestId).toMatch(/^canvas-/);
    expect(fake.command).toHaveBeenCalledWith({
      name: "a",
      op: "list",
      requestId,
    });
    fake.emit({ requestId: "other-" + requestId, ok: true });
    fake.emit({ state: { requestId, ok: true, items: [] } });
    await expect(pending).resolves.toEqual({
      ok: true,
      fields: { requestId, ok: true, items: [] },
    });
    expect(
      (fake.host.events.on as unknown as { mock: { results: unknown[] } }).mock
        .results[0]?.value,
    ).toBeInstanceOf(Function);
  });

  it("backend.command 拒绝时回 ok:false 并写日志", async () => {
    const fake = fakeHost(() => Promise.reject(new Error("offline")));
    await expect(ask(fake.host, "save", { name: "n" })).resolves.toEqual({
      ok: false,
      error: "画布后端没连上",
    });
    expect(fake.logError).toHaveBeenCalledWith(
      "画布命令 save 没发出去",
      expect.any(Error),
    );
  });

  it("15 秒内没有回执就超时，且超时错误经过 errorText", async () => {
    vi.useFakeTimers();
    try {
      const fake = fakeHost();
      const pending = ask(fake.host, "load");
      const replyPromise: Promise<Reply> = pending;
      await vi.advanceTimersByTimeAsync(14999);
      let settled = false;
      void replyPromise.then(() => {
        settled = true;
      });
      await Promise.resolve();
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await expect(replyPromise).resolves.toEqual({
        ok: false,
        error: "画布后端一直没回话",
      });
    } finally {
      vi.useRealTimers();
    }
  });
});
