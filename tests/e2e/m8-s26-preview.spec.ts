// 覆盖：plugins/dispatch apps/ui/src/components/inbox apps/ui/src/components/preview apps/ui/src/components/status
import { spawn, type ChildProcess } from "node:child_process";
import { createServer, type Server } from "node:http";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  expect,
  test,
  type ElectronApplication,
  type Locator,
  type Page,
} from "@playwright/test";
import {
  launchApp,
  prepareShot,
  setTheme,
  SHOT_WIDTHS,
  shotFileName,
  THEMES,
  type Theme,
} from "./helpers/appWindow";

type PAWindow = Window & {
  fengApp: Window["fengApp"];
};

type ControlWindow = Window & {
  fengApp: {
    groupsCommand(payload: Record<string, unknown>): Promise<unknown>;
    acpCommand(payload: {
      op: string;
      payload?: Record<string, unknown>;
    }): Promise<unknown>;
  };
};

const FAKE = { id: "fake-member", label: "假成员（M5）" };

async function control(
  page: Page,
  which: "groupsCommand" | "acpCommand",
  op: string,
  payload: Record<string, unknown> = {},
): Promise<void> {
  await page.evaluate(
    async ({ which: name, op: action, payload: body }) => {
      const api = (window as unknown as ControlWindow).fengApp;
      await (name === "groupsCommand"
        ? api.groupsCommand({ op: action, ...body })
        : api.acpCommand({ op: action, payload: body }));
    },
    { which, op, payload },
  );
}

/** 64×64 的朱红底加一条白：截图和断言都看得出「图片真的渲出来了」，不是白屏。 */
const RED_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAAC9SURBVHhe7ZCxDQMBEIMyQib5/UfIVp/WBQucwBINnfn8vs9rpgAkTRSApIkCkDRRAJLL9dGnpQAkl+ujT0sBSC7XR5+WApBcro8+LQUguVwffVoKQHK5Pvq0FIDkcn30aSkAyeX66NNSAJLL9dGnpQAkl+ujT0sBSJooAEkTBSBpogAkTRSApIkCkDRRAJImCkDSRAFImigASRMFIGmiACRNFICkiQKQNFEAkiYKQNJEAUiaKABJE/IAz/sHzEiwiu/Pu5IAAAAASUVORK5CYII=",
  "base64",
);

interface Fixtures {
  readonly html: string;
  readonly png: string;
  readonly missing: string;
  readonly text: string;
  readonly locked: string;
  readonly lockScript: string;
}

/** 每次就跑在自己的输出目录里：用完 playwright 自己清，不往仓库里塞测试文件。 */
function fixtures(): Fixtures {
  const dir = test.info().outputPath("fixtures");
  mkdirSync(dir, { recursive: true });
  const html = join(dir, "示例 页面.html");
  writeFileSync(
    html,
    [
      '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>预览用页面</title>',
      '<link rel="stylesheet" href="style.css">',
      "</head><body><h1>预览里的网页</h1><p>这一行应当在预览窗格里看到。</p>",
      '<script>document.body.dataset.ready = String(typeof require) + "|" + String(typeof process);</script>',
      "</body></html>",
    ].join("\n"),
  );
  writeFileSync(
    join(dir, "style.css"),
    "body{margin:0;background:#c8102e;color:#fff;font:16px sans-serif;padding:24px}",
  );
  const png = join(dir, "红色.png");
  writeFileSync(png, RED_PNG);
  const text = join(dir, "说明.txt");
  writeFileSync(text, "这种文件不在预览范围");
  const locked = join(dir, "被占用的季度报告.html");
  writeFileSync(
    locked,
    '<!doctype html><meta charset="utf-8"><title>被占用</title>',
  );
  const lockScript = join(dir, "lock.ps1");
  // 真锁住这个文件：stat 看得到，主进程 readFile 会失败，走的才是「文件在但显示不了」。
  writeFileSync(
    lockScript,
    [
      "$stream = [System.IO.File]::Open($args[0], 'Open', 'Read', 'None')",
      "Write-Output 'LOCKED'",
      // 60 秒自动释放退出，测试没来得及收尾也不留后台进程
      "$task = [Console]::In.ReadLineAsync()",
      "$task.Wait(60000) | Out-Null",
      "$stream.Dispose()",
    ].join("\r\n"),
  );
  return {
    html,
    png,
    missing: join(dir, "不存在的项目报告.html"),
    text,
    locked,
    lockScript,
  };
}

/** 用 Chromium 自己生成一份两页 PDF，避免夹具 PDF 无效导致假绿。 */
async function pdfFixture(electronApp: ElectronApplication): Promise<string> {
  const dir = test.info().outputPath("pdf-fixture");
  mkdirSync(dir, { recursive: true });
  const pdf = join(dir, "两页说明.pdf");
  const encoded = await electronApp.evaluate(async ({ BrowserWindow }) => {
    const temp = new BrowserWindow({
      show: false,
      webPreferences: { offscreen: true },
    });
    await temp.loadURL(
      'data:text/html,<html><body><h1>第一页</h1><div style="page-break-after:always"></div><h1>第二页</h1></body></html>',
    );
    const buffer = await temp.webContents.printToPDF({ printBackground: true });
    temp.destroy();
    return buffer.toString("base64");
  });
  writeFileSync(pdf, Buffer.from(encoded, "base64"));
  return pdf;
}

/** 真锁住一个文件，让协议层读盘失败，覆盖「文件在但没加载出来」分支。 */
async function lockFile(file: string, script: string): Promise<ChildProcess> {
  const child = spawn("powershell", [
    "-NoProfile",
    "-NonInteractive",
    "-ExecutionPolicy",
    "Bypass",
    "-File",
    script,
    file,
  ]);
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("锁文件超时"));
    }, 10_000);
    child.stdout?.on("data", (chunk: Buffer) => {
      if (chunk.toString().includes("LOCKED")) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error("锁文件进程提前退出：" + String(code)));
    });
  });
  return child;
}

async function openPreview(page: Page, path: string): Promise<void> {
  await page.evaluate(async (target) => {
    await (window as unknown as PAWindow).fengApp.previewOpen({ path: target });
  }, path);
}

async function openPreviewUrl(page: Page, url: string): Promise<void> {
  await page.evaluate(async (target) => {
    await (window as unknown as PAWindow).fengApp.previewOpen({ url: target });
  }, url);
}

/** 从命令面板进填地址那一行：快捷键唤起、搜你想做的事、回车出输入框。 */
async function openAddressPrompt(page: Page): Promise<Locator> {
  await page.keyboard.press("Control+KeyK");
  const palette = page.getByTestId("command-palette");
  await expect(palette).toBeVisible();
  const search = palette.getByRole("combobox", { name: "搜你想做的事" });
  await search.fill("在预览里打开本机地址");
  const option = palette.getByRole("option", { name: /在预览里打开本机地址/ });
  await expect(option).toBeVisible();
  await option.click();
  const input = palette.getByRole("textbox", { name: "在预览里打开本机地址" });
  await expect(input).toBeFocused();
  return input;
}

async function openLocalAddress(page: Page, url: string): Promise<void> {
  const input = await openAddressPrompt(page);
  await input.fill(url);
  await input.press("Enter");
}

/** 给原生视图发一次主资源加载失败，覆盖「文件在但没加载出来」这支。 */
async function failPreviewLoad(
  electronApp: ElectronApplication,
): Promise<void> {
  await electronApp.evaluate(({ BrowserWindow }) => {
    const view = BrowserWindow.getAllWindows()[0]?.contentView
      .children[0] as unknown as
      | {
          webContents?: {
            getURL(): string;
            emit(event: string, ...args: unknown[]): void;
          };
        }
      | undefined;
    const contents = view?.webContents;
    if (contents === undefined) {
      throw new Error("预览视图还没建出来");
    }
    contents.emit(
      "did-fail-load",
      {},
      -6,
      "ERR_FILE_NOT_FOUND",
      contents.getURL(),
      true,
    );
  });
}

