/**
 * 预生成 Node 编译缓存：发布包带上，首次打开风时基座和插件后端不用从磁盘读一堆小文件现编。
 * 设 NODE_COMPILE_CACHE 指向发布文件夹里的缓存目录，把基座和插件后端入口各加载一遍（只 import，不启动服务），
 * 生成后立刻 flush。缓存目录按 Node 版本分开存，版本对不上时 Node 自己会忽略，照常启动。
 * 用法：node scripts/build-compile-cache.mjs --out <缓存目录>
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import module from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const args = process.argv.slice(2);
const warmChild = args.includes('--warm-child');
const outIndex = args.indexOf('--out');
const out =
  outIndex >= 0 && args[outIndex + 1] !== undefined && args[outIndex + 1] !== ''
    ? resolve(args[outIndex + 1])
    : resolve(root, 'build', 'compile-cache');

function cacheFiles(dir) {
  if (!existsSync(dir)) return [];
  const walk = (d) =>
    readdirSync(d, { withFileTypes: true }).flatMap((entry) =>
      entry.isDirectory() ? walk(join(d, entry.name)) : [join(d, entry.name)],
    );
  return walk(dir);
}

if (warmChild) {
  // 父进程已把 NODE_COMPILE_CACHE 指向 out，并开了 portable：换盘符安装也能命中缓存。
  const dataRoot = mkdtempSync(join(tmpdir(), 'feng-compile-cache-'));
  for (const name of ['data', 'settings', 'plugins']) {
    mkdirSync(join(dataRoot, name), { recursive: true });
  }
  const baseEntry = join(root, 'apps', 'base', 'dist', 'main.js');
  const pluginsDir = join(root, 'build', 'bundle', 'plugins');
  const pluginEntries = existsSync(pluginsDir)
    ? readdirSync(pluginsDir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => join(pluginsDir, entry.name, 'server', 'index.mjs'))
        .filter((file) => existsSync(file))
    : [];
  const entries = [baseEntry, ...pluginEntries].filter((file) => existsSync(file));
  // 基座 import 时会顺手拉起服务；缓存在模块编译时就攒下了，flush 后立刻退出，不等它真跑起来。
  // 数据目录全在系统临时目录，不碰用户真实数据。
  process.argv = [
    process.execPath,
    baseEntry,
    '--data-dir',
    join(dataRoot, 'data'),
    '--settings-dir',
    join(dataRoot, 'settings'),
    '--plugin-data-dir',
    join(dataRoot, 'plugins'),
  ];
  for (const entry of entries) {
    try {
      await import(pathToFileURL(entry).href);
    } catch (error) {
      // 有的插件产物在 ESM 里动态 require 会报错；编译缓存照旧生成，不让一个插件挡住整轮。
      console.warn(
        '\u9884\u53d6 ' +
          entry +
          ' \u62a5\u9519\uff08\u7f13\u5b58\u7167\u65e7\u751f\u6210\uff09\uff1a' +
          String(error?.message ?? error),
      );
    }
  }
  module.flushCompileCache();
  try {
    rmSync(dataRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {
    // 临时目录清不掉也不影响发布。
  }
  process.exit(0);
}

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const result = spawnSync(
  process.execPath,
  [fileURLToPath(import.meta.url), '--out', out, '--warm-child'],
  {
    cwd: root,
    env: { ...process.env, NODE_COMPILE_CACHE: out, NODE_COMPILE_CACHE_PORTABLE: '1' },
    stdio: ['ignore', 'inherit', 'inherit'],
  },
);
if (result.status !== 0) {
  throw new Error(
    '\u9884\u751f\u6210 Node \u7f16\u8bd1\u7f13\u5b58\u6ca1\u8fc7\uff08\u9000\u51fa\u7801 ' +
      result.status +
      '\uff09',
  );
}
const files = cacheFiles(out);
if (files.length === 0) {
  throw new Error('\u6ca1\u751f\u6210\u7f13\u5b58\u6587\u4ef6\uff0c\u4e0d\u51fa\u53d1\u5e03');
}
const bytes = files.reduce((sum, file) => sum + statSync(file).size, 0);
console.log(
  '\u9884\u751f\u6210 Node \u7f16\u8bd1\u7f13\u5b58\uff1a' +
    files.length +
    ' \u4e2a\u6587\u4ef6\u3001' +
    (bytes / 1024).toFixed(1) +
    ' KiB \u2192 ' +
    out,
);
