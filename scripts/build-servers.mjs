// 打成单文件：基座和各插件服务端打进仓库根下的 build/bundle/，产物只给发布用。
// 开发时不读这些产物——开发直接跑源码；第 2 步再把它们接进发布流程。
import { build } from 'esbuild';
import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

// 只把明确不能打进来的东西留在外面：node 内置模块、electron、原生 .node 文件、管家懒加载的 agent-core，
// 以及基座里那条按源码相对路径动态载入的密钥打码模块。
// 打码模块写成相对路径；产物目录 build/bundle/base/ 与源码都是在仓库根下第 3 层，
// 这样产物从 build/bundle/base/main.js 出发仍解析到同一个 packages/redact/index.mjs。
const external = [
  'node:*',
  'electron',
  '*.node',
  '@feng/agent-core',
  '../../../packages/redact/index.mjs',
];

// ESM 单文件里 esbuild 会把 CJS 依赖里的 require('events')、require('node:fs') 转成 __require 垫片；
// 垫片在 ESM 作用域里找不到真实 require 时，运行时抛 "Dynamic require of X is not supported"，
// 发布版里 Gemini 网页版、记忆管理等插件就因这个起不来。垫上 createRequire，让垫片回落到真实 require。
const ESM_REQUIRE_BANNER =
  '// ESM 单文件垫真实 require：esbuild 把 CJS 依赖的 require 转成 __require 垫片，没真实 require 就报 Dynamic require。\n' +
  "import { createRequire } from 'node:module';\n" +
  'const require = createRequire(import.meta.url);\n';

/**
 * 风命令行单文件外面留什么：node 内置模块、electron、原生 .node，别的 npm 依赖也留成外链（随包发的是项目自带的包，
 * 内联 typescript、quickjs 这类 CJS 大件会在 ESM 里碰到 __filename 和顶层重名）。工作区包 @feng/* 是风自己的源码，
 * 连同 apps/风/src 下的 TS 一起打进来，这样成员跑的是构建版、不再依赖任何源码 TS。
 */
const CLI_EXTERNAL = ['node:*', 'electron', '*.node'];

const keepNpmExternal = {
  name: 'keep-npm-external',
  setup(build) {
    build.onResolve({ filter: /^[^./]/ }, (args) => {
      if (args.kind === 'entry-point' || args.path.startsWith('@feng/')) return null;
      return { external: true };
    });
  },
};

/**
 * 风命令行单文件也垫 require；createRequire 换个本地名，内联进来的依赖里也有顶层 createRequire，同名会重复声明。
 */
const CLI_REQUIRE_BANNER =
  '// ESM 单文件垫真实 require：内联的 CJS 依赖用 esbuild 的 __require 垫片，没真实 require 就报 Dynamic require。\n' +
  'import { createRequire as __fengCreateRequire } from "node:module";\n' +
  'const require = __fengCreateRequire(import.meta.url);\n';

/**
 * 单文件内联后仍按 new URL(..., import.meta.url) 按自身位置找的运行时资源：esbuild 不当静态依赖打，
 * 运行起来却会去产物里找。源 → 产物位置，和 check-packaged-plugins.mjs 的产物定位保持同一口径。
 */
const INLINED_RESOURCES = [
  // dispatch 单文件内联了 member-feng 的启动配置，按自身位置找它的 ACP 端。
  [
    'plugins/member-feng/agent/acp-agent.mjs',
    'build/bundle/plugins/dispatch/server/agent/acp-agent.mjs',
  ],
  // dispatch 单文件内联了 self-release.mjs，按自身位置找出版跑腿程序。
  [
    'plugins/dispatch/self-release/runner.mjs',
    'build/bundle/plugins/dispatch/server/self-release/runner.mjs',
  ],
  // member-registry 单文件内联了 member-claude 的启动配置，按自身位置找它的 ACP 端。
  [
    'plugins/member-claude/agent/acp-agent.mjs',
    'build/bundle/plugins/member-registry/server/agent/acp-agent.mjs',
  ],
  // gemini-bridge 单文件按自身位置找连接器入口的回落路径。
  [
    'plugins/gemini-bridge/connector/index.mjs',
    'build/bundle/plugins/gemini-bridge/connector/index.mjs',
  ],
];