/** 本机测试服务：同 origin 换页、302 去外网、外链与外站 iframe。 */
async function localAppServer(
  frameUrl = "https://example.com/",
  redirectUrl = "http://127.0.0.1:9/",
  assetUrl?: string,
): Promise<{ server: Server; url: string }> {
  const server = createServer((request, response) => {
    if (request.url === "/redirect") {
      response.writeHead(302, { location: redirectUrl });
      response.end();
      return;
    }
    if (request.url === "/redirect-same") {
      response.writeHead(302, { location: "/page2" });
      response.end();
      return;
    }
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(
      request.url === "/page2"
        ? '<!doctype html><meta charset="utf-8"><body style="background:#234f2c;color:#fff"><h1>本机应用第二页</h1></body>'
        : '<!doctype html><meta charset="utf-8"><body style="background:#c8102e;color:#fff"><h1>本机应用</h1><a href="/page2">同应用第二页</a><a id="external-http" href="http://example.com/">外网</a><a id="external-blank" href="https://example.com/" target="_blank">新窗外网</a><iframe src="' +
            frameUrl +
            '"></iframe>' +
            (assetUrl === undefined
              ? ""
              : '<script src="' +
                assetUrl +
                'asset.js"></script><img id="external-asset" src="' +
                assetUrl +
                'pixel.png">') +
            "</body>",
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("本机测试服务没拿到端口");
  }
  return { server, url: `http://127.0.0.1:${address.port}/` };
}

/** 另一个 origin 的本机服务：脚本/图片应放行，iframe 子框架应拦。 */
async function localAssetServer(): Promise<{
  server: Server;
  url: string;
  frameHits: () => number;
}> {
  let frames = 0;
  const server = createServer((request, response) => {
    if (request.url === "/frame") {
      frames += 1;
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end("outside frame");
      return;
    }
    if (request.url === "/asset.js") {
      response.writeHead(200, {
        "content-type": "text/javascript; charset=utf-8",
      });
      response.end("window.externalAssetLoaded = true;");
      return;
    }
    response.writeHead(200, { "content-type": "image/png" });
    response.end(RED_PNG);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("本机资源服务没拿到端口");
  }
  return {
    server,
    url: `http://127.0.0.1:${address.port}/`,
    frameHits: () => frames,
  };
}

async function mockExternalBrowser(
  electronApp: ElectronApplication,
): Promise<void> {
  await electronApp.evaluate(({ shell }) => {
    const calls: string[] = [];
    (
      globalThis as unknown as { __previewExternalCalls?: string[] }
    ).__previewExternalCalls = calls;
    Object.defineProperty(shell, "openExternal", {
      configurable: true,
      value: (url: string) => {
        calls.push(url);
        return Promise.resolve();
      },
    });
    Object.defineProperty(shell, "openPath", {
      configurable: true,
      value: (path: string) => {
        calls.push(path);
        return Promise.resolve("");
      },
    });
    // 能直接执行的类型只在文件夹里显示：测试里也只记一笔，不真开资源管理器
    Object.defineProperty(shell, "showItemInFolder", {
      configurable: true,
      value: (path: string) => {
        calls.push("在文件夹中显示：" + path);
      },
    });
  });
}

/** 在原生预览视图里真点一下：普通外链走 will-navigate，不是脚本直接改地址。 */
async function clickInPreview(
  electronApp: ElectronApplication,
  selector: string,
): Promise<void> {
  const point = await electronApp.evaluate(
    async ({ BrowserWindow }, target) => {
      const win = BrowserWindow.getAllWindows()[0];
      const view = win?.contentView.children[0] as unknown as {
        webContents?: {
          focus(): void;
          executeJavaScript(code: string): Promise<{ x: number; y: number }>;
        };
      };
      const contents = view?.webContents;
      if (contents === undefined) {
        throw new Error("预览视图还没建出来");
      }
      contents.focus();
      return await contents.executeJavaScript(
        "(() => { const r = document.querySelector(" +
          JSON.stringify(target) +
          ").getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()",
      );
    },
    selector,
  );
  await electronApp.evaluate(({ BrowserWindow }, target) => {
    const win = BrowserWindow.getAllWindows()[0];
    const view = win?.contentView.children[0] as unknown as {
      webContents?: { sendInputEvent(event: unknown): void };
    };
    const contents = view?.webContents;
    if (contents === undefined) {
      throw new Error("预览视图还没建出来");
    }
    contents.sendInputEvent({ type: "mouseMove", ...target });
    contents.sendInputEvent({
      type: "mouseDown",
      ...target,
      button: "left",
      clickCount: 1,
    });
    contents.sendInputEvent({
      type: "mouseUp",
      ...target,
      button: "left",
      clickCount: 1,
    });
  }, point);
}

async function externalBrowserCalls(
  electronApp: ElectronApplication,
): Promise<string[]> {
  return await electronApp.evaluate(
    () =>
      (globalThis as unknown as { __previewExternalCalls?: string[] })
        .__previewExternalCalls ?? [],
  );
}

async function closeServer(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error === undefined ? resolve() : reject(error)));
  });
}

async function previewState(page: Page): Promise<Record<string, unknown>> {
  const view = await page.evaluate(
    async () => await (window as unknown as PAWindow).fengApp.previewState(),
  );
  return view as unknown as Record<string, unknown>;
}

interface ViewInfo {
  readonly count: number;
  readonly id: number | null;
  readonly visible: boolean;
  readonly url: string;
}

/** 原生视图的真身只在主进程里：实例数、id、显隐都从这里读。 */
async function viewInfo(electronApp: ElectronApplication): Promise<ViewInfo> {
  return await electronApp.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    const children = win === undefined ? [] : win.contentView.children;
    const view = children[0] as unknown as
      | {
          getVisible(): boolean;
          webContents?: { id: number; getURL(): string };
        }
      | undefined;
    return {
      count: children.length,
      id: view?.webContents?.id ?? null,
      visible: view?.getVisible() ?? false,
      url: view?.webContents?.getURL() ?? "",
    };
  });
}

/** 在预览视图自己的渲染进程里跑一句：拿它验隔离（拿不到宿主接口、跳不出去）。 */
async function inPreview<T>(
  electronApp: ElectronApplication,
  code: string,
): Promise<T> {
  return await electronApp.evaluate(async ({ BrowserWindow }, script) => {
    const win = BrowserWindow.getAllWindows()[0];
    const view = win?.contentView.children[0] as unknown as
      | {
          webContents?: {
            executeJavaScript(
              code: string,
              gesture?: boolean,
            ): Promise<unknown>;
          };
        }
      | undefined;
    const contents = view?.webContents;
    if (contents === undefined) {
      throw new Error("预览视图还没建出来");
    }
    return (await contents.executeJavaScript(script, true)) as never;
  }, code);
}

test("S26 连开三个预览始终一个窗格一个原生视图，关了再开也不多出实例", async () => {
  const { electronApp, page } = await launchApp();
  const files = fixtures();
  try {
    await openPreview(page, files.html);
    await expect(page.locator('[data-kind="preview-pane"]')).toHaveAttribute(
      "data-status",
      "ready",
    );
    const first = await viewInfo(electronApp);

    await openPreview(page, files.png);
    await expect(page.locator('[data-kind="preview-pane"]')).toHaveAttribute(
      "data-status",
      "ready",
    );
    await openPreview(page, files.html);
    await expect(page.locator('[data-kind="preview-pane"]')).toHaveAttribute(
      "data-status",
      "ready",
    );
    const third = await viewInfo(electronApp);

    expect(first.count).toBe(1);
    expect(third.count).toBe(1);
    expect(third.id).toBe(first.id);
    expect(third.url).toContain("preview://local/");

    await page.evaluate(async () => {
      await (window as unknown as PAWindow).fengApp.previewHide();
    });
    await expect(page.locator('[data-kind="preview-pane"]')).toHaveCount(0);
    await openPreview(page, files.png);
    await expect(page.locator('[data-kind="preview-pane"]')).toHaveAttribute(
      "data-status",
      "ready",
    );
    const again = await viewInfo(electronApp);
    expect(again.count).toBe(1);
    expect(again.id).toBe(first.id);

    // 后端也记成一个实例：连开几次只有一个 instanceId，次数跟着涨。
    const previews = await electronApp.evaluate(
      () =>
        (
          globalThis as typeof globalThis & {
            __fengAppDebug?: {
              groupPreviews?: readonly {
                instanceId?: string;
                opens?: number;
              }[];
            };
          }
        ).__fengAppDebug?.groupPreviews ?? [],
    );
    const instances = new Set(previews.map((entry) => entry.instanceId));
    expect(instances.size).toBe(1);
    expect(previews.at(-1)?.opens).toBeGreaterThanOrEqual(4);
  } finally {
    await electronApp.close();
  }
});

