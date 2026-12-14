import { createRequire } from 'node:module';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import {
  basename as posixBasename,
  dirname as posixDirname,
  join as posixJoin,
  normalize as posixNormalize,
} from 'node:path/posix';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { unpackedDirOf } from './build-output.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const IMPORT_RE = /(?:\bfrom\s*|\bimport\s*\(|\bimport\s*|\brequire\s*)\s*(['"])([^'"]+)\1/g;
const SOURCE_SUFFIXES = [
  '',
  '.mjs',
  '.js',
  '.ts',
  '.tsx',
  '/index.mjs',
  '/index.js',
  '/index.ts',
  '/index.tsx',
];

/**
 * 运行期才用到的随包资源：不是相对 import，静态追进口追不到，用显式清单登记。
 * 只收产品会带、插件会直接执行或读取的文件；测试专用假成员不在这张清单里。
 */
export const RUNTIME_RESOURCES = [
  // session-cleanup/server/index.mjs 用 pluginDir + scripts 拼路径。
  'plugins/session-cleanup/scripts/清理辅助蜂群会话.cjs',
  // dispatch/server/index.mjs 用 pluginDir + mcp 拼路径。
  'plugins/dispatch/mcp/server.mjs',
  // my-resources/server/index.mjs 用 pluginDir + mcp 拼「查资源」工具的入口，交给派活插件挂到会话上。
  'plugins/my-resources/mcp/server.mjs',
  // gemini-bridge/server/index.mjs 用 pluginDir + connector 拼连接器入口，不按服务端文件的位置推。
  'plugins/gemini-bridge/connector/index.mjs',
  // 两个成员的 launch.mjs 用 new URL(..., import.meta.url) 定位各自的 ACP 端，它们再按相对导入带上翻译和审批那几份。
  'plugins/member-claude/agent/acp-agent.mjs',
  'plugins/member-feng/agent/acp-agent.mjs',
  // member-feng/agent/acp-agent.mjs 用 new URL(..., import.meta.url) 定位风 CLI。
  'apps/风/src/cli.ts',
  // 外壳每次打开把风自带的「改风」技能连同模板换进风的家（feng-home.ts），按文件夹拼路径读。
  'apps/风/技能/改风/SKILL.md',
  'apps/风/技能/改风/主题模板.css',
  'apps/风/技能/改风/插件模板/package.json',
  'apps/风/技能/改风/插件模板/client/index.html',
  'apps/风/技能/改风/插件模板/client/main.js',
  'apps/风/技能/改风/插件模板/client/panel.css',
  'apps/风/技能/改风/插件模板/server/index.mjs',
  // dispatch/self-release.mjs 用 new URL(..., import.meta.url) 定位出新版的跑腿程序，经受控执行起它。
  'plugins/dispatch/self-release/runner.mjs',
];

/**
 * 产物里只剩每个插件的一份服务端单文件：scripts/build-servers.mjs 把 server/index.mjs 连同它相对导入的东西
 * 一起打进 build/bundle/plugins/<id>/server/index.mjs。member-feng 的 agent 脚本、dispatch 的自发布跑腿程序
 * 就是这么被内联进别的插件单文件的，按源码路径追一遍看不出来，按 import.meta.url 从产物位置推却会落空。
 */
const BUNDLE_ENTRY_RE = /^build\/bundle\/plugins\/[^/]+\/server\/index\.(?:mjs|js)$/;

