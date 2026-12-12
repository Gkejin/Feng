import { defineConfig } from '@playwright/test';
import type { ReporterDescription } from '@playwright/test';

// 每个 worker 起一个 Electron 实例；不设上限时 Playwright 按逻辑核数开，同一台机器上两套 e2e 并行就把处理器占满。
// 默认 2 个 worker；要临时加压设 FENG_E2E_WORKERS。
// 视觉基线绑时序：出现零星红点先把这个值降到 1，再查真实抖动。
const DEFAULT_WORKERS = 2;
const workers = Number(process.env['FENG_E2E_WORKERS'] ?? DEFAULT_WORKERS) || DEFAULT_WORKERS;

// 台账跑把 JSON 报告的完整路径和逐条结果文件放进环境变量；没设就只打 line。
const jsonReportPath = process.env['PLAYWRIGHT_JSON_OUTPUT_FILE'];
const ledgerJsonlPath = process.env['FENG_E2E_LEDGER_JSONL'];

// 每轮各写各的目录：Playwright 开跑先清空 outputDir，共用目录会让后开的轮次删掉先开的截图和 error-context。
// 年月日-时分秒-进程号，同秒起的两轮也不撞；旧目录由全局准备统一清，不在这边清。
function outputDirOf() {
  const now = new Date();
  const at = (value: number) => String(value).padStart(2, '0');
  const stamp = [
    now.getFullYear(),
    at(now.getMonth() + 1),
    at(now.getDate()),
    at(now.getHours()),
    at(now.getMinutes()),
    at(now.getSeconds()),
  ].join('');
  return `../.cache/test-results/` + stamp + '-' + process.pid;
}

// reporter 只能从这里给：命令行传 --reporter 会整片替掉这个数组，json 和 outputFile 就没了。
// 逐条 reporter 每个用例跑完同步追加一行，收尾报错、工作进程崩了也丢不了已跑完的结果，台账以它为准。
function reporterOf(): ReporterDescription[] {
  const list: ReporterDescription[] = [['line']];
  if (jsonReportPath) list.push(['json', { outputFile: jsonReportPath }]);
  if (ledgerJsonlPath) list.push(['../tests/e2e/helpers/ledger-reporter.mjs']);
  return list;
}

export default defineConfig({
  testDir: '../tests/e2e',
  // 路径都相对本文件所在的 config/；每轮一个子目录，旧的由全局准备只清 3 天前的（见 e2eGlobalSetup.mjs）。
  outputDir: outputDirOf(),
  forbidOnly: true,
  timeout: 60_000,
  expect: {
    timeout: 10_000,
    // 颜色容差固定 0.1；数量容差按同机连跑三次的底噪定——实测三次都是 0 个差异像素，故定 0。
    // 两者都不许为了让门禁变绿而放大；出现零星红点先找抖动源。
    toHaveScreenshot: {
      animations: 'disabled',
      caret: 'hide',
      scale: 'css',
      threshold: 0.1,
      maxDiffPixelRatio: 0,
    },
  },
  // 基线与生成它的环境绑定：{platform} 在本机展开成 win32，换机器要重新人工建基线。
  snapshotPathTemplate: '{testDir}/视觉基线/{testFilePath}-snapshots/{arg}-{platform}{ext}',
  retries: 0,
  workers,
  // 先跑「预热」：构建以后先冷启动一次应用再开始并行，见 tests/e2e/warmup.setup.ts。单跑哪几条也会带上它，
  // 产物没变过它自己跳过；真不想等就加 --no-deps。
  projects: [
    { name: '预热', testMatch: /warmup\.setup\.ts$/u },
    { name: '端到端', testIgnore: /warmup\.setup\.ts$/u, dependencies: ['预热'] },
  ],
  // 编好的产物不让 Playwright 转译。契约包经 pnpm 链接，真实路径不在 node_modules 下，Playwright 会把它的 dist
  // 当成用户代码转成 CommonJS：同一个 worker 里先有用例从 TS 源码间接导入它（m13-safe-mode 导入基座的
  // start-mode.ts），后面在测试进程里直接导入插件的用例（m19-traffic）就拿到这份转过的，具名导出认不全，
  // 报「does not provide an export named」。单跑永远绿，全量按 worker 分配时才红（2026-11-30 复现并确认）。
  // t2227：契约包 dist 是 ESM（首行 export * from './acp.js'）。spec 直接 import
  // packages/store/src/db.ts 时它被转成 CJS、内部 require 到这份 ESM 会报
  // 「request for './acp.js' is from a module not been linked」。
  // 真正修法在用例侧：m13-safe-mode 改成运行时动态 import 编好的 apps/base/dist/start-mode.js，
  // 不把 start-mode.ts 拉进测试转译链；Playwright 没有 build.external 这个选项（1.65.1 不认），
  // 之前写在这里的豁免不生效，别再靠它。
  // 台账跑把 JSON 报告的完整路径放进环境变量；写盘交给 reporter，收尾出错也不能让报告缺一份。
  reporter: reporterOf(),
  globalSetup: '../tests/e2e/helpers/e2eGlobalSetup.mjs',
  globalTeardown: '../tests/e2e/helpers/e2eGlobalTeardown.mjs',
});