test("S26 隔离：预览拿不到宿主接口和本机文件读写，也跳不出窗格", async () => {
  const { electronApp, page } = await launchApp();
  const files = fixtures();
  try {
    await openPreview(page, files.html);
    await expect(page.locator('[data-kind="preview-pane"]')).toHaveAttribute(
      "data-status",
      "ready",
    );

    const globals = await inPreview<string>(
      electronApp,
      '[typeof require, typeof process, typeof window.fengApp, typeof window.electron].join(",")',
    );
    expect(globals).toBe("undefined,undefined,undefined,undefined");

    // 网页里的脚本真的跑了，但拿不到 Node 与宿主能力。
    const ready = await inPreview<string>(
      electronApp,
      'document.body.dataset.ready ?? ""',
    );
    expect(ready).toBe("undefined|undefined");

    // 点到别的网站：窗格里不跳，地址还是预览自己的地址。
    const before = (await viewInfo(electronApp)).url;
    await inPreview(
      electronApp,
      "window.location.href = 'https://example.com/'",
    );
    await page.waitForTimeout(300);
    expect((await viewInfo(electronApp)).url).toBe(before);

    // 页面弹窗一律拦下：窗口数不变。
    const windows = await electronApp.evaluate(
      ({ BrowserWindow }) => BrowserWindow.getAllWindows().length,
    );
    const opened = await inPreview<string>(
      electronApp,
      "String(window.open('https://example.org/'))",
    );
    expect(opened).toBe("null");
    expect(
      await electronApp.evaluate(
        ({ BrowserWindow }) => BrowserWindow.getAllWindows().length,
      ),
    ).toBe(windows);

    // 预览里的页面读不到本机文件：file:// 与 app:// 都不通。
    const readFileBlocked = await inPreview<string>(
      electronApp,
      'fetch("file:///C:/Windows/win.ini").then(() => "ok").catch(() => "blocked")',
    );
    expect(readFileBlocked).toBe("blocked");

    // preview:// 只给当前这份 HTML 与它同目录的静态资源：拼别的绝对路径一律 403。
    const outside = await inPreview<string>(
      electronApp,
      'fetch("preview://local/C%3A/Windows/win.ini").then((r) => String(r.status)).catch(() => "blocked")',
    );
    expect(outside).toBe("403");
  } finally {
    await electronApp.close();
  }
});

test("S26 打不开：文件不在只留重试，头部默认程序置灰，1024 不留关闭预览", async () => {
  const { electronApp, page } = await launchApp();
  const files = fixtures();
  try {
    // 云端 runner 的屏幕只有 1024 宽，Electron 窗口会跟着缩；先固定成宽档，别让初始态直接落进浮层。
    await page.setViewportSize({ width: 1280, height: 800 });
    await openPreview(page, files.missing);
    const pane = page.locator('[data-kind="preview-pane"]');
    const failure = page.locator('[data-kind="preview-failure"]');
    await expect(failure.locator(".preview-failure-title")).toHaveText(
      "打不开这个文件",
    );
    // 文件不在：正文补一句为什么打不开，路径单独一行写全，不再截断
    await expect(failure).toContainText(
      "没能打开：找不到这个文件，可能被挪走、改名或删掉了",
    );
    const pathLine = failure.locator('[data-kind="preview-failure-path"]');
    await expect(pathLine).toHaveText("文件不在了：" + files.missing);
    const headerPath = pane.locator(".preview-path");
    await expect(headerPath).toHaveAttribute("title", files.missing);
    await expect(headerPath).toContainText("不存在的项目报告.html");
    expect(
      await headerPath.evaluate((element) => {
        const style = getComputedStyle(element);
        return `${style.whiteSpace}|${element.getClientRects().length}`;
      }),
    ).toBe("nowrap|1");
    // 报错不截断：长路径在任意处折行，宽度压到 1024 里也看得全
    expect(
      await pathLine.evaluate(
        (element) => getComputedStyle(element).overflowWrap,
      ),
    ).toBe("anywhere");
    await expect(failure.getByRole("button")).toHaveCount(1);
    await expect(failure.getByRole("button", { name: "重试" })).toBeVisible();
    // 文件不在时头部那颗按钮改说「找不到这个文件，打不开」，还是置灰的
    const headDefault = pane.locator(".preview-head").getByRole("button", {
      name: "找不到这个文件，打不开",
    });
    await expect(headDefault).toBeVisible();
    await expect(headDefault).toHaveAttribute("aria-disabled", "true");
    await expect(pane.getByRole("button", { name: "刷新" })).toBeVisible();
    await expect(pane.getByRole("button", { name: "关闭预览" })).toBeVisible();
    await expect(
      pane.getByRole("button", { name: "打开本机应用" }),
    ).toHaveCount(0);
    await headDefault.focus();
    await expect(headDefault).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(pane).toHaveAttribute("data-status", "failed");
    expect((await viewInfo(electronApp)).visible).toBe(false);
    const state = await previewState(page);
    expect(state["status"]).toBe("failed");

    await page.setViewportSize({ width: 1024, height: 800 });
    await expect(pane).toHaveAttribute("data-mode", "overlay");
    await expect(pane.getByRole("button", { name: "刷新" })).toBeVisible();
    await expect(headDefault).toBeVisible();
    await expect(pane.getByRole("button", { name: "回到对话" })).toBeVisible();
    await expect(pane.getByRole("button", { name: "关闭预览" })).toHaveCount(0);
  } finally {
    await electronApp.close();
  }
});

test("S26 不在预览范围：点路径交默认程序，窗格不开也不换内容", async () => {
  test.setTimeout(180_000);
  const { electronApp, page, dataDir } = await launchApp();
  const files = fixtures();
  const samplePath = "C:\\work\\note.txt";
  try {
    await mockExternalBrowser(electronApp);
    await expect(
      page.locator('.statusbar[data-connection="已连接"]'),
    ).toBeVisible();
    await control(page, "groupsCommand", "createGroup", {
      id: "g-s26-txt",
      name: "预览范围",
      members: [FAKE],
    });
    // 当前群已经是自动建的「主对话」，新建的群要切过去才看得到。
    await control(page, "groupsCommand", "switchGroup", {
      groupId: "g-s26-txt",
    });
    await expect(page.getByRole("heading", { name: "预览范围" })).toBeVisible();
    await control(page, "acpCommand", "start", {
      sessionId: "s26-txt-session",
      logFile: join(dataDir ?? "", "m6-fake-agent.log"),
    });
    const composer = page.getByRole("textbox", { name: "消息输入框" });
    await composer.fill("s26-preview-out-of-scope");
    await composer.press("Enter");
    await expect(composer).toHaveValue("");
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.getByRole("button", { name: "展开", exact: true }).click();
    const work = page.locator('[data-kind="work"]');
    await expect(work).toBeVisible();
    const toggle = work.locator(".work-toggle");
    if ((await toggle.getAttribute("aria-expanded")) !== "true") {
      await toggle.click();
    }
    await expect(work.locator(".step-head")).toContainText(["S26 范围外文件"]);
    const pathButton = work.locator(".evidence-path", { hasText: samplePath });

    // 不归预览管的类型：单击交默认程序（主进程 shell.openPath，这里换成只记一笔）
    await pathButton.click();
    await expect
      .poll(() => externalBrowserCalls(electronApp))
      .toEqual([samplePath]);
    await expect(page.locator('[data-kind="preview-pane"]')).toHaveCount(0);

    await openPreview(page, files.html);
    const pane = page.locator('[data-kind="preview-pane"]');
    await expect(pane).toHaveAttribute("data-status", "ready");
    const before = await pane.locator(".preview-path").getAttribute("title");
    await pathButton.click();
    await expect
      .poll(() => externalBrowserCalls(electronApp))
      .toEqual([samplePath, samplePath]);
    await expect(pane).toHaveAttribute("data-status", "ready");
    expect(await pane.locator(".preview-path").getAttribute("title")).toBe(
      before,
    );
    await expect(page.locator('[data-kind="preview-failure"]')).toHaveCount(0);

    // 右键出菜单：txt 不能预览，没有「在预览里看」；上下键在几项之间挪；「在文件夹中显示」交给系统
    await pathButton.click({ button: "right" });
    const menu = page.getByRole("menu", { name: samplePath });
    await expect(menu.getByRole("menuitem")).toHaveText([
      "打开",
      "在文件夹中显示",
      "复制位置",
    ]);
    await expect(menu.getByRole("menuitem", { name: "打开" })).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(
      menu.getByRole("menuitem", { name: "在文件夹中显示" }),
    ).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(menu).toHaveCount(0);
    await expect
      .poll(() => externalBrowserCalls(electronApp))
      .toEqual([samplePath, samplePath, "在文件夹中显示：" + samplePath]);
  } finally {
    await electronApp.close();
  }
});

