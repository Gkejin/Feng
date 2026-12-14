import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// 不设上限时 vitest 按逻辑核数开进程（本机 16 核），同一台机器上两套测试并行就把处理器占满、过热停机。
// 默认 4 个 worker；要临时加压设 FENG_VITEST_MAX_WORKERS。
const DEFAULT_MAX_WORKERS = 4;
const maxWorkers =
  Number(process.env['FENG_VITEST_MAX_WORKERS'] ?? DEFAULT_MAX_WORKERS) || DEFAULT_MAX_WORKERS;

// 两份全量单测同时跑时不再抢仓库里的 coverage。默认按主进程 PID 写到系统临时目录，
// 跑完当场永久删（测试自己建的临时目录，不进回收站）；只有显式设这个环境变量时才写指定目录（例如 coverage）并保留报告。
const configuredCoverageDir = process.env['FENG_VITEST_COVERAGE_DIR']?.trim();
const explicitCoverageDir = configuredCoverageDir === '' ? undefined : configuredCoverageDir;
const coverageDir = explicitCoverageDir ?? join(tmpdir(), `feng-vitest-coverage-${process.pid}`);
if (!explicitCoverageDir) {
  process.once('exit', () => {
    rmSync(coverageDir, { recursive: true, force: true, maxRetries: 3 });
  });
}

export default defineConfig({
  resolve: {
    alias: {
      '@feng/contracts': fileURLToPath(
        new URL('../packages/contracts/src/index.ts', import.meta.url),
      ),
      '@feng/store': fileURLToPath(new URL('../packages/store/src/index.ts', import.meta.url)),
      '@host': fileURLToPath(new URL('../apps/ui/src/host/index.ts', import.meta.url)),
      // 插件的界面代码由界面那份打包，自己目录下没装 React；单测里照打包时一样，用界面装的那份。
      react: fileURLToPath(new URL('../apps/ui/node_modules/react', import.meta.url)),
    },
    dedupe: ['react', 'react-dom'],
  },
  test: {
    include: [
      'apps/**/*.test.ts',
      'packages/**/*.test.ts',
      'plugins/**/*.test.ts',
      // MCP 那几个桥是 .mjs（生产直接跑源码），单测也照原样写 .test.mjs。
      'plugins/**/*.test.mjs',
      // Gemini 扩展的浏览器脚本单测：假 DOM、假 chrome 接口自己写在测试里，单独点名收这几份，不放宽到整个插件目录。
      'plugins/gemini-bridge/extension/src/content.test.js',
      'plugins/gemini-bridge/extension/src/ai-mode-content.test.js',
      'plugins/gemini-bridge/extension/src/service-worker.test.js',
      'plugins/gemini-bridge/extension/src/page-scripts.test.js',
      'plugins/gemini-bridge/extension/src/attach.test.js',
      'tests/unit/**/*.test.ts',
    ],
    // 全局收尾：跑完对比 %TEMP% 下 pa- 目录，多出来的判失败（tests/unit/global-setup.ts）。
    globalSetup: ['./tests/unit/global-setup.ts'],
    clearMocks: true,
    maxWorkers,
    // 起子进程、读整仓的几份（m10-worktrees、e2e-lock、plugin-boundaries、lint-tokens）在忙机上要 5 秒以上，
    // 默认 5 秒会误报超时；放到 30 秒，真卡死照样报。
    testTimeout: 30_000,
    hookTimeout: 30_000,
    coverage: {
      provider: 'v8',
      reportsDirectory: coverageDir,
      // 只收有逻辑和单测的源码目录；新目录补上测试后同步加进来，空目录不进分母。
      include: [
        'apps/shell/src/**/*.ts',
        'apps/base/src/**/*.ts',
        'packages/contracts/src/**/*.ts',
        'packages/store/src/**/*.ts',
      ],
      // main.ts、tray.ts 是进程入口，只由 e2e 拉起，单测里恒为 0%，
      // 计入分母只会把门槛做假；逐文件核对时它们也永远拖后腿，故排除。
      exclude: ['**/main.ts', '**/tray.ts'],
      // 逐文件设门槛：不能让某个文件的 0% 被全仓平均数盖住。
      thresholds: {
        perFile: true,
        statements: 40,
        branches: 40,
        functions: 40,
        lines: 40,
      },
    },
  },
});
