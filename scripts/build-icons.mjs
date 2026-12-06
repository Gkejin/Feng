// 生成应用图标和托盘图标：node scripts/build-icons.mjs
// 产物写到 apps/shell/assets/icons/，生成结果随仓库提交，改图形时重跑本脚本。
//
// 图形（方向 C：沉稳黛青 · 抽象「风」回风流线）：黛青圆角底板上三条圆端流线——左上一条
// 轻风短笔，中上一条直行后向上回卷的主风线，下方一条直行后向下回卷的伴风线，用等粗线条
// 和回卷弧同时表达「风」与多股风势并行。
// 依据（2026-12-03 方向稿，规格见记忆仓库「项目/风/调研/界面参考/应用图标/应用图标.md」）：
// - 托盘按缩放比例要 16/20/24/32/40/48/64；应用图标至少 16/24/32/48/256。
//   https://learn.microsoft.com/en-us/windows/apps/design/iconography/app-icon-construction
// - 小尺寸不能直接从大图缩，要单独对齐像素、放大关键细节。
//   https://learn.microsoft.com/en-us/windows/win32/uxguide/vis-icons
// - 48 网格；渐变最多一两级；至少一半面积在浅色和深色主题下都过 3:1 对比度。
//   https://learn.microsoft.com/en-us/windows/apps/design/iconography/app-icon-design
// - Windows 托盘不用 ICO（Electron 会取成 256 那张），改用带 @倍率 后缀的 PNG。
//   https://www.electronjs.org/docs/latest/api/tray
//
// 小尺寸（16/20/24/32）各写一套对齐到整像素的坐标；40 以上用 48 网格等比放大。
// 光栅化用每像素 8×8 次采样求覆盖率，不依赖任何图形库。

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'apps/shell/assets/icons');

// 方向 C：黛青底板自上而下浅深一级渐变；主流线暖宣纸白，左上辅笔浅青雾白。
const PLATE_TOP = [0x4e, 0x8a, 0x82];
const PLATE_BOTTOM = [0x3d, 0x73, 0x6c];
const MAIN = [0xf7, 0xf5, 0xef];
const ACCENT = [0xdd, 0xec, 0xe7];

// 每个网格一套几何：plate 底板；accent 左上辅笔；main 中上主风线（直线 + 上回弧）；
// lower 下方伴风线（直线 + 下回弧）。stroke 用 hw 作半宽，圆端帽；arc 角度为屏幕坐标系度数。
const GRIDS = {
  16: {
    plate: { x0: 0, y0: 0, x1: 16, y1: 16, r: 3.5 },
    accent: { x0: 3.6, y0: 4.8, x1: 6.2, y1: 4.8, hw: 0.78 },
    main: {
      x0: 3.2,
      y0: 8.2,
      x1: 10.4,
      y1: 8.2,
      hw: 0.78,
      arc: { cx: 10.4, cy: 6.2, r: 2.0, a0: 90, a1: -120 },
    },
    lower: {
      x0: 4.4,
      y0: 11.4,
      x1: 10.0,
      y1: 11.4,
      hw: 0.78,
      arc: { cx: 10.0, cy: 12.6, r: 1.2, a0: -90, a1: 75 },
    },
  },
  20: {
    plate: { x0: 0, y0: 0, x1: 20, y1: 20, r: 4.6 },
    accent: { x0: 5.08, y0: 5.83, x1: 8.17, y1: 5.83, hw: 0.833 },
    main: {
      x0: 4.33,
      y0: 9.08,
      x1: 13.0,
      y1: 9.08,
      hw: 0.833,
      arc: { cx: 13.0, cy: 7.08, r: 2.0, a0: 90, a1: -140 },
    },
    lower: {
      x0: 5.67,
      y0: 12.0,
      x1: 12.0,
      y1: 12.0,
      hw: 0.833,
      arc: { cx: 12.0, cy: 13.46, r: 1.458, a0: -90, a1: 130 },
    },
  },
  24: {
    plate: { x0: 0, y0: 0, x1: 24, y1: 24, r: 5.2 },
    accent: { x0: 6.1, y0: 7.0, x1: 9.8, y1: 7.0, hw: 1.0 },
    main: {
      x0: 5.2,
      y0: 10.9,
      x1: 15.6,
      y1: 10.9,
      hw: 1.0,
      arc: { cx: 15.6, cy: 8.5, r: 2.4, a0: 90, a1: -140 },
    },
    lower: {
      x0: 6.8,
      y0: 14.4,
      x1: 14.4,
      y1: 14.4,
      hw: 1.0,
      arc: { cx: 14.4, cy: 16.15, r: 1.75, a0: -90, a1: 130 },
    },
  },
  32: {
    plate: { x0: 1, y0: 1, x1: 31, y1: 31, r: 6.8 },
    accent: { x0: 7.4, y0: 10.0, x1: 12.8, y1: 10.0, hw: 1.42 },
    main: {
      x0: 6.8,
      y0: 15.6,
      x1: 20.8,
      y1: 15.6,
      hw: 1.42,
      arc: { cx: 20.8, cy: 12.4, r: 3.2, a0: 90, a1: -135 },
    },
    lower: {
      x0: 8.8,
      y0: 20.8,
      x1: 19.4,
      y1: 20.8,
      hw: 1.42,
      arc: { cx: 19.4, cy: 23.4, r: 2.6, a0: -90, a1: 125 },
    },
  },
  48: {
    plate: { x0: 2, y0: 2, x1: 46, y1: 46, r: 10 },
    accent: { x0: 12.2, y0: 14.0, x1: 19.6, y1: 14.0, hw: 2.0 },
    main: {
      x0: 10.4,
      y0: 21.8,
      x1: 31.2,
      y1: 21.8,
      hw: 2.0,
      arc: { cx: 31.2, cy: 17.0, r: 4.8, a0: 90, a1: -140 },
    },
    lower: {
      x0: 13.6,
      y0: 28.8,
      x1: 28.8,
      y1: 28.8,
      hw: 2.0,
      arc: { cx: 28.8, cy: 32.3, r: 3.5, a0: -90, a1: 130 },
    },
  },
};