test("S26 没加载出来：文件在但没读出内容，给重试和默认程序", async () => {
  const { electronApp, page } = await launchApp();
  const files = fixtures();
  let locker: ChildProcess | undefined;
  try {
    locker = await lockFile(files.locked, files.lockScript);
    await openPreview(page, files.locked);
    await failPreviewLoad(electronApp);
    const failure = page.locator('[data-kind="preview-failure"]');
    await expect(failure.locator(".preview-failure-title")).toHaveText(
      "打不开这个文件",
    );
    const reason = failure.locator(".preview-failure-message");
    await expect(failure).toContainText("没加载出来：");
    // 报错不截断：长原因自己折行，不省略
    expect(
      await reason.evaluate(
        (element) => getComputedStyle(element).overflowWrap,
      ),
    ).toBe("anywhere");
    await expect(failure.getByRole("button", { name: "重试" })).toBeVisible();
    await expect(
      failure.getByRole("button", { name: "改用系统默认程序打开" }),
    ).toBeVisible();
  } finally {
    locker?.kill();
    await electronApp.close();
  }
});

/**
 * 撤掉强制快照，原生视图回到原位。先把鼠标移出窗口：鼠标停在会悬停弹出的东西上也算一层浮层，
 * 快照就撤不掉。还撤不掉就把开着的浮层列进报错，好查是谁占着。
 */
async function releaseSnapshot(page: Page): Promise<void> {
  await page.mouse.move(-1, -1);
  await page.evaluate(() => {
    window.dispatchEvent(
      new CustomEvent("s26-preview-test", { detail: { snapshot: false } }),
    );
  });
  try {
    await expect(page.locator(".preview-snapshot")).toHaveCount(0, {
      timeout: 5_000,
    });
  } catch {
    const open = await page.evaluate(() =>
      [
        ...document.querySelectorAll(
          '[data-state="open"], [role="dialog"], [data-radix-popper-content-wrapper]',
        ),
      ]
        .map(
          (node) =>
            node.tagName +
            "." +
            String(node.className).slice(0, 60) +
            " " +
            (node.getAttribute("aria-label") ?? ""),
        )
        .join(" | "),
    );
    throw new Error(
      "快照撤不掉，开着的浮层：" + (open === "" ? "（DOM 里没有）" : open),
    );
  }
}

/** 预览开着就点头部的「关闭预览」（中档是「回到对话」），等窗格收走。 */
async function closePreviewPane(page: Page): Promise<void> {
  const pane = page.locator('[data-kind="preview-pane"]');
  if ((await pane.count()) === 0) {
    return;
  }
  await pane.getByRole("button", { name: /^(关闭预览|回到对话)$/ }).click();
  await expect(pane).toHaveCount(0);
}

/** 等预览页自己加载完、再画两帧：刚报 ready 就截，会截到只画了标题的半成品。 */
async function previewPainted(electronApp: ElectronApplication): Promise<void> {
  try {
    await inPreview(
      electronApp,
      `new Promise((resolve) => {
        const done = () => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)));
        if (document.readyState === 'complete') done();
        else addEventListener('load', done, { once: true });
        setTimeout(() => resolve(false), 3000);
      })`,
    );
  } catch {
    // 打不开的那几种没有可画的页面：直接截。
  }
}

/**
 * 截图前把原生视图换成它自己那张快照：界面截图截不到原生层，快照就是它的样子。
 * 每次都先撤再截，保证是当下这一屏；截回来的宽高比要和占位格一致，对不上（截到换尺寸前的旧画面）就重截。
 */
async function showSnapshot(
  page: Page,
  electronApp?: ElectronApplication,
): Promise<void> {
  const image = page.locator(".preview-snapshot");
  for (let attempt = 0; attempt < 5; attempt += 1) {
    await releaseSnapshot(page);
    if (electronApp !== undefined) {
      await previewPainted(electronApp);
    }
    await page.evaluate(() => {
      window.dispatchEvent(
        new CustomEvent("s26-preview-test", { detail: { snapshot: true } }),
      );
    });
    try {
      await expect(image).toBeVisible({ timeout: 1_500 });
      await expect
        .poll(async () => await image.getAttribute("src"), { timeout: 1_500 })
        .toContain("data:image/png");
      const fits = await image.evaluate(async (node) => {
        if (
          !(node instanceof HTMLImageElement) ||
          (node.getAttribute("src") ?? "").length < 1000
        ) {
          return false;
        }
        try {
          await node.decode();
        } catch {
          return false;
        }
        const box = node.parentElement?.getBoundingClientRect();
        if (
          box === undefined ||
          box.width === 0 ||
          box.height === 0 ||
          node.naturalHeight === 0
        ) {
          return false;
        }
        const want = box.width / box.height;
        return (
          Math.abs(node.naturalWidth / node.naturalHeight - want) / want < 0.02
        );
      });
      if (fits) {
        return;
      }
    } catch {
      // 快照还没合成好：下一轮重新截。
    }
    await page.waitForTimeout(300);
  }
  throw new Error("预览快照没能解码，或宽高比和占位格对不上");
}

/** 等两帧再截：切主题、换视口之后合成器还没画完就截会得到全黑的一张。 */
async function settle(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    });
  });
  await page.waitForTimeout(200);
}

/**
 * 一张图三件事：切主题定宽度、把原生视图换成它自己的快照（界面截图截不到原生层）、截下来。
 * 截完把快照撤掉，原生视图回到原位，下一张照常点。
 */
/** 只负责拍下来：等两帧，碰上全黑的（PNG 压得只有几 KB）等一下重拍，最多三次。 */
async function saveShot(
  page: Page,
  theme: Theme,
  width: number,
  subject: string,
): Promise<void> {
  await settle(page);
  const dir = test.info().outputPath("截图");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, shotFileName(subject, theme, width));
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const buffer = await page.screenshot({ path: file });
    if (buffer.length > 8000) {
      break;
    }
    await settle(page);
    await page.waitForTimeout(400);
  }
}

async function shot(
  electronApp: ElectronApplication,
  page: Page,
  theme: Theme,
  width: number,
  subject: string,
  withSnapshot = true,
): Promise<void> {
  await prepareShot({ electronApp, page, theme, width });
  if (withSnapshot) {
    await showSnapshot(page, electronApp);
  }
  await saveShot(page, theme, width, subject);
  await page.evaluate(() => {
    window.dispatchEvent(
      new CustomEvent("s26-preview-test", { detail: { snapshot: false } }),
    );
  });
}

test("S26 截图：网页、图片、打不开浅深两色 1280 与 1024", async () => {
  test.setTimeout(300_000);
  const { electronApp, page } = await launchApp();
  const files = fixtures();
  try {
    // 隐藏窗口不合成画面，原生视图截不到自己的样子；把窗口设成全透明再显示，人看不见，
    // 合成照常走（截图用，跑完随应用一起关掉）。
    await electronApp.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0];
      if (win !== undefined) {
        win.setOpacity(0);
        win.showInactive();
      }
    });
    await page.waitForTimeout(800);
    for (const theme of THEMES) {
      for (const width of SHOT_WIDTHS) {
        await openPreview(page, files.html);
        await expect(
          page.locator('[data-kind="preview-pane"]'),
        ).toHaveAttribute("data-status", "ready");
        await shot(electronApp, page, theme, width, "预览-网页");

        await openPreview(page, files.png);
        await expect(
          page.locator('[data-kind="preview-pane"]'),
        ).toHaveAttribute("data-status", "ready");
        await shot(electronApp, page, theme, width, "预览-图片");

        await openPreview(page, files.missing);
        await expect(page.locator(".preview-failure-title")).toHaveText(
          "打不开这个文件",
        );
        // 打不开时原生视图本来就藏着，正文全是界面画的，直接截。
        await shot(electronApp, page, theme, width, "预览-打不开", false);
      }
    }
  } finally {
    await electronApp.close();
  }
});

