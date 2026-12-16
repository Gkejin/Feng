/**
 * 矢量块改颜色：从 SVG 文本里找出用到的颜色（fill、stroke、stop-color，属性和 style 里的都算），
 * 按「旧色 → 新色」整份换掉。只认 #rgb、#rrggbb 和常见颜色名，渐变、图案引用（url(#…)）不动。
 */

const COLOR_PROPS = ['fill', 'stroke', 'stop-color', 'color'];
/** 常见颜色名对应的红绿蓝；写成数不写成色值，免得被当成界面配色。 */
const NAMED_RGB: Readonly<Record<string, readonly [number, number, number]>> = {
  black: [0, 0, 0],
  white: [255, 255, 255],
  red: [255, 0, 0],
  green: [0, 128, 0],
  blue: [0, 0, 255],
  yellow: [255, 255, 0],
  gray: [128, 128, 128],
  grey: [128, 128, 128],
  orange: [255, 165, 0],
  purple: [128, 0, 128],
};

/** 红绿蓝三个数写成 #rrggbb。 */
export function hexOfRgb(red: number, green: number, blue: number): string {
  return `#${[red, green, blue].map((part) => Math.round(part).toString(16).padStart(2, '0')).join('')}`;
}

/** 浏览器算出来的颜色（三个 0 到 255 的数）转成 #rrggbb，给颜色选择框当初值；认不得回 null。 */
export function hexOfCss(css: string): string | null {
  const parts =
    css
      .match(/\d+(?:\.\d+)?/gu)
      ?.slice(0, 3)
      .map(Number) ?? [];
  if (parts.length < 3) return normalizeColor(css);
  const [red = 0, green = 0, blue = 0] = parts;
  return hexOfRgb(red, green, blue);
}

/** 颜色写法统一成小写 #rrggbb；认不得的回 null。 */
export function normalizeColor(raw: string): string | null {
  const value = raw.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/u.test(value)) return value;
  if (/^#[0-9a-f]{3}$/u.test(value)) {
    return `#${[...value.slice(1)].map((char) => char + char).join('')}`;
  }
  const rgb = NAMED_RGB[value];
  return rgb === undefined ? null : hexOfRgb(...rgb);
}

const PROP_GROUP = COLOR_PROPS.join('|');
const ATTR = new RegExp(`\\b(${PROP_GROUP})\\s*=\\s*(["'])([^"']*)\\2`, 'giu');
const STYLE = new RegExp(`(^|[;{\\s"'])(${PROP_GROUP})\\s*:\\s*([^;"'}]+)`, 'giu');

/** SVG 里用到的颜色，按出现次数从多到少。 */
export function colorsIn(svg: string): string[] {
  const counts = new Map<string, number>();
  const add = (raw: string): void => {
    const color = normalizeColor(raw);
    if (color !== null) counts.set(color, (counts.get(color) ?? 0) + 1);
  };
  for (const match of svg.matchAll(ATTR)) add(match[3] ?? '');
  for (const match of svg.matchAll(STYLE)) add(match[3] ?? '');
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([color]) => color);
}

/** 把 SVG 里的颜色按表换掉；表里没有的原样留着。回新的 SVG 文本。 */
export function recolor(svg: string, swaps: ReadonlyMap<string, string>): string {
  const swap = (raw: string): string => {
    const color = normalizeColor(raw);
    if (color === null) return raw;
    return swaps.get(color) ?? raw;
  };
  return svg
    .replace(ATTR, (_all, prop: string, quote: string, value: string) => {
      return `${prop}=${quote}${swap(value)}${quote}`;
    })
    .replace(STYLE, (_all, lead: string, prop: string, value: string) => {
      return `${lead}${prop}:${swap(value)}`;
    });
}

/** data URL 里的 SVG 文本；不是 SVG 回 null。 */
export function svgTextOf(dataUrl: string): string | null {
  const comma = dataUrl.indexOf(',');
  if (!dataUrl.startsWith('data:image/svg+xml') || comma < 0) return null;
  const head = dataUrl.slice(0, comma);
  const body = dataUrl.slice(comma + 1);
  try {
    if (head.endsWith(';base64')) {
      const bytes = Uint8Array.from(atob(body), (char) => char.charCodeAt(0));
      return new TextDecoder().decode(bytes);
    }
    return decodeURIComponent(body);
  } catch {
    return null;
  }
}

/** 文本转 base64（按 UTF-8），交外壳落盘用。 */
export function base64OfText(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}