function gridFor(size) {
  if (GRIDS[size] !== undefined) {
    return { g: GRIDS[size], scale: 1 };
  }
  return { g: GRIDS[48], scale: size / 48 };
}

function inRoundRect(x, y, { x0, y0, x1, y1, r }) {
  if (x < x0 || x > x1 || y < y0 || y > y1) return false;
  const cx = Math.min(Math.max(x, x0 + r), x1 - r);
  const cy = Math.min(Math.max(y, y0 + r), y1 - r);
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
}

function inCapsule(x, y, { x0, y0, x1, y1, hw }) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return (x - x0) ** 2 + (y - y0) ** 2 <= hw * hw;
  let t = ((x - x0) * dx + (y - y0) * dy) / len2;
  t = Math.min(1, Math.max(0, t));
  const px = x0 + t * dx;
  const py = y0 + t * dy;
  return (x - px) ** 2 + (y - py) ** 2 <= hw * hw;
}

function inArc(x, y, { cx, cy, r, a0, a1 }, hw) {
  const dx = x - cx;
  const dy = y - cy;
  const d2 = dx * dx + dy * dy;
  const inner = r - hw;
  const outer = r + hw;
  if (d2 < inner * inner || d2 > outer * outer) return false;
  const a = (Math.atan2(dy, dx) * 180) / Math.PI;
  const delta = a1 - a0;
  if (delta >= 0) {
    if ((((a - a0) % 360) + 360) % 360 <= delta) return true;
  } else if ((((a0 - a) % 360) + 360) % 360 <= -delta) {
    return true;
  }
  // 两端圆帽，弧尾才不会切成直角。
  const rad0 = (a0 * Math.PI) / 180;
  const rad1 = (a1 * Math.PI) / 180;
  const x0 = cx + r * Math.cos(rad0);
  const y0 = cy + r * Math.sin(rad0);
  const x1 = cx + r * Math.cos(rad1);
  const y1 = cy + r * Math.sin(rad1);
  return (x - x0) ** 2 + (y - y0) ** 2 <= hw * hw || (x - x1) ** 2 + (y - y1) ** 2 <= hw * hw;
}

function inStroke(x, y, s) {
  if (inCapsule(x, y, s)) return true;
  return s.arc !== undefined && inArc(x, y, s.arc, s.hw);
}

/** 一个采样点的颜色，[r,g,b,a]，a 取 0..1；按从上到下的图层取第一层命中的。 */
function sample(x, y, g) {
  if (!inRoundRect(x, y, g.plate)) return [0, 0, 0, 0];
  if (inStroke(x, y, g.main)) return [...MAIN, 1];
  if (inStroke(x, y, g.lower)) return [...MAIN, 1];
  if (inCapsule(x, y, g.accent)) return [...ACCENT, 1];
  const t = (y - g.plate.y0) / (g.plate.y1 - g.plate.y0);
  const base = PLATE_TOP.map((c, i) => c + (PLATE_BOTTOM[i] - c) * t);
  return [...base, 1];
}

const SS = 8;

/** 渲染成 RGBA 字节，按行从上到下。 */
function render(size) {
  const { g, scale } = gridFor(size);
  const px = new Uint8Array(size * size * 4);
  for (let py = 0; py < size; py += 1) {
    for (let pxi = 0; pxi < size; pxi += 1) {
      let r = 0;
      let gg = 0;
      let b = 0;
      let a = 0;
      for (let sy = 0; sy < SS; sy += 1) {
        for (let sx = 0; sx < SS; sx += 1) {
          const x = (pxi + (sx + 0.5) / SS) / scale;
          const y = (py + (sy + 0.5) / SS) / scale;
          const [cr, cg, cb, ca] = sample(x, y, g);
          r += cr * ca;
          gg += cg * ca;
          b += cb * ca;
          a += ca;
        }
      }
      const i = (py * size + pxi) * 4;
      const n = SS * SS;
      px[i + 3] = Math.round((a / n) * 255);
      if (a > 0) {
        px[i] = Math.round(r / a);
        px[i + 1] = Math.round(gg / a);
        px[i + 2] = Math.round(b / a);
      }
    }
  }
  return px;
}

function pngChunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])) >>> 0, 0);
  return Buffer.concat([head, data, crc]);
}

function encodePng(size, rgba, height = size) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const raw = Buffer.alloc(height * (size * 4 + 1));
  for (let y = 0; y < height; y += 1) {
    raw[y * (size * 4 + 1)] = 0;
    Buffer.from(rgba.buffer, y * size * 4, size * 4).copy(raw, y * (size * 4 + 1) + 1);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/** ICO 里 256 以下的尺寸存 32 位位图（BGRA、自下而上、带 1 位透明掩码），256 存 PNG，照 vis-icons 页的建议。 */
function encodeDib(size, rgba) {
  const header = Buffer.alloc(40);
  header.writeUInt32LE(40, 0);
  header.writeInt32LE(size, 4);
  header.writeInt32LE(size * 2, 8);
  header.writeUInt16LE(1, 12);
  header.writeUInt16LE(32, 14);
  const pixels = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    const src = (size - 1 - y) * size * 4;
    for (let x = 0; x < size; x += 1) {
      const s = src + x * 4;
      const d = (y * size + x) * 4;
      pixels[d] = rgba[s + 2];
      pixels[d + 1] = rgba[s + 1];
      pixels[d + 2] = rgba[s];
      pixels[d + 3] = rgba[s + 3];
    }
  }
  const maskRow = Math.ceil(size / 32) * 4;
  const mask = Buffer.alloc(maskRow * size);
  for (let y = 0; y < size; y += 1) {
    const src = (size - 1 - y) * size * 4;
    for (let x = 0; x < size; x += 1) {
      if (rgba[src + x * 4 + 3] === 0) {
        mask[y * maskRow + (x >> 3)] |= 0x80 >> (x & 7);
      }
    }
  }
  return Buffer.concat([header, pixels, mask]);
}

function encodeIco(sizes) {
  const images = sizes.map((size) => {
    const rgba = render(size);
    return { size, data: size >= 256 ? encodePng(size, rgba) : encodeDib(size, rgba) };
  });
  const dir = Buffer.alloc(6 + images.length * 16);
  dir.writeUInt16LE(0, 0);
  dir.writeUInt16LE(1, 2);
  dir.writeUInt16LE(images.length, 4);
  let offset = dir.length;
  images.forEach(({ size, data }, i) => {
    const e = 6 + i * 16;
    dir[e] = size >= 256 ? 0 : size;
    dir[e + 1] = size >= 256 ? 0 : size;
    dir.writeUInt16LE(1, e + 4);
    dir.writeUInt16LE(32, e + 6);
    dir.writeUInt32LE(data.length, e + 8);
    dir.writeUInt32LE(offset, e + 12);
    offset += data.length;
  });
  return Buffer.concat([dir, ...images.map((image) => image.data)]);
}

// 托盘图按缩放比例分文件：tray.png 是 100%，其余带 @倍率 后缀，Electron 读 tray.png 时会把同目录的倍率图一起读进来，
// 按显示缩放挑对应的那张，各尺寸单独对齐过的像素都用得上。
// 不用 ICO 是因为 2026-11-20 实测：Electron 读只有 16 到 64 的 ICO，读出来是一张 256 的图，小尺寸的手工对齐全丢了。
// 倍率后缀的写法见 https://www.electronjs.org/docs/latest/api/native-image 「High Resolution Image」。
export const TRAY_SCALES = [
  [16, ''],
  [20, '@1.25x'],
  [24, '@1.5x'],
  [32, '@2x'],
  [40, '@2.5x'],
  [48, '@3x'],
  [64, '@4x'],
];
export const APP_SIZES = [16, 20, 24, 32, 40, 48, 64, 256];

export function buildIcons(dir = outDir) {
  mkdirSync(dir, { recursive: true });
  for (const [size, suffix] of TRAY_SCALES) {
    writeFileSync(join(dir, `tray${suffix}.png`), encodePng(size, render(size)));
  }
  writeFileSync(join(dir, 'app.ico'), encodeIco(APP_SIZES));
  // 256 的 PNG 给安装包和关于页用；其余尺寸都在 ICO 里。
  writeFileSync(join(dir, 'app-256.png'), encodePng(256, render(256)));
}

export { render, encodePng };

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) {
  buildIcons();
  console.log(`图标已生成：${outDir}`);
}