test("S26 截图：文件不在、没加载出来，浅深两色 1280 与 1024", async () => {
  test.setTimeout(300_000);
  const { electronApp, page } = await launchApp();
  const files = fixtures();
  let locker: ChildProcess | undefined;
  try {
    locker = await lockFile(files.locked, files.lockScript);
    for (const theme of THEMES) {
      for (const width of SHOT_WIDTHS) {
        await prepareShot({ electronApp, page, theme, width });
        await openPreview(page, files.missing);
        await expect(page.locator(".preview-failure-title")).toHaveText(
          "打不开这个文件",
        );
        await expect(
          page.locator('[data-kind="preview-failure-path"]'),
        ).toContainText("文件不在了：");
        // 头部的路径截短了；报错区的路径故意写全，不再截断
        await expect(page.locator(".preview-path")).not.toContainText(
          "m8-s26-preview",
        );
        await expect(
          page.locator('[data-kind="preview-failure-path"]'),
        ).toContainText("不存在的项目报告.html");
        await saveShot(page, theme, width, "预览-文件不在");

        await openPreview(page, files.locked);
        await failPreviewLoad(electronApp);
        await expect(page.locator(".preview-failure-title")).toHaveText(
          "打不开这个文件",
        );
        await expect(
          page.locator('[data-kind="preview-failure"]'),
        ).toContainText("没加载出来：");
        await saveShot(page, theme, width, "预览-没加载出来");
      }
    }
  } finally {
    locker?.kill();
    await electronApp.close();
  }
});

test("S26 自测：按钮都有可读名字、焦点留在界面、正文对比度过 4.5", async () => {
  const { electronApp, page } = await launchApp();
  const files = fixtures();
  try {
    await openPreview(page, files.html);
    await expect(page.locator('[data-kind="preview-pane"]')).toHaveAttribute(
      "data-status",
      "ready",
    );

    const names = await page.$$eval(
      '[data-kind="preview-pane"] button',
      (nodes) =>
        nodes.map((node) =>
          (node.getAttribute("aria-label") ?? node.textContent ?? "").trim(),
        ),
    );
    expect(names.length).toBeGreaterThan(0);
    for (const name of names) {
      expect(name).not.toBe("");
    }

    // 打开预览不抢焦点：原生视图没拿到键盘，焦点还在界面里。
    const focus = await electronApp.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0];
      const view = win?.contentView.children[0] as unknown as
        { webContents?: { isFocused(): boolean } } | undefined;
      return { view: view?.webContents?.isFocused() ?? false };
    });
    expect(focus.view).toBe(false);

    await openPreview(page, files.missing);
    await expect(page.locator(".preview-failure-title")).toHaveText(
      "打不开这个文件",
    );

    interface Probe {
      readonly label: string;
      readonly ratio: number;
      readonly threshold: number;
    }

    for (const theme of THEMES) {
      await setTheme(page, theme);
      await page.waitForTimeout(300);
      const ratios = await page.evaluate(() => {
        const parse = (value: string): number[] => {
          const parts = (value.match(/-?[\d.]+/g) ?? ["0", "0", "0"])
            .slice(0, 3)
            .map(Number);
          if (!value.startsWith("oklab(")) {
            return value.startsWith("color(srgb")
              ? parts.map((part) => part * 255)
              : parts;
          }
          const light =
            (parts[0] ?? 0) +
            0.3963377774 * (parts[1] ?? 0) +
            0.2158037573 * (parts[2] ?? 0);
          const medium =
            (parts[0] ?? 0) -
            0.1055613458 * (parts[1] ?? 0) -
            0.0638541728 * (parts[2] ?? 0);
          const small =
            (parts[0] ?? 0) -
            0.0894841775 * (parts[1] ?? 0) -
            1.291485548 * (parts[2] ?? 0);
          const l = light ** 3;
          const m = medium ** 3;
          const s = small ** 3;
          return [
            4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
            -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
            -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
          ].map((channel) => {
            const value = Math.min(1, Math.max(0, channel));
            const gamma =
              value <= 0.0031308
                ? value * 12.92
                : 1.055 * value ** (1 / 2.4) - 0.055;
            return Math.round(gamma * 255);
          });
        };
        const luminance = (rgb: number[]): number => {
          const channel = (value: number): number => {
            const unit = value / 255;
            return unit <= 0.03928
              ? unit / 12.92
              : Math.pow((unit + 0.055) / 1.055, 2.4);
          };
          return (
            0.2126 * channel(rgb[0] ?? 0) +
            0.7152 * channel(rgb[1] ?? 0) +
            0.0722 * channel(rgb[2] ?? 0)
          );
        };
        const ratioOf = (
          selector: string,
          background = ".preview-body",
        ): number => {
          const node = document.querySelector(selector);
          if (node === null) {
            return 0;
          }
          const style = getComputedStyle(node);
          const backdrop = getComputedStyle(
            document.querySelector(background)!,
          );
          const a = luminance(parse(style.color));
          const b = luminance(parse(backdrop.backgroundColor));
          const lighter = Math.max(a, b);
          const darker = Math.min(a, b);
          return Math.round(((lighter + 0.05) / (darker + 0.05)) * 100) / 100;
        };
        return {
          name: ratioOf(".preview-name"),
          path: ratioOf(".preview-path"),
          failureTitle: ratioOf(".preview-failure-title"),
          failureMessage: ratioOf(".preview-failure-message"),
          disabledIcon: ratioOf(
            '[data-kind="preview-default-open"]',
            ".preview-pane",
          ),
        };
      });
      console.log("CONTRAST", theme, JSON.stringify(ratios));
      const probes: Probe[] = [
        { label: "名字", ratio: ratios.name, threshold: 4.5 },
        { label: "路径", ratio: ratios.path, threshold: 4.5 },
        { label: "打不开标题", ratio: ratios.failureTitle, threshold: 4.5 },
        { label: "打不开原因", ratio: ratios.failureMessage, threshold: 4.5 },
        {
          label: "置灰的默认程序图标",
          ratio: ratios.disabledIcon,
          threshold: 3,
        },
      ];
      for (const probe of probes) {
        expect(probe.ratio, probe.label + " 对比度").toBeGreaterThanOrEqual(
          probe.threshold,
        );
      }
    }
  } finally {
    await electronApp.close();
  }
});

/** 通知里造一条没看过的：浮层里得有内容，截图才看得出压的是真东西。 */
async function injectInboxItem(page: Page, id: string): Promise<void> {
  await page.evaluate((key) => {
    window.dispatchEvent(
      new CustomEvent("s25-test-event", {
        detail: {
          type: "groups/state",
          payload: {
            state: {
              groups: [{ id: "g-preview", name: "预览群" }],
              availableMembers: [],
              inbox: [
                {
                  id: key,
                  sessionId: "s-preview",
                  groupId: "g-preview",
                  memberId: "fake-member",
                  kind: "waiting_reply",
                  reason: "waiting_approval",
                  message: "等批准：改两处样式",
                  at: Date.now(),
                },
              ],
            },
          },
        },
      }),
    );
  }, id);
}

/** 通知浮层与预览窗格真的叠在一起：不叠就不算「压住」，截图也白拍。 */
async function overlapArea(page: Page): Promise<number> {
  return await page.evaluate(() => {
    const read = (
      selector: string,
    ): { x: number; y: number; w: number; h: number } | null => {
      const node = document.querySelector(selector);
      if (node === null) {
        return null;
      }
      const rect = node.getBoundingClientRect();
      return { x: rect.x, y: rect.y, w: rect.width, h: rect.height };
    };
    const popover = read('[data-kind="inbox-popover"]');
    const pane = read('[data-kind="preview-pane"]');
    if (popover === null || pane === null) {
      return 0;
    }
    const width =
      Math.min(popover.x + popover.w, pane.x + pane.w) -
      Math.max(popover.x, pane.x);
    const height =
      Math.min(popover.y + popover.h, pane.y + pane.h) -
      Math.max(popover.y, pane.y);
    return width > 0 && height > 0 ? Math.round(width * height) : 0;
  });
}

