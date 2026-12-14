/**
 * 设计稿 / 界面自查截图器。
 *
 * 用项目自带的 Electron 开一个隐藏窗口渲染本地 HTML，等渲染稳定后截 PNG，
 * 同时把「加载失败、页面报错、可见文字太少、整页纯色」这类明显异常打印出来，
 * 有异常就以非零退出码结束，方便人和机器都能判断这份稿子到底渲染出来没有。
 *
 * 用法见 docs/模块/design-shot.md；命令入口是根 package.json 的「设计稿截图」。
 */
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, resolve } from 'node:path';
import { app, BrowserWindow } from 'electron';

const DEFAULT_WIDTH = 1280;
const DEFAULT_HEIGHT = 800;
const MAX_SIDE = 10000;
/** 可见文字少于这个字数就判异常：空白页正是 0 字，正常设计稿远多于此。 */
const MIN_VISIBLE_TEXT = 8;
/** 字体就绪后再等这一段，让样式与首帧动画落到稳定态。 */
const SETTLE_MS = 400;
const FONTS_TIMEOUT_MS = 2000;
const HARD_TIMEOUT_MS = 30000;
const USAGE_LINE = '用法：npx pnpm 设计稿截图 <html 路径> <png 路径> [宽] [高]（默认 1280×800）';

interface Options {
  readonly html: string;
  readonly png: string;
  readonly width: number;
  readonly height: number;
}

interface PageMetrics {
  readonly textLength: number;
  readonly visibleElements: number;
  readonly title: string;
}

class UsageError extends Error {}

// 固定 1 倍缩放：否则 Windows 的 125%/150% 显示缩放会把 1280×800 截成 1600×1000，
// 同一份稿子在不同机器上尺寸不一致，没法比对。必须在模块顶层同步设置——
// 实测放进 whenReady 之后再设就晚了，缩放已经按系统值生效。
app.commandLine.appendSwitch('force-device-scale-factor', '1');

const problems: string[] = [];
const warnings: string[] = [];
const report: string[] = [];

function delay(ms: number): Promise<void> {
  return new Promise((resolvePromise) => {
    setTimeout(resolvePromise, ms);
  });
}

/**
 * 报告攒起来一次性写，并等写回调落地再退进程。
 * Windows 上 stdout 接管道是异步的，边写边退会把最后几行截掉（实测过）。
 */
async function flush(): Promise<void> {
  const text = `${report.join('\n')}\n`;
  await new Promise<void>((resolvePromise) => {
    process.stdout.write(text, () => {
      resolvePromise();
    });
  });
}

function parseArgs(argv: readonly string[]): Options {
  const args = argv[0] === '--' ? argv.slice(1) : [...argv];
  const [html, png, widthText, heightText] = args;
  if (html === undefined || png === undefined) {
    throw new UsageError('要给出 html 路径和 png 路径两个参数');
  }
  const width = widthText === undefined ? DEFAULT_WIDTH : Number(widthText);
  const height = heightText === undefined ? DEFAULT_HEIGHT : Number(heightText);
  if (!Number.isInteger(width) || width <= 0 || width > MAX_SIDE) {
    throw new UsageError(`宽必须是 1–${MAX_SIDE} 的整数，收到「${widthText ?? ''}」`);
  }
  if (!Number.isInteger(height) || height <= 0 || height > MAX_SIDE) {
    throw new UsageError(`高必须是 1–${MAX_SIDE} 的整数，收到「${heightText ?? ''}」`);
  }
  return { html, png, width, height };
}

function absolute(path: string): string {
  return isAbsolute(path) ? path : resolve(process.cwd(), path);
}

/** 在页面里量「看得见的文字」和「看得见的元素」，隐藏元素不算。 */
const PROBE = String.raw`(() => {
  const body = document.body;
  if (body === null) {
    return { textLength: 0, visibleElements: 0, title: document.title };
  }
  const text = body.innerText || '';
  let count = 0;
  for (const ch of text) {
    if (ch.trim() !== '') {
      count += 1;
    }
  }
  let visible = 0;
  for (const el of body.querySelectorAll('*')) {
    const rect = el.getBoundingClientRect();
    const style = window.getComputedStyle(el);
    if (
      rect.width > 0 &&
      rect.height > 0 &&
      style.display !== 'none' &&
      style.visibility !== 'hidden' &&
      Number(style.opacity) > 0
    ) {
      visible += 1;
    }
  }
  return { textLength: count, visibleElements: visible, title: document.title };
})()`;

function collectDiagnostics(window: BrowserWindow): void {
  const contents = window.webContents;
  contents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    // -3 是主动中止（例如跳转），不算失败。
    if (errorCode === -3) {
      return;
    }
    const scope = isMainFrame ? '主页面' : '子资源';
    problems.push(`${scope}加载失败：${errorDescription}（错误码 ${errorCode}）${validatedURL}`);
  });
  contents.on('render-process-gone', (_event, details) => {
    problems.push(`渲染进程退出：${details.reason}（退出码 ${details.exitCode}）`);
  });
  contents.on('console-message', (details) => {
    // Electron 自己在开发期喊的 CSP 警告说的是本工具的渲染器，不是被截的稿子，滤掉免噪声。
    if (details.message.startsWith('Electron Security Warning')) {
      return;
    }
    if (details.level === 'error') {
      problems.push(`页面报错：${details.message}（${details.sourceId}:${details.lineNumber}）`);
    } else if (details.level === 'warning') {
      warnings.push(`页面警告：${details.message}`);
    }
  });
}