/** 产物里按自身位置定位随包资源的写法。 */
const BUNDLE_URL_RE = /new URL\(\s*(['"])([^'"\n]+)\1\s*,\s*import\.meta\.url\s*\)/g;

/** 同一句里先看环境变量（FENG_PLUGINS_ROOT、FENG_BUNDLE_ROOT、FENG_HOME 这类）、算不出来才回落到这种写法的，不算落空。 */
const ENV_FIRST_RE =
  /process\.env(?:\[[^\]]+\]|\.[A-Za-z_$][\w$]*)\s*(?:\?\?|\|\|)\s*(?:[A-Za-z_$][\w$]*\(\s*)*$/;

/** 往前找环境变量时最多看这么远，再往前的就不算同一句了。 */
const BUNDLE_LOOKBACK = 240;

/**
 * 打包版不带、运行时也不会按产物位置去读的资源：单文件内联后留下的 new URL 相对引用会在产物里落空，
 * 属预期，放行。fake-agent 只在开发跑和端到端测试里当假成员用，不进发布包。
 */
const BUNDLE_RESOURCE_ALLOWLIST = ['tools/fake-agent/index.mjs'];

function isAllowlistedBundleResource(reference) {
  const specifier = posixNormalize(reference.specifier);
  return BUNDLE_RESOURCE_ALLOWLIST.some(
    (tail) => specifier === tail || specifier.endsWith('/' + tail),
  );
}

function withRuntimeResources(entries) {
  return [...entries, ...RUNTIME_RESOURCES];
}

/**
 * 打包不该带的开发期日志：Electron 只在开发和本机运行时往自己的 dist 里写 debug.log，
 * 出包时这份目录是整份复制进产品目录的，build.files 的排除管不到它，靠这里按基名拦。
 */
const PACKAGE_EXCLUDED_LOGS = ['debug.log'];

/** 从一组产物路径（归档里的和产品目录里的都算）里挑出不该带的开发期日志。 */
function findPackagedDevLogs(packagedFiles) {
  return packagedFiles
    .map(normalizePackagedPath)
    .filter((file) => PACKAGE_EXCLUDED_LOGS.includes(posixBasename(file)))
    .sort();
}

/** 递归收产品目录里的文件路径（相对产品目录），archive 只装得下归档里的，管不到目录里的。 */
function productFilesUnder(productDir) {
  if (!existsSync(productDir)) return [];
  const files = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const absolute = join(dir, entry.name);
      if (entry.isDirectory()) walk(absolute);
      else if (entry.isFile()) {
        files.push(relative(productDir, absolute).replaceAll('\\', '/'));
      }
    }
  };
  walk(productDir);
  return files;
}

/** listPackage 在 Windows 上返回反斜杠开头的归档路径，统一成仓库相对路径方便和源码比对。 */
export function normalizePackagedPath(path) {
  return posixNormalize(path.replaceAll('\\', '/').replace(/^\/+/, ''));
}

export function importSpecifiers(source) {
  const found = [];
  for (const match of source.matchAll(IMPORT_RE)) {
    const specifier = match[2];
    if (specifier.startsWith('.')) found.push(specifier);
  }
  return found;
}

/** 按源码里实际存在的文件补后缀；补不到就返回 null，交给完整性检查报错。 */
export function resolveRelativeImport(fromFile, specifier, sources) {
  const sourceKeys = Object.keys(sources);
  for (const candidate of sourceKeys) {
    if (
      posixNormalize(candidate) === posixNormalize(posixJoin(posixDirname(fromFile), specifier))
    ) {
      return candidate;
    }
  }
  const base = posixNormalize(posixJoin(posixDirname(fromFile), specifier));
  for (const suffix of SOURCE_SUFFIXES) {
    const withSuffix = posixNormalize(base + suffix);
    for (const candidate of sourceKeys) {
      if (posixNormalize(candidate) === withSuffix) return candidate;
    }
  }
  return null;
}

/**
 * 从插件声明的入口、显式随包资源清单出发追相对导入，返回源码缺失或没进产物的文件。
 * sources 是「仓库相对路径 → 源码」的虚拟表，便于单测不落临时文件。
 */
export function findMissingPluginFiles(entries, sources, packagedFiles) {
  const required = new Set();
  const sourceMissing = new Set();
  const missing = new Set();
  const queue = withRuntimeResources(entries).map((entry) => posixNormalize(entry));
  while (queue.length > 0) {
    const file = queue.shift();
    if (required.has(file)) continue;
    required.add(file);
    if (!Object.hasOwn(sources, file)) {
      sourceMissing.add(file);
      missing.add(file + '（源码里也没有）');
      continue;
    }
    for (const specifier of importSpecifiers(sources[file])) {
      const dependency = resolveRelativeImport(file, specifier, sources);
      if (dependency === null) {
        missing.add(file + ' → ' + specifier + '（相对导入没找到源码）');
        continue;
      }
      if (!required.has(dependency)) queue.push(dependency);
    }
  }
  const packaged = new Set(packagedFiles.map(normalizePackagedPath));
  for (const file of required) {
    if (!sourceMissing.has(file) && !packaged.has(file)) missing.add(file);
  }
  for (const file of findPackagedDevLogs(packagedFiles)) {
    missing.add('产物里不该带开发期日志：' + file);
  }
  return [...missing].sort();
}

/**
 * 产物单文件里 new URL('…', import.meta.url) 的相对定位；只收相对写法，绝对路径和网址不按产物位置算。
 * afterEnvVar 为真表示这一处前面就有环境变量优先的回落（'…' 在前、new URL 在后），找不到不算错。
 */
export function bundleUrlReferences(source) {
  const references = [];
  for (const match of source.matchAll(BUNDLE_URL_RE)) {
    const specifier = unescapeLiteral(match[2]);
    if (!specifier.startsWith('.')) continue;
    references.push({ specifier, afterEnvVar: envFirstBefore(source, match.index) });
  }
  return references;
}

/** 产物里的字符串会写成转义形式（esbuild 把非 ASCII 转成 \uXXXX），比对前先还原成真的路径。 */
function unescapeLiteral(literal) {
  if (!literal.includes('\\')) return literal;
  return literal.replace(
    /\\(u\{[0-9a-fA-F]+\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|.)/g,
    (_all, body) => {
      if (body.startsWith('u{'))
        return String.fromCodePoint(Number.parseInt(body.slice(2, -1), 16));
      if (body.startsWith('u') && body.length === 5) {
        return String.fromCodePoint(Number.parseInt(body.slice(1), 16));
      }
      if (body.startsWith('x') && body.length === 3) {
        return String.fromCharCode(Number.parseInt(body.slice(1), 16));
      }
      return body;
    },
  );
}

/** 看这一处前面同一句里有没有环境变量优先的回落，包括打包后换行压掉、门控提前一句的写法。 */
function envFirstBefore(source, index) {
  let start = Math.max(0, index - BUNDLE_LOOKBACK);
  for (const stop of [';', '{', '}']) start = Math.max(start, source.lastIndexOf(stop, index) + 1);
  const sameStatement = source.slice(start, index);
  if (ENV_FIRST_RE.test(sameStatement)) return true;
  // 打包后 new URL 独自占一条 return，前面的 env 门控和另一条 return 被 esbuild 压进同一片。
  // 这段里出现 FENG_* 环境变量、且已经有过一次 return 变量，说明这一句只是兜底，不算落空。
  const before = source.slice(Math.max(0, index - BUNDLE_LOOKBACK), index);
  return /FENG_[A-Z_]+/u.test(before) && /return\s+[A-Za-z_$][\w$]*\s*;/u.test(before);
}

/**
 * 按产物布局核对：每份插件单文件里按 import.meta.url 算出的路径都要在产物里找得到。
 * bundleSources 是「产物里插件单文件的路径 → 内容」，packagedFiles 是产物里实际有的文件。
 */
export function findMissingBundleResources(bundleSources, packagedFiles) {
  const packaged = new Set(packagedFiles.map(normalizePackagedPath));
  const missing = new Set();
  for (const [bundleFile, source] of Object.entries(bundleSources)) {
    const from = posixNormalize(bundleFile);
    for (const reference of bundleUrlReferences(source)) {
      if (reference.afterEnvVar) continue;
      if (isAllowlistedBundleResource(reference)) continue;
      const target = posixNormalize(posixJoin(posixDirname(from), reference.specifier));
      if (!packaged.has(target)) {
        missing.add(from + ' → ' + reference.specifier + '（产物里没有 ' + target + '）');
      }
    }
  }
  return [...missing].sort();
}

/**
 * 从产物里取出每份插件单文件的内容，供按产物布局核对。
 * listPackage 给的是归档里按本机分隔符拼的路径，取文件时按本机分隔符再拼回去。
 */
function readBundleSources(archive, archiveFiles, extractFile) {
  const sources = {};
  for (const file of archiveFiles) {
    const normalized = normalizePackagedPath(file);
    if (!BUNDLE_ENTRY_RE.test(normalized)) continue;
    sources[normalized] = extractFile(archive, join(...normalized.split('/'))).toString('utf8');
  }
  return sources;
}

function pluginEntries() {
  const pluginRoot = join(root, 'plugins');
  const entries = [];
  for (const name of readdirSync(pluginRoot, { withFileTypes: true })) {
    if (!name.isDirectory()) continue;
    const dir = join(pluginRoot, name.name);
    const manifestPath = join(dir, 'package.json');
    if (!existsSync(manifestPath)) continue;
    const relativeDir = relative(root, dir).replaceAll('\\', '/');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    entries.push(relativeDir + '/package.json');
    for (const key of ['server', 'client']) {
      const entry = manifest.fengApp?.[key];
      if (typeof entry === 'string' && entry !== '') {
        entries.push(posixNormalize(relativeDir + '/' + entry));
      }
    }
    const uiEntry = relativeDir + '/client/ui/index.ts';
    if (existsSync(join(root, uiEntry))) entries.push(uiEntry);
  }
  return entries;
}

function resolveRelativeImportOnDisk(fromFile, specifier) {
  const base = posixNormalize(posixJoin(posixDirname(fromFile), specifier));
  for (const suffix of SOURCE_SUFFIXES) {
    const candidate = posixNormalize(base + suffix);
    if (existsSync(join(root, candidate))) return candidate;
  }
  return null;
}

function readSources(entries) {
  const sources = {};
  const visited = new Set();
  const queue = withRuntimeResources(entries).map((entry) => posixNormalize(entry));
  while (queue.length > 0) {
    const file = queue.shift();
    if (visited.has(file)) continue;
    visited.add(file);
    const absolute = join(root, file);
    if (!existsSync(absolute)) continue;
    const source = readFileSync(absolute, 'utf8');
    sources[file] = source;
    for (const specifier of importSpecifiers(source)) {
      const dependency = resolveRelativeImportOnDisk(file, specifier);
      if (dependency !== null && !visited.has(dependency)) queue.push(dependency);
    }
  }
  return sources;
}

function main() {
  const outputDir = unpackedDirOf(root);
  const archive = process.argv[2] ?? join(outputDir, 'resources', 'app.asar');
  const nodeRequire = createRequire(import.meta.url);
  const builderRequire = createRequire(nodeRequire.resolve('electron-builder'));
  const { listPackage, extractFile } = builderRequire('@electron/asar');
  const archiveFiles = listPackage(archive);
  const packagedFiles = archiveFiles.map(normalizePackagedPath);
  const packaged = [...packagedFiles, ...productFilesUnder(outputDir)];
  const devLogs = findPackagedDevLogs(packaged);
  const entries = pluginEntries();
  const missing = findMissingPluginFiles(entries, readSources(entries), packaged);
  const missingBundle = findMissingBundleResources(
    readBundleSources(archive, archiveFiles, extractFile),
    packagedFiles,
  );
  if (missing.length > 0) {
    console.error('出包插件完整性检查没过，缺 ' + missing.length + ' 个文件：');
    for (const file of missing) console.error('  - ' + file);
  }
  if (missingBundle.length > 0) {
    console.error(
      '出包插件资源定位检查没过，' +
        missingBundle.length +
        ' 处按 import.meta.url 算出的路径不在产物里：',
    );
    for (const file of missingBundle) console.error('  - ' + file);
  }
  if (devLogs.length > 0) {
    console.error('出包开发期日志检查没过，产物里有 debug.log：');
    for (const file of devLogs) console.error('  - ' + file);
  }
  if (missing.length > 0 || missingBundle.length > 0 || devLogs.length > 0) {
    process.exitCode = 1;
    return;
  }
  console.log('出包插件完整性检查通过：' + entries.length + ' 个插件入口及其相对依赖都在产物里');
  console.log(
    '出包插件资源定位检查通过：产物里的插件单文件按 import.meta.url 定位的路径都在产物里',
  );
  console.log('出包开发期日志检查通过：归档和产品目录里都没有 debug.log');
}

const invokedFile =
  process.argv[1] === undefined ? '' : fileURLToPath(pathToFileURL(process.argv[1]));
if (invokedFile === fileURLToPath(import.meta.url)) main();