test("S26 浮层压到预览：开通知时原生视图让位，关掉就回来", async () => {
  const { electronApp, page } = await launchApp();
  const files = fixtures();
  try {
    await openPreview(page, files.html);
    await expect(page.locator('[data-kind="preview-pane"]')).toHaveAttribute(
      "data-status",
      "ready",
    );
    expect((await viewInfo(electronApp)).visible).toBe(true);

    await injectInboxItem(page, "i-preview-1");
    await page.locator('[data-kind="inbox-trigger"]').click();
    await expect(page.locator('[data-kind="inbox-popover"]')).toBeVisible();
    await expect(page.locator('[data-kind="inbox-item"]')).toHaveCount(1);
    // 先确认浮层与预览真的叠着，再说让位。
    expect(await overlapArea(page)).toBeGreaterThan(20000);
    // 原生视图是独立一层，永远画在界面上层：它不让位，通知就被盖住。
    await expect
      .poll(async () => (await viewInfo(electronApp)).visible)
      .toBe(false);

    await page.keyboard.press("Escape");
    await expect(page.locator('[data-kind="inbox-popover"]')).toHaveCount(0);
    await expect
      .poll(async () => (await viewInfo(electronApp)).visible)
      .toBe(true);
    // 关掉浮层后还是那个实例，没重建。
    expect((await viewInfo(electronApp)).count).toBe(1);
  } finally {
    await electronApp.close();
  }
});

test("S26 截图：浮层压在预览上，浅深两色 1280 与 1024", async () => {
  test.setTimeout(300_000);
  const { electronApp, page } = await launchApp();
  const files = fixtures();
  try {
    // 隐藏窗口不合成画面，原生视图截不到自己的样子：窗口设成全透明再显示，人看不见、合成照常。
    await electronApp.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0];
      if (win !== undefined) {
        win.setOpacity(0);
        win.showInactive();
      }
    });
    await page.waitForTimeout(800);
    for (const theme of THEMES) {
      for (const width of SHOT_WIDTHS) {
        await prepareShot({ electronApp, page, theme, width });
        await openPreview(page, files.html);
        await expect(
          page.locator('[data-kind="preview-pane"]'),
        ).toHaveAttribute("data-status", "ready");
        await injectInboxItem(page, "i-shot-" + theme + width);
        await page.locator('[data-kind="inbox-trigger"]').click();
        await expect(page.locator('[data-kind="inbox-popover"]')).toBeVisible();
        // 浮层一开就该自动换成快照：占位格里有预览最后那一屏，浮层画在它上面。
        await expect(page.locator(".preview-snapshot")).toBeVisible();
        // 1280 宽要求浮层和预览大面积交叠；1024 浮层只剩窄条，云端原生视图边界更紧，只要求确实叠上。
        expect(await overlapArea(page)).toBeGreaterThan(
          width >= 1280 ? 20000 : 0,
        );
        await expect
          .poll(async () => (await viewInfo(electronApp)).visible)
          .toBe(false);
        await saveShot(page, theme, width, "预览-浮层");
        await page.keyboard.press("Escape");
        await expect(page.locator('[data-kind="inbox-popover"]')).toHaveCount(
          0,
        );
      }
    }
  } finally {
    await electronApp.close();
  }
});

test("S26 最近列表只用键盘：方向键选第二项、回车打开，Esc 关掉焦点回到按钮", async () => {
  const { electronApp, page } = await launchApp();
  const files = fixtures();
  try {
    // 先开 png 再开 html：列表第一项是最新的 html，第二项是 png。
    await openPreview(page, files.png);
    await expect(page.locator('[data-kind="preview-pane"]')).toHaveAttribute(
      "data-status",
      "ready",
    );
    await openPreview(page, files.html);
    await expect(page.locator('[data-kind="preview-pane"]')).toHaveAttribute(
      "data-status",
      "ready",
    );

    const toggle = page.locator('[data-kind="preview-recents"]');
    await expect(toggle).toBeVisible();
    await toggle.focus();

    // 从这儿起只用键盘。
    await page.keyboard.press("Enter");
    const list = page.locator('[data-kind="preview-recent-list"]');
    await expect(list).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(
      page.locator('[data-kind="preview-recent-item"]').first(),
    ).toBeFocused();

    await page.keyboard.press("ArrowDown");
    const second = page.locator('[data-kind="preview-recent-item"]').nth(1);
    await expect(second).toBeFocused();
    await expect(second).toHaveAttribute("data-path", files.png);

    await page.keyboard.press("Enter");
    await expect(list).toHaveCount(0);
    await expect(page.locator('[data-kind="preview-pane"]')).toHaveAttribute(
      "data-status",
      "ready",
    );
    const state = await previewState(page);
    const source = state["source"] as { path?: string } | null;
    expect(source?.path).toBe(files.png);
    // 关掉列表后焦点回到开它的那个按钮，不在列表里丢掉。
    await expect(toggle).toBeFocused();

    // Esc 关也一样：再开、Esc、列表没了、焦点还在按钮上。
    await page.keyboard.press("Enter");
    await expect(list).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(list).toHaveCount(0);
    await expect(toggle).toBeFocused();

    // Shift+Tab 把焦点挪回开列表按钮后，Esc 仍要收列表。
    await page.keyboard.press("Enter");
    await expect(list).toBeVisible();
    await page.keyboard.press("Shift+Tab");
    await expect(toggle).toBeFocused();
    await expect(list).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(list).toHaveCount(0);
    await expect(toggle).toBeFocused();

    // 第一项再按 ArrowUp 要绕到末项。
    await page.keyboard.press("Enter");
    await expect(list).toBeVisible();
    await expect(
      page.locator('[data-kind="preview-recent-item"]').first(),
    ).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(
      page.locator('[data-kind="preview-recent-item"]').last(),
    ).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(list).toHaveCount(0);
  } finally {
    await electronApp.close();
  }
});

test("S26 PDF：同一个视图里翻到第 2 页并能缩放", async () => {
  const { electronApp, page } = await launchApp();
  const files = fixtures();
  const pdf = await pdfFixture(electronApp);
  try {
    await openPreview(page, files.html);
    await expect(page.locator('[data-kind="preview-pane"]')).toHaveAttribute(
      "data-status",
      "ready",
    );
    const before = await viewInfo(electronApp);

    await openPreview(page, pdf);
    await expect(page.locator('[data-kind="preview-pane"]')).toHaveAttribute(
      "data-status",
      "ready",
    );
    expect((await viewInfo(electronApp)).count).toBe(1);
    expect((await viewInfo(electronApp)).id).toBe(before.id);
    expect((await viewInfo(electronApp)).url).toContain("preview://local/");

    await page.evaluate(async () => {
      await (window as unknown as PAWindow).fengApp.previewPdfPage?.(2);
    });
    const second = await viewInfo(electronApp);
    expect(second.url).toContain("#page=2");
    expect(second.count).toBe(1);
    expect(second.id).toBe(before.id);
    expect(second.visible).toBe(true);
    await expect(page.locator('[data-kind="preview-pane"]')).toHaveAttribute(
      "data-status",
      "ready",
    );

    await page.evaluate(async () => {
      await (window as unknown as PAWindow).fengApp.previewPdfZoom?.(1.5);
    });
    const zoom = await electronApp.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0];
      const view = win?.contentView.children[0] as unknown as
        | {
            webContents?: { getZoomFactor(): number };
          }
        | undefined;
      return view?.webContents?.getZoomFactor() ?? 1;
    });
    expect(zoom).toBeCloseTo(1.5, 2);

    // 同一视图换回网页，PDF 的 1.5 倍必须复位，不能把网页撑大。
    await openPreview(page, files.html);
    await expect(page.locator('[data-kind="preview-pane"]')).toHaveAttribute(
      "data-status",
      "ready",
    );
    const resetZoom = await electronApp.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0];
      const view = win?.contentView.children[0] as unknown as
        { webContents?: { getZoomFactor(): number } } | undefined;
      return view?.webContents?.getZoomFactor() ?? 1;
    });
    expect(resetZoom).toBe(1);
  } finally {
    await electronApp.close();
  }
});