/**
 * 风命令行单文件按自身位置读数：\../package.json 里的版本号，以及没设 FENG_HOME 时兜底的那个家（设置.json）。
 * 源码在 apps/风/src/ 下时这两份就在上一级；单文件在 build/bundle/apps/风/ 下，所以放到 build/bundle/apps/。
 */
const CLI_HOME_FILES = [
  ['apps/风/package.json', 'build/bundle/apps/package.json'],
  ['apps/风/设置.json', 'build/bundle/apps/设置.json'],
];

/**
 * 出包目录是干净的 detach 工作树：build/bundle/apps/风/src/cli.ts 这份旧残留不会进包。
 * acp-agent 打包后留在最后的 new URL 回落只用于开发版；打包版由外壳的 FENG_BUNDLE_ROOT 指向上面打出的 cli.mjs。
 * 出包前把回落会算到的位置也放一份产物，检查脚本按真实产物布局核对时既不误报，
 * 万一环境变量没传进子进程，这条回落还能直接起单文件（无需再带 Node 源码加载参数）。
 */
const CLI_FALLBACK_FILES = [['build/bundle/apps/风/cli.mjs', 'build/bundle/apps/风/src/cli.ts']];

const targets = [
  {
    name: 'base',
    entry: join(root, 'apps/base/src/main.ts'),
    out: join(root, 'build/bundle/base/main.js'),
    format: 'cjs',
  },
  {
    // 打包版 member-feng 子进程跑这份，不再跑源码 apps/风/src/cli.ts 和它引的其他 TS。
    name: '风命令行',
    entry: join(root, 'apps/风/src/cli.ts'),
    out: join(root, 'build/bundle/apps/风/cli.mjs'),
    format: 'esm',
    external: CLI_EXTERNAL,
    banner: CLI_REQUIRE_BANNER,
    plugins: [keepNpmExternal],
  },
];

const pluginsDir = join(root, 'plugins');
const pluginIds = readdirSync(pluginsDir, { withFileTypes: true })
  .filter(
    (entry) => entry.isDirectory() && existsSync(join(pluginsDir, entry.name, 'server/index.mjs')),
  )
  .map((entry) => entry.name)
  .sort();
for (const id of pluginIds) {
  targets.push({
    name: id,
    entry: join(pluginsDir, id, 'server/index.mjs'),
    out: join(root, 'build/bundle/plugins', id, 'server/index.mjs'),
    format: 'esm',
  });
}

const results = [];
for (const target of targets) {
  const started = performance.now();
  const banner = target.banner ?? (target.format === 'esm' ? ESM_REQUIRE_BANNER : undefined);
  await build({
    entryPoints: [target.entry],
    outfile: target.out,
    bundle: true,
    platform: 'node',
    format: target.format,
    target: 'node22',
    external: target.external ?? external,
    // 只有 ESM 产物需要垫 require；基座打成 CJS，本身就有真实 require。
    ...(banner === undefined ? {} : { banner: { js: banner } }),
    ...(target.plugins === undefined ? {} : { plugins: target.plugins }),
    logLevel: 'warning',
  });
  results.push({
    out: relative(root, target.out).replace(/\\/g, '/'),
    bytes: statSync(target.out).size,
    ms: performance.now() - started,
  });
}

for (const [from, to] of [...INLINED_RESOURCES, ...CLI_HOME_FILES, ...CLI_FALLBACK_FILES]) {
  const dest = join(root, to);
  mkdirSync(dirname(dest), { recursive: true });
  copyFileSync(join(root, from), dest);
}

const KiB = 1024;
const fmtSize = (bytes) => (bytes < KiB ? bytes + ' B' : (bytes / KiB).toFixed(1) + ' KiB');
for (const r of results) {
  console.log(r.out.padEnd(48), fmtSize(r.bytes).padStart(10), Math.round(r.ms) + ' ms');
}
console.log(
  `共 ${results.length} 个产物（1 基座 + 1 风命令行 + ${pluginIds.length} 插件），总大小 ${fmtSize(results.reduce((sum, r) => sum + r.bytes, 0))}`,
);
