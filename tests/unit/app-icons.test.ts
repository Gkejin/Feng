import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { buildIcons, render } from '../../scripts/build-icons.mjs';

const iconsDir = fileURLToPath(new URL('../../apps/shell/assets/icons/', import.meta.url));

function icoSizes(file: string): number[] {
  const buf = readFileSync(file);
  expect(buf.readUInt16LE(2)).toBe(1);
  const count = buf.readUInt16LE(4);
  return Array.from({ length: count }, (_, i) =>
    buf[6 + i * 16] === 0 ? 256 : (buf[6 + i * 16] ?? 0),
  );
}

describe('应用图标和托盘图标', () => {
  it('托盘图按 Windows 各缩放比例各有一张，像素尺寸对得上', () => {
    const expected: [string, number][] = [
      ['tray.png', 16],
      ['tray@1.25x.png', 20],
      ['tray@1.5x.png', 24],
      ['tray@2x.png', 32],
      ['tray@2.5x.png', 40],
      ['tray@3x.png', 48],
      ['tray@4x.png', 64],
    ];
    for (const [name, size] of expected) {
      const png = readFileSync(join(iconsDir, name));
      expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([size, size]);
    }
  });

  it('应用 ICO 至少有 16、24、32、48、256', () => {
    const sizes = icoSizes(join(iconsDir, 'app.ico'));
    for (const size of [16, 24, 32, 48, 256]) {
      expect(sizes).toContain(size);
    }
  });

  it('仓库里的图标和生成脚本当前的产物一致，改了脚本忘了重跑会在这里报出', () => {
    const fresh = mkdtempSync(join(tmpdir(), 'assistant-icons-'));
    buildIcons(fresh);
    for (const name of ['tray.png', 'tray@1.5x.png', 'tray@2x.png', 'app.ico', 'app-256.png']) {
      expect(readFileSync(join(fresh, name)).equals(readFileSync(join(iconsDir, name)))).toBe(true);
    }
    // 256 的图每像素采样 64 次，单跑约 1 秒；全量并行时机器忙，给到 30 秒。
  }, 30_000);

  it('16 像素托盘图的回风流线落在整像素上，不发虚', () => {
    const px = render(16);
    const alphaAt = (x: number, y: number): number => px[(y * 16 + x) * 4 + 3] ?? 0;
    const redAt = (x: number, y: number): number => px[(y * 16 + x) * 4] ?? 0;
    // 左上辅笔是浅青雾白 #DDECE7，中上与下方主流线是暖宣纸白 #F7F5EF；底板是黛青。
    expect(alphaAt(8, 2)).toBe(255);
    expect(redAt(8, 2)).toBeLessThan(0x80);
    expect(alphaAt(4, 4)).toBe(255);
    expect(redAt(4, 4)).toBe(0xdd);
    expect(alphaAt(6, 8)).toBe(255);
    expect(redAt(6, 8)).toBe(0xf7);
    expect(alphaAt(7, 11)).toBe(255);
    expect(redAt(7, 11)).toBe(0xf7);
  });
});
