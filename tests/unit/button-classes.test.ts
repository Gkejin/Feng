import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../', import.meta.url));

function views(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    if (name === 'node_modules') return [];
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return views(path);
    return name.endsWith('.tsx') ? [path] : [];
  });
}

/** 宿主界面和每个插件的 client 目录。 */
function clientDirs(): string[] {
  const plugins = join(root, 'plugins');
  return [
    join(root, 'apps', 'ui', 'src'),
    ...readdirSync(plugins)
      .map((name) => join(plugins, name, 'client'))
      .filter((dir) => statSync(dir, { throwIfNoEntry: false })?.isDirectory() === true),
  ];
}

// .btn-primary、.btn-danger 只换颜色，高度、内边距、圆角都在 .btn 上（apps/ui/src/styles/workspace.css）。
// 2026-11-26 逐屏截图查出三处只写了 btn-primary，按钮没有内边距和圆角，看着像一段带底色的字。
describe('按钮类名', () => {
  it('写了 btn-primary 或 btn-danger 的类名里一定也有 btn', () => {
    const literal = /(['"`])((?:(?!\1)[^\\\n]|\\.)*)\1/g;
    const offenders: string[] = [];
    for (const file of clientDirs().flatMap(views)) {
      for (const [, , value = ''] of readFileSync(file, 'utf8').matchAll(literal)) {
        const tokens = value.split(/\s+/);
        const variant = tokens.some((token) => token === 'btn-primary' || token === 'btn-danger');
        if (variant && !tokens.includes('btn')) {
          offenders.push(relative(root, file) + '：' + value);
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});