test("S26 截图：PDF 第 2 页，浅深两色 1280 与 1024", async () => {
  test.skip(
    process.env["CI"] === "true",
    "GitHub runner 没有 Chromium PDF 查看器，PDF 预览只在本机核",
  );
  test.setTimeout(300_000);
  const { electronApp, page } = await launchApp();
  const pdf = await pdfFixture(electronApp);
  try {
    await electronApp.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0];
      if (win !== undefined) {
        win.setOpacity(0);
        win.showInactive();
      }
    });
    await page.waitForTimeout(800);
    for (const theme of THEMES) {
      for (const width of SHOT_WIDTHS) {
        await prepareShot({ electronApp, page, theme, width });
        await openPreview(page, pdf);
        await expect(
          page.locator('[data-kind="preview-pane"]'),
        ).toHaveAttribute("data-status", "ready");
        await page.evaluate(async () => {
          await (window as unknown as PAWindow).fengApp.previewPdfPage?.(2);
        });
        await expect
          .poll(async () => (await viewInfo(electronApp)).url)
          .toContain("#page=2");
        await expect(
          page.locator('[data-kind="preview-pane"]'),
        ).toHaveAttribute("data-status", "ready");
        expect((await viewInfo(electronApp)).visible).toBe(true);
        await showSnapshot(page, electronApp);
        await saveShot(page, theme, width, "预览-PDF-第2页");
      }
    }
  } finally {
    await electronApp.close();
  }
});

test("S26 本机应用：填地址进同一个预览，四类来源轮换仍一个实例", async () => {
  const { electronApp, page } = await launchApp();
  await page.setViewportSize({ width: 1280, height: 800 });
  const files = fixtures();
  const pdf = await pdfFixture(electronApp);
  const app = await localAppServer();
  try {
    await openPreview(page, files.html);
    await expect(page.locator('[data-kind="preview-pane"]')).toHaveAttribute(
      "data-status",
      "ready",
    );
    const first = await viewInfo(electronApp);

    await openLocalAddress(page, app.url);
    await expect(page.locator('[data-kind="preview-pane"]')).toHaveAttribute(
      "data-status",
      "ready",
    );
    // 面板关上后原生视图要真露出来，不能一直藏在快照后面（窗格挂上和面板关上在同一次提交里）
    await expect
      .poll(async () => (await viewInfo(electronApp)).visible)
      .toBe(true);
    await expect(page.locator(".preview-snapshot")).toHaveCount(0);
    const actions = page.locator('[data-kind="preview-pane"] .preview-actions');
    await expect(actions.getByRole("button")).toHaveCount(3);
    await expect(
      actions.getByRole("button", { name: "打开本机应用" }),
    ).toHaveCount(0);
    expect((await viewInfo(electronApp)).url).toBe(app.url);
    expect((await viewInfo(electronApp)).id).toBe(first.id);

    await openPreview(page, files.png);
    await expect(page.locator('[data-kind="preview-pane"]')).toHaveAttribute(
      "data-status",
      "ready",
    );
    await openPreview(page, pdf);
    await expect(page.locator('[data-kind="preview-pane"]')).toHaveAttribute(
      "data-status",
      "ready",
    );
    await openPreviewUrl(page, app.url);
    await expect(page.locator('[data-kind="preview-pane"]')).toHaveAttribute(
      "data-status",
      "ready",
    );
    const last = await viewInfo(electronApp);
    expect(last.count).toBe(1);
    expect(last.id).toBe(first.id);
    expect(last.url).toBe(app.url);

    // 应用内同 origin 跳转放行，外链仍由系统浏览器处理，不替换预览内容。
    await inPreview(
      electronApp,
      "document.querySelector('a[href=\"/page2\"]').click()",
    );
    await expect
      .poll(async () => (await viewInfo(electronApp)).url)
      .toBe(app.url + "page2");
    await inPreview(
      electronApp,
      "window.location.href = 'https://example.com/'",
    );
    await page.waitForTimeout(200);
    expect((await viewInfo(electronApp)).url).toBe(app.url + "page2");
  } finally {
    await closeServer(app.server);
    await electronApp.close();
  }
});

test("S26 本机应用：外网地址在填地址那一行挡下，预览不开", async () => {
  const { electronApp, page } = await launchApp();
  try {
    const input = await openAddressPrompt(page);
    const palette = page.getByTestId("command-palette");
    const alert = palette.getByRole("alert");
    await input.fill("https://example.com/");
    await input.press("Enter");
    await expect(alert).toHaveText("只能预览本机地址（localhost、127.0.0.1）");
    await expect(input).toBeFocused();
    await expect(input).toHaveAttribute("aria-invalid", "true");
    await expect(page.locator('[data-kind="preview-pane"]')).toHaveCount(0);
    expect((await viewInfo(electronApp)).count).toBe(0);
    expect((await viewInfo(electronApp)).url).toBe("");

    // 改了输入红字就收起；不像地址的说格式不对，同样不开预览
    await input.fill("不是地址");
    await expect(alert).toHaveCount(0);
    await input.press("Enter");
    await expect(alert).toHaveText("这个地址格式不对");
    await expect(page.locator('[data-kind="preview-pane"]')).toHaveCount(0);
    expect((await viewInfo(electronApp)).count).toBe(0);

    // 填写这一步 Esc 只退回命令列表、焦点回搜索框；再按一次才关面板
    await page.keyboard.press("Escape");
    await expect(palette).toBeVisible();
    await expect(
      palette.getByRole("combobox", { name: "搜你想做的事" }),
    ).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(palette).toHaveCount(0);
  } finally {
    await electronApp.close();
  }
});

test("S26 截图：本机应用与被挡下，浅深两色 1280 与 1024", async () => {
  test.setTimeout(300_000);
  const { electronApp, page } = await launchApp();
  const app = await localAppServer();
  try {
    await electronApp.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0];
      if (win !== undefined) {
        win.setOpacity(0);
        win.showInactive();
      }
    });
    await page.waitForTimeout(800);
    for (const theme of THEMES) {
      for (const width of SHOT_WIDTHS) {
        // 每一档从同一个起点拍：预览关着、没有强制快照，四张命令面板图只差配色和宽度。
        await releaseSnapshot(page);
        await closePreviewPane(page);
        await prepareShot({ electronApp, page, theme, width });
        const address = await openAddressPrompt(page);
        await address.fill(app.url);
        await saveShot(page, theme, width, "命令面板-填本机地址");
        await address.press("Enter");
        await expect(
          page.locator('[data-kind="preview-pane"]'),
        ).toHaveAttribute("data-status", "ready");
        await expect(page.locator('[data-kind="preview-pane"]')).toContainText(
          new URL(app.url).host,
        );
        await showSnapshot(page, electronApp);
        await saveShot(page, theme, width, "预览-本机应用");

        // 被挡下：面板不关，输入框下面出那一句；预览还是刚才那页，不换源
        const blockedAddress = await openAddressPrompt(page);
        await blockedAddress.fill("https://example.com/");
        await blockedAddress.press("Enter");
        const palette = page.getByTestId("command-palette");
        await expect(palette.getByRole("alert")).toHaveText(
          "只能预览本机地址（localhost、127.0.0.1）",
        );
        await expect(
          page.locator('[data-kind="preview-pane"]'),
        ).not.toContainText("example.com");
        await saveShot(page, theme, width, "预览-地址被挡下");
        for (
          let press = 0;
          press < 3 && (await palette.count()) > 0;
          press += 1
        ) {
          await page.keyboard.press("Escape");
          await page.waitForTimeout(150);
        }
        await expect(palette).toHaveCount(0);
      }
    }
  } finally {
    await closeServer(app.server);
    await electronApp.close();
  }
});

test("S26 成员回复里的本机链接：单击进预览", async () => {
  const { electronApp, page } = await launchApp();
  const app = await localAppServer();
  try {
    await page.evaluate(
      async ({ id, name, url }) => {
        const api = (window as unknown as PAWindow).fengApp;
        await api.groupsCommand({ op: "createGroup", id, name });
        // 当前群已经是自动建的「主对话」，先切过去，下面的会话才建在「链接群」里。
        await api.groupsCommand({ op: "switchGroup", groupId: id });
        await api.groupsCommand({
          op: "createSession",
          id: "s-link",
          appTitle: "链接对话",
        });
        await api.groupsCommand({
          op: "message",
          id: "m-link",
          sessionId: "s-link",
          memberId: "fake-member",
          role: "member",
          text: "应用在这里：[本机应用](" + url + ")",
          at: Date.now(),
          seq: 1,
        });
      },
      { id: "g-link", name: "链接群", url: app.url },
    );
    const link = page.locator('[data-kind="local-app-link"]');
    await expect(link).toBeVisible();
    await link.click();
    await expect(page.locator('[data-kind="preview-pane"]')).toHaveAttribute(
      "data-status",
      "ready",
    );
    expect((await viewInfo(electronApp)).url).toBe(app.url);
  } finally {
    await closeServer(app.server);
    await electronApp.close();
  }
});