/** 采样截图像素：只有一种颜色说明整页空白（文字在但没画出来也算）。 */
function countSampledColors(bitmap: Buffer, width: number, height: number): number {
  const colors = new Set<number>();
  const stepX = Math.max(1, Math.floor(width / 64));
  const stepY = Math.max(1, Math.floor(height / 64));
  for (let y = 0; y < height; y += stepY) {
    for (let x = 0; x < width; x += stepX) {
      const offset = (y * width + x) * 4;
      const blue = bitmap[offset] ?? 0;
      const green = bitmap[offset + 1] ?? 0;
      const red = bitmap[offset + 2] ?? 0;
      colors.add((red << 16) | (green << 8) | blue);
      if (colors.size > 1) {
        return colors.size;
      }
    }
  }
  return colors.size;
}

async function shoot(options: Options): Promise<number> {
  const htmlPath = absolute(options.html);
  const pngPath = absolute(options.png);
  try {
    await stat(htmlPath);
  } catch {
    report.push(`[异常] 找不到要渲染的 HTML：${htmlPath}`);
    await flush();
    return 2;
  }

  // 截图窗口默认隐藏、不弹到用户屏幕；与 e2e 沿用同一个开关，只有显式把
  // FENG_E2E_HIDDEN 设为 0 时才显示（调试渲染过程用）。paintWhenInitiallyHidden
  // 保证隐藏状态下照样出帧，capturePage 仍截得到内容。
  const showWindow = process.env['FENG_E2E_HIDDEN'] === '0';
  const window = new BrowserWindow({
    width: options.width,
    height: options.height,
    show: showWindow,
    paintWhenInitiallyHidden: true,
    useContentSize: true,
    backgroundColor: '#ffffff',
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  });
  window.webContents.setBackgroundThrottling(false);
  collectDiagnostics(window);

  try {
    try {
      await window.loadFile(htmlPath);
    } catch (error: unknown) {
      problems.push(`打开页面失败：${String(error)}`);
    }

    const contents = window.webContents;
    await Promise.race([
      contents.executeJavaScript('document.fonts.ready.then(() => true)'),
      delay(FONTS_TIMEOUT_MS),
    ]);
    await delay(SETTLE_MS);

    let metrics: PageMetrics = { textLength: 0, visibleElements: 0, title: '' };
    try {
      metrics = (await contents.executeJavaScript(PROBE)) as PageMetrics;
    } catch (error: unknown) {
      problems.push(`量页面可见内容失败：${String(error)}`);
    }

    const image = await contents.capturePage();
    const size = image.getSize();
    const png = image.toPNG();
    await mkdir(dirname(pngPath), { recursive: true });
    await writeFile(pngPath, png);
    report.push(`截图已存：${pngPath}（${size.width}×${size.height}，${png.byteLength} 字节）`);
    report.push(
      `页面可见文字 ${metrics.textLength} 字、可见元素 ${metrics.visibleElements} 个、标题「${metrics.title}」`,
    );

    if (metrics.textLength < MIN_VISIBLE_TEXT) {
      problems.push(`页面可见文字太少：${metrics.textLength} 字（少于 ${MIN_VISIBLE_TEXT} 字）`);
    }
    if (image.isEmpty()) {
      problems.push('截图是空图像');
    } else if (countSampledColors(image.toBitmap(), size.width, size.height) <= 1) {
      problems.push('整页只有一种颜色，疑似渲染成空白');
    }
  } finally {
    window.destroy();
  }

  for (const warning of warnings) {
    report.push(`[警告] ${warning}`);
  }
  for (const problem of problems) {
    report.push(`[异常] ${problem}`);
  }
  report.push(problems.length === 0 ? '结果：通过' : `结果：不通过（${problems.length} 项异常）`);
  await flush();
  return problems.length === 0 ? 0 : 1;
}

async function run(): Promise<number> {
  let options: Options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error: unknown) {
    if (error instanceof UsageError) {
      report.push(`[用法] ${error.message}`, USAGE_LINE);
      await flush();
      return 2;
    }
    throw error;
  }

  // 把 Electron 的用户数据目录指到临时目录，不碰宿主机上已有的应用配置。
  // 必须在 ready 之前覆盖，否则 Electron 已经按默认路径初始化了缓存。
  const scratch = await mkdtemp(resolve(tmpdir(), 'design-shot-'));
  app.setPath('userData', scratch);
  // 截完要 destroy 窗口，而 Electron 默认「窗口全关就退出应用」——那会在报告写出前
  // 把进程带走（实测过：PNG 有了、输出没了）。这里接管退出时机，由本工具自己 exit。
  app.on('window-all-closed', () => {
    // 故意什么都不做：退出时机交给 run() 末尾。
  });
  await app.whenReady();
  const watchdog = setTimeout(() => {
    process.stdout.write(`[异常] 超过 ${HARD_TIMEOUT_MS}ms 还没截完，强制结束\n`, () => {
      app.exit(1);
    });
  }, HARD_TIMEOUT_MS);

  try {
    return await shoot(options);
  } finally {
    clearTimeout(watchdog);
    await rm(scratch, { recursive: true, force: true }).catch(() => undefined);
  }
}

void run()
  .then((code) => {
    // 报告已在 flush 里等写回调落地，这里可以立刻退；app.exit 才传得出退出码，
    // process.exitCode + app.quit 实测会被 Electron 吞成 0。
    app.exit(code);
  })
  .catch((error: unknown) => {
    process.stdout.write(`[异常] 截图器自身出错：${String(error)}\n`, () => {
      app.exit(1);
    });
  });
