import { readFileSync } from 'node:fs';
import { builtinModules, createRequire } from 'node:module';
import { join, relative } from 'node:path';

/**
 * e2e 开跑前查壳和基座的产物加载不加载得起来：从入口顺着 require 走一遍，每个包都得找得到。
 * 2026-11-30 查明：壳引用的脱敏包只写了 import 入口，应用一加载就报 ERR_PACKAGE_PATH_NOT_EXPORTED，
 * 窗口出不来，每条用例都等满 180 秒才超时，一整批全红还看不出原因。这里几毫秒就报清是哪个文件引用了哪个包。
 * 只走入口连得到的文件：删了源码留下的旧产物不加载，不算问题。
 */
export const PRODUCT_ENTRIES = ['apps/shell/dist/main.js', 'apps/base/dist/main.js'];

/** Electron 运行时自带，不从 node_modules 找。 */
const PROVIDED_BY_RUNTIME = new Set(['electron']);

const REQUIRE_CALL = /\brequire\("([^"]+)"\)/gu;

export function findUnloadableRequires(repoRoot) {
  const problems = [];
  const seen = new Set();
  const queue = PRODUCT_ENTRIES.map((entry) => join(repoRoot, entry));
  while (queue.length > 0) {
    const file = queue.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    const requireFrom = createRequire(file);
    for (const [, specifier] of readFileSync(file, 'utf8').matchAll(REQUIRE_CALL)) {
      if (
        specifier.startsWith('node:') ||
        builtinModules.includes(specifier) ||
        PROVIDED_BY_RUNTIME.has(specifier)
      ) {
        continue;
      }
      let resolved;
      try {
        resolved = requireFrom.resolve(specifier);
      } catch (error) {
        const reason = error instanceof Error && 'code' in error ? error.code : String(error);
        problems.push({ file: relative(repoRoot, file), specifier, reason });
        continue;
      }
      if (specifier.startsWith('.')) queue.push(resolved);
    }
  }
  return problems;
}

export function unloadableRequireMessage(problems) {
  const lines = problems.map(
    ({ file, specifier, reason }) => `  ${file} 引用的「${specifier}」找不到（${reason}）`,
  );
  return [
    '壳或基座的产物加载不起来，应用开不了窗口，e2e 每条都会等到超时，先停下：',
    ...lines,
    '这类多半是包的 exports 只写了 import 入口，或者依赖没装上。',
  ].join('\n');
}
