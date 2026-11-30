// 生成应用图标和托盘图标：node scripts/build-icons.mjs
// 产物写到 apps/shell/assets/icons/，生成结果随仓库提交，改图形时重跑本脚本。
//
// 图形：蓝色圆角底板上一个白色对话气泡，气泡里三个圆点代表群里的几个成员。
// 依据（2026-11-20 收集，要点并入托盘和应用图标设计结论）：
// - 托盘按缩放比例要 16/20/24/32/40/48/64；应用图标至少 16/24/32/48/256。
//   https://learn.microsoft.com/en-us/windows/apps/design/iconography/app-icon-construction
// - 小尺寸不能直接从大图缩，要单独对齐像素、放大关键细节。
//   https://learn.microsoft.com/en-us/windows/win32/uxguide/vis-icons
// - 48 网格；渐变最多一两级；至少一半面积在浅色和深色主题下都过 3:1 对比度。
//   https://learn.microsoft.com/en-us/windows/apps/design/iconography/app-icon-design
// - Windows 托盘建议用 ICO。https://www.electronjs.org/docs/latest/api/tray
//
// 小尺寸（16/20/24/32）各写一套对齐到整像素的坐标；40 以上用 48 网格等比放大。
// 光栅化用每像素 8×8 次采样求覆盖率，不依赖任何图形库。

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'apps/shell/assets/icons');

// 颜色取自 apps/ui/src/styles/tokens.css 的强调色，底板上浅下深一级渐变。
const PLATE_TOP = [0x4a, 0x7b, 0xe3];
const PLATE_BOTTOM = [0x2b, 0x57, 0xc7];
const DOT = [0x2f, 0x5c, 0xcf];
const BUBBLE = [0xff, 0xff, 0xff];
const SHADOW = [0x16, 0x34, 0x8a];

// 每个网格一套几何：plate 底板，bubble 气泡主体，tail 气泡尾巴（三角形），dots 三个圆点，shadow 气泡投影偏移。
const GRIDS = {
  16: {
    plate: { x0: 0, y0: 0, x1: 16, y1: 16, r: 3.5 },
    bubble: { x0: 3, y0: 3, x1: 13, y1: 11, r: 2.5 },
    tail: [
      [4.5, 10],
      [4, 13.5],
      [8, 10.5],
    ],
    dots: { cy: 7, xs: [5, 8, 11], r: 1 },
  },
  20: {
    plate: { x0: 0, y0: 0, x1: 20, y1: 20, r: 4.5 },
    bubble: { x0: 3, y0: 3, x1: 17, y1: 13, r: 3 },
    tail: [
      [4.5, 12],
      [4, 16.5],
      [9, 12.5],
    ],
    dots: { cy: 8, xs: [6, 10, 14], r: 1 },
  },
  24: {
    plate: { x0: 0, y0: 0, x1: 24, y1: 24, r: 5 },
    bubble: { x0: 4, y0: 4, x1: 21, y1: 17, r: 3.5 },
    tail: [
      [6, 16],
      [5.5, 20.5],
      [11, 16.5],
    ],
    dots: { cy: 10.5, xs: [7.5, 12.5, 17.5], r: 1.5 },
  },
  32: {
    plate: { x0: 0, y0: 0, x1: 32, y1: 32, r: 7 },
    bubble: { x0: 6, y0: 6, x1: 26, y1: 22, r: 5 },
    tail: [
      [8, 20],
      [7.5, 27],
      [15, 21],
    ],
    dots: { cy: 14, xs: [10, 16, 22], r: 2 },
  },
  48: {
    plate: { x0: 1, y0: 1, x1: 47, y1: 47, r: 10 },
    bubble: { x0: 10, y0: 11, x1: 38, y1: 32, r: 7.5 },
    tail: [
      [14, 30],
      [13, 38.5],
      [22, 31.5],
    ],
    dots: { cy: 21.5, xs: [17, 24, 31], r: 2.5 },
    shadow: 1,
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

function inTriangle(x, y, [[ax, ay], [bx, by], [cx, cy]]) {
  const s1 = (bx - ax) * (y - ay) - (by - ay) * (x - ax);
  const s2 = (cx - bx) * (y - by) - (cy - by) * (x - bx);
  const s3 = (ax - cx) * (y - cy) - (ay - cy) * (x - cx);
  return (s1 >= 0 && s2 >= 0 && s3 >= 0) || (s1 <= 0 && s2 <= 0 && s3 <= 0);
}

function inBubble(x, y, g) {
  return inRoundRect(x, y, g.bubble) || inTriangle(x, y, g.tail);
}

function inDot(x, y, { cy, xs, r }) {
  return xs.some((cx) => (x - cx) ** 2 + (y - cy) ** 2 <= r * r);
}

/** 一个采样点的颜色，[r,g,b,a]，a 取 0..1；按从上到下的图层取第一层命中的。 */
function sample(x, y, g) {
  if (!inRoundRect(x, y, g.plate)) return [0, 0, 0, 0];
  if (inDot(x, y, g.dots)) return [...DOT, 1];
  if (inBubble(x, y, g)) return [...BUBBLE, 1];
  const t = (y - g.plate.y0) / (g.plate.y1 - g.plate.y0);
  const base = PLATE_TOP.map((c, i) => c + (PLATE_BOTTOM[i] - c) * t);
  if (g.shadow !== undefined && inBubble(x, y - g.shadow, g)) {
    // 气泡下方一道很淡的投影，只在 40 以上的尺寸画，小尺寸画了会糊。
    return [...base.map((c, i) => c * 0.72 + SHADOW[i] * 0.28), 1];
  }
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
