import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readmeSectionText } from './gen-code-docs.mjs';

// 只看风自己维护的 README：依赖、产物、第三方，和程序跑起来才生成的东西（开发态数据文件夹「运行数据」里
// 「我的」带的 README 是给用户看的模板，不归这条规矩）都跳过。
const IGNORED = new Set([
  '.git',
  'node_modules',
  'dist',
  'coverage',
  'vendor',
  '.cache',
  '运行数据',
  '发布',
]);

/** 改自 Gemini Web Bridge CLI（MIT）的 Chrome 扩展，原样保留，不套本项目 README 规矩（同 fd20126 对 lint/格式的排除）。 */
const SKIP_PATH_PREFIX = 'plugins/gemini-bridge/extension/';

function readmes(dir) {
  const found = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (IGNORED.has(entry.name)) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...readmes(path));
    else if (entry.isFile() && entry.name === 'README.md') found.push(path);
  }
  return found;
}

export function missingReadmeSections(root) {
  return readmes(root).flatMap((path) => {
    const file = relative(root, path).replaceAll('\\', '/');
    if (file.startsWith(SKIP_PATH_PREFIX)) return [];
    const text = readFileSync(path, 'utf8');
    return ['已实现', '计划开发'].flatMap((title) =>
      readmeSectionText(text, title) === '' ? [`${file}：缺「${title}」小节或内容为空`] : [],
    );
  });
}

const invokedFile =
  process.argv[1] === undefined ? '' : fileURLToPath(pathToFileURL(process.argv[1]));
if (invokedFile === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const missing = missingReadmeSections(root);
  if (missing.length > 0) {
    console.error('README 功能状态检查没过：');
    for (const item of missing) console.error('  - ' + item);
    process.exitCode = 1;
  } else {
    console.log('README 功能状态检查通过');
  }
}
