import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

/**
 * Chrome 加载的 Gemini 扩展放在哪儿：跟口令一样在用户目录里，不在「程序」里。
 * 换版只替换「程序」，这里的扩展代码按新版刷新，配对文件（src/bootstrap.js）原样留着，
 * 扩展不用重装、也不会指回旧版写的端口。
 */
export function stableExtensionDir(documentsDir: string): string {
  return join(documentsDir, 'Gemini', '.扩展', 'gemini-bridge');
}

/** 配对文件是配对结果，同步代码时不碰它；写它只由连接器负责。 */
const BOOTSTRAP_REL = join('src', 'bootstrap.js');

/**
 * 把「程序」里那份扩展代码同步到稳定目录：只覆盖内容变了的同名文件，
 * 不删稳定目录里多出来的东西。返回刷新了几个文件。
 */
export function syncExtension(sourceDir: string, targetDir: string): number {
  const source = resolve(sourceDir);
  const target = resolve(targetDir);
  if (source === target || !existsSync(source)) return 0;
  let copied = 0;
  const walk = (rel: string): void => {
    for (const entry of readdirSync(join(source, rel), { withFileTypes: true })) {
      const childRel = rel === '' ? entry.name : join(rel, entry.name);
      const to = join(target, childRel);
      if (entry.isDirectory()) {
        mkdirSync(to, { recursive: true });
        walk(childRel);
        continue;
      }
      if (!entry.isFile() || childRel === BOOTSTRAP_REL) continue;
      const next = readFileSync(join(source, childRel));
      if (existsSync(to) && readFileSync(to).equals(next)) continue;
      mkdirSync(dirname(to), { recursive: true });
      writeFileSync(to, next);
      copied += 1;
    }
  };
  walk('');
  return copied;
}
