import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));

/** ICO 文件头里登记的各张图的边长；宽度字节写 0 表示 256。 */
function icoSizes(file: Buffer): number[] {
  const count = file.readUInt16LE(4);
  return Array.from({ length: count }, (_, index) => {
    const width = file[6 + index * 16] ?? 0;
    return width === 0 ? 256 : width;
  });
}

// 出包没配图标时 exe 用的是 Electron 默认图标：资源管理器、任务栏、开始菜单都不是风自己的（2026-11-28 出包日志查到）。
describe('出包的 exe 用风自己的图标', () => {
  it('build.win.icon 指向窗口也在用的那份 ICO，里面有 256 的大图', () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
      build: { win?: { icon?: string } };
    };
    expect(pkg.build.win?.icon).toBe('apps/shell/assets/icons/app.ico');
    const sizes = icoSizes(readFileSync(join(ROOT, pkg.build.win!.icon!)));
    // electron-builder 要求 Windows 图标至少有一张 256×256。
    expect(sizes).toContain(256);
    expect(sizes).toEqual(expect.arrayContaining([16, 24, 32, 48]));
  });
});
