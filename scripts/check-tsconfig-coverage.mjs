#!/usr/bin/env node
/**
 * tsconfig 覆盖检查：vendor 以外每份 tsconfig*.json 都得在 package.json 的 typecheck 脚本里 -p 到，
 * 或者在 EXEMPT 里登记理由（extends 用的基础配置这类，编译它的下游会顺带检查）。
 * 新加的 tsconfig 忘了接进 typecheck 就列出来、退出码 1；避免再来一次「7 份漏检查、15 处错没人看见」。
 * 用法：node scripts/check-tsconfig-coverage.mjs（lint 里会跑）。
 */
import { globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

/** 不单独跑 typecheck 的登记理由：被各应用 extends 的基础配置。 */
export const EXEMPT = {
  'config/tsconfig.base.json': '被各应用与插件的 tsconfig extends，下游编译时会一起检查',
};

/** vendor、node_modules、dist 以外的 tsconfig*.json，相对仓库根正斜杠。 */
export function tsconfigFiles(root = ROOT) {
  return globSync('**/tsconfig*.json', { cwd: root })
    .map((path) => path.replaceAll('\\', '/'))
    .filter(
      (path) =>
        !path.startsWith('vendor/') &&
        !path.startsWith('node_modules/') &&
        !path.includes('/node_modules/') &&
        !path.startsWith('dist/') &&
        !path.includes('/dist/'),
    )
    .sort();
}

/** typecheck 脚本文本里所有 -p <path>。 */
export function parseProjects(typecheck) {
  return [...typecheck.matchAll(/-p\s+(\S+)/gu)].map((match) => match[1].replaceAll('\\', '/'));
}

/** 没在 typecheck 里、又没登记理由的 tsconfig 清单，每条带改法。 */
export function collectProblems({ root = ROOT, packageText } = {}) {
  const text = packageText ?? readFileSync(join(root, 'package.json'), 'utf8');
  const parsed = JSON.parse(text);
  const typecheck = parsed.scripts?.typecheck ?? '';
  const projects = new Set(parseProjects(typecheck));
  return tsconfigFiles(root)
    .filter((file) => !projects.has(file) && !(file in EXEMPT))
    .map(
      (file) =>
        `${file}：没进 package.json 的 typecheck，这份 tsconfig 一次都不会跑。改法：在 typecheck 脚本里加 'tsc -p ${file} --noEmit'，或确认确实不用单独查后在 scripts/check-tsconfig-coverage.mjs 的 EXEMPT 里登记理由`,
    );
}

function main() {
  const problems = collectProblems();
  for (const problem of problems) console.error(problem);
  if (problems.length > 0) process.exit(1);
  console.log(
    `tsconfig 覆盖检查通过：vendor 外 ${tsconfigFiles().length} 份 tsconfig 都在 typecheck 里或已登记理由`,
  );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