test("S26 预览藏起来再放回来，PDF 仍按段读", async () => {
  const { electronApp, page } = await launchApp();
  const pdf = await pdfFixture(electronApp);
  try {
    await openPreview(page, pdf);
    await expect(page.locator('[data-kind="preview-pane"]')).toHaveAttribute(
      "data-status",
      "ready",
    );
    const source = (await viewInfo(electronApp)).url.split("#")[0] ?? "";
    expect(source).toContain("preview://local/");

    await page.evaluate(() => {
      window.dispatchEvent(
        new CustomEvent("s26-preview-test", { detail: { snapshot: true } }),
      );
    });
    await expect
      .poll(async () => (await viewInfo(electronApp)).visible)
      .toBe(false);
    await page.evaluate(() => {
      window.dispatchEvent(
        new CustomEvent("s26-preview-test", { detail: { snapshot: false } }),
      );
    });
    await expect
      .poll(async () => (await viewInfo(electronApp)).visible)
      .toBe(true);

    // 放回来那一刻视图可能还在重新排版，脚本一时进不去；每回重新问一遍，问到为止。
    // 原来只问一次，硬盘忙时偶发拿到「脚本没跑成」（2026-11-28 待办里记的偶发失败）。
    const rangeRead =
      "fetch(" +
      JSON.stringify(source) +
      ", { headers: { Range: 'bytes=0-15' } }).then((r) => String(r.status)).catch((e) => 'error:' + String(e))";
    await expect
      .poll(
        () =>
          inPreview<string>(electronApp, rangeRead).catch(
            (error: unknown) => `脚本没跑成：${String(error)}`,
          ),
        { timeout: 20_000, message: "藏起再放回以后，PDF 按段读没回 206" },
      )
      .toBe("206");
  } finally {
    await electronApp.close();
  }
});

test("U26 P1：同源 302 能打开，外站 302 仍被拦", async () => {
  const { electronApp, page } = await launchApp();
  const same = await localAppServer();
  const outside = await localAssetServer();
  const app = await localAppServer(outside.url + "frame", outside.url);
  try {
    await openPreviewUrl(page, app.url);
    await expect(page.locator('[data-kind="preview-pane"]')).toHaveAttribute(
      "data-status",
      "ready",
    );
    await inPreview(electronApp, "window.location.href = '/redirect'");
    await expect(page.locator('[data-kind="preview-failure"]')).toContainText(
      "只能预览本机地址（localhost、127.0.0.1）",
    );
    const current = await viewInfo(electronApp);
    expect(current.url.startsWith(app.url)).toBe(true);
    expect(current.url).not.toContain(outside.url);

    await openPreviewUrl(page, same.url);
    await expect(page.locator('[data-kind="preview-pane"]')).toHaveAttribute(
      "data-status",
      "ready",
    );
    await inPreview(electronApp, "window.location.href = '/redirect-same'");
    await expect(page.locator('[data-kind="preview-pane"]')).toHaveAttribute(
      "data-status",
      "ready",
    );
    await expect
      .poll(async () => (await viewInfo(electronApp)).url)
      .toBe(same.url + "page2");
    expect(
      await inPreview<string>(
        electronApp,
        'document.querySelector("h1")?.textContent',
      ),
    ).toBe("本机应用第二页");
  } finally {
    await closeServer(same.server);
    await closeServer(app.server);
    await closeServer(outside.server);
    await electronApp.close();
  }
});

test("U26 P2：外链与新窗只交系统浏览器，http/https 都认", async () => {
  const { electronApp, page } = await launchApp();
  const app = await localAppServer();
  try {
    await mockExternalBrowser(electronApp);
    await openPreviewUrl(page, app.url);
    await expect(page.locator('[data-kind="preview-pane"]')).toHaveAttribute(
      "data-status",
      "ready",
    );
    await clickInPreview(electronApp, "#external-http");
    await expect
      .poll(async () => externalBrowserCalls(electronApp))
      .toContain("http://example.com/");
    await expect(page.locator('[data-kind="preview-pane"]')).toHaveAttribute(
      "data-status",
      "ready",
    );
    await clickInPreview(electronApp, "#external-blank");
    await inPreview(electronApp, "window.open('file:///C:/Windows/win.ini')");
    await inPreview(
      electronApp,
      "window.open('preview://local/C%3A/Windows/win.ini')",
    );
    await expect
      .poll(async () => externalBrowserCalls(electronApp))
      .toEqual(["http://example.com/", "https://example.com/"]);
    expect((await viewInfo(electronApp)).url).toBe(app.url);
  } finally {
    await closeServer(app.server);
    await electronApp.close();
  }
});

test("U26 P6：本机应用没连上时写地址和下一步，失败文案不露凭据", async () => {
  const { electronApp, page } = await launchApp();
  const app = await localAppServer();
  const url = app.url;
  await closeServer(app.server);
  try {
    await openPreviewUrl(page, url.replace("http://", "http://user:secret@"));
    const failure = page.locator('[data-kind="preview-failure"]');
    await expect(failure.locator(".preview-failure-title")).toHaveText(
      "打不开这个网页",
    );
    await expect(failure).toContainText(
      "没连上 " + url + "，确认应用在跑，再点重试",
    );
    await expect(failure).not.toContainText("secret");
    await expect(failure).not.toContainText("user:");
  } finally {
    await electronApp.close();
  }
});

test("U26 P7：同源换页后头部地址与刷新都跟着当前页", async () => {
  const { electronApp, page } = await launchApp();
  const app = await localAppServer();
  try {
    await openPreviewUrl(page, app.url);
    await expect(page.locator('[data-kind="preview-pane"]')).toHaveAttribute(
      "data-status",
      "ready",
    );
    await inPreview(
      electronApp,
      "document.querySelector('a[href=\"/page2\"]').click()",
    );
    await expect
      .poll(async () => (await viewInfo(electronApp)).url)
      .toBe(app.url + "page2");
    await expect(page.locator(".preview-path")).toHaveAttribute(
      "title",
      app.url + "page2",
    );
    const state = await previewState(page);
    expect((state["source"] as { path?: string }).path).toBe(app.url + "page2");
    await page.getByRole("button", { name: "刷新", exact: true }).click();
    await expect
      .poll(async () => (await viewInfo(electronApp)).url)
      .toBe(app.url + "page2");
  } finally {
    await closeServer(app.server);
    await electronApp.close();
  }
});

test("U26 P8：本机页拿不到桥和 preview://，外站脚本图片放行、iframe 拦", async () => {
  const { electronApp, page } = await launchApp();
  const assets = await localAssetServer();
  const app = await localAppServer(assets.url + "frame", undefined, assets.url);
  try {
    await openPreviewUrl(page, app.url);
    await expect(page.locator('[data-kind="preview-pane"]')).toHaveAttribute(
      "data-status",
      "ready",
    );
    expect(await inPreview<string>(electronApp, "typeof window.fengApp")).toBe(
      "undefined",
    );
    expect(
      await inPreview<string>(
        electronApp,
        'String("externalAssetLoaded" in window && window.externalAssetLoaded)',
      ),
    ).toBe("true");
    expect(
      await inPreview<string>(
        electronApp,
        'String(document.querySelector("#external-asset")?.naturalWidth)',
      ),
    ).toBe("64");
    expect(
      await inPreview<string>(
        electronApp,
        'fetch("preview://local/C%3A/Windows/win.ini").then((r) => String(r.status)).catch(() => "blocked")',
      ),
    ).not.toMatch(/^2\d\d$/);
    await inPreview(
      electronApp,
      'new Promise((resolve) => { const frame = document.createElement("iframe"); frame.src = "file:///C:/Windows/win.ini"; frame.onload = () => resolve("loaded"); frame.onerror = () => resolve("blocked"); document.body.append(frame); setTimeout(() => resolve("timeout"), 1000); })',
    );
    expect((await viewInfo(electronApp)).url).toBe(app.url);
    expect(assets.frameHits()).toBe(0);
  } finally {
    await closeServer(app.server);
    await closeServer(assets.server);
    await electronApp.close();
  }
});
