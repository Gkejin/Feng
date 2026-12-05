import { createRequire } from 'node:module';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import {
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

function withRuntimeResources(entries) {
  return [...entries, ...RUNTIME_RESOURCES];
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
  return [...missing].sort();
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
  const { listPackage } = builderRequire('@electron/asar');
  const packagedFiles = listPackage(archive).map(normalizePackagedPath);
  const entries = pluginEntries();
  const missing = findMissingPluginFiles(entries, readSources(entries), packagedFiles);
  if (missing.length > 0) {
    console.error('出包插件完整性检查没过，缺 ' + missing.length + ' 个文件：');
    for (const file of missing) console.error('  - ' + file);
    process.exitCode = 1;
    return;
  }
  console.log('出包插件完整性检查通过：' + entries.length + ' 个插件入口及其相对依赖都在产物里');
}

const invokedFile =
  process.argv[1] === undefined ? '' : fileURLToPath(pathToFileURL(process.argv[1]));
if (invokedFile === fileURLToPath(import.meta.url)) main();
