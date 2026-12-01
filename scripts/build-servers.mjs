// 打成单文件：基座和各插件服务端打进仓库根下的 build/bundle/，产物只给发布用。
// 开发时不读这些产物——开发直接跑源码；第 2 步再把它们接进发布流程。
import { build } from 'esbuild';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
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

const targets = [
  {
    name: 'base',
    entry: join(root, 'apps/base/src/main.ts'),
    out: join(root, 'build/bundle/base/main.js'),
    format: 'cjs',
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
  await build({
    entryPoints: [target.entry],
    outfile: target.out,
    bundle: true,
    platform: 'node',
    format: target.format,
    target: 'node22',
    external,
    logLevel: 'warning',
  });
  results.push({
    out: relative(root, target.out).replace(/\\/g, '/'),
    bytes: statSync(target.out).size,
    ms: performance.now() - started,
  });
}

const KiB = 1024;
const fmtSize = (bytes) => (bytes < KiB ? bytes + ' B' : (bytes / KiB).toFixed(1) + ' KiB');
for (const r of results) {
  console.log(r.out.padEnd(48), fmtSize(r.bytes).padStart(10), Math.round(r.ms) + ' ms');
}
console.log(
  `共 ${results.length} 个产物（1 基座 + ${pluginIds.length} 插件），总大小 ${fmtSize(results.reduce((sum, r) => sum + r.bytes, 0))}`,
);
