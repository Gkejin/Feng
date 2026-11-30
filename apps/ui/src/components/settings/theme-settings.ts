import {
  DEFAULT_THEME_PACKAGE,
  THEME_MODES,
  THEME_PACKAGES,
  type ThemeMode,
  type ThemePackage,
} from '@feng/contracts';

export interface ResolvedAppearance {
  readonly mode: Exclude<ThemeMode, 'system'>;
  readonly packageId: ThemePackage;
}

/** 间距疏密：标准不写进覆盖，紧凑和宽松按比例缩放当前主题包自己的间距。 */
export type ThemeDensity = 'compact' | 'comfortable';

export const DENSITY_SCALE: Readonly<Record<ThemeDensity, number>> = {
  compact: 0.8,
  comfortable: 1.2,
};

/** 参与疏密缩放的间距令牌；三套主题包各有自己的取值，这里只按比例放大缩小。 */
export const SPACE_TOKENS = [
  '--space-1',
  '--space-2',
  '--space-3',
  '--space-4',
  '--space-6',
  '--space-8',
  '--space-10',
  '--space-12',
] as const;

/** 跟着圆角一起按比例变的令牌：以 --radius-md 为准，药丸形 --radius-pill 不动。 */
export const RADIUS_TOKENS = ['--radius-xs', '--radius-sm', '--radius-md', '--radius-lg'] as const;

/** 能调的三种颜色和它们对应的令牌。 */
export const COLOR_TOKENS = {
  accent: '--c-accent',
  canvas: '--c-canvas',
  foreground: '--c-fg',
} as const;

export type ThemeColorKey = keyof typeof COLOR_TOKENS;

export const THEME_COLOR_KEYS = Object.keys(COLOR_TOKENS) as readonly ThemeColorKey[];

export type ThemeColors = Readonly<Partial<Record<ThemeColorKey, string>>>;

/** 旧格式的颜色不分主题包和明暗，读进来记在这一格，对每一套都生效。 */
export const ALL_THEMES_SCOPE = '*';

export interface ThemeOverrides {
  /**
   * 颜色按「主题包.明暗」分开存，键是 themeScope 的结果：同一个背景色放进深色会把字盖住，
   * 所以在浅色里改的颜色只用在浅色。
   */
  readonly colors?: Readonly<Record<string, ThemeColors>>;
  readonly radius?: number;
  readonly density?: ThemeDensity;
}

/** 颜色覆盖存在哪一格：哪套主题包的哪种明暗。 */
export function themeScope(packageId: ThemePackage, mode: Exclude<ThemeMode, 'system'>): string {
  return `${packageId}.${mode}`;
}

const SCOPES: ReadonlySet<string> = new Set([
  ALL_THEMES_SCOPE,
  ...THEME_PACKAGES.flatMap((id) => [themeScope(id, 'light'), themeScope(id, 'dark')]),
]);

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function color(value: unknown): value is string {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
}

function parseColors(value: unknown): ThemeColors {
  const source = record(value);
  const colors: Partial<Record<ThemeColorKey, string>> = {};
  for (const key of THEME_COLOR_KEYS) {
    const item = source[key];
    if (color(item)) colors[key] = item.toLowerCase();
  }
  return colors;
}

export function parseThemeOverrides(value: unknown): ThemeOverrides {
  let parsed: unknown;
  try {
    parsed = typeof value === 'string' ? JSON.parse(value) : value;
  } catch {
    return {};
  }
  const source = record(parsed);
  const colors: Record<string, ThemeColors> = {};
  // 旧格式把颜色直接写在最外层，对每一套都生效。
  const legacy = parseColors(source);
  if (Object.keys(legacy).length > 0) colors[ALL_THEMES_SCOPE] = legacy;
  for (const [scope, entry] of Object.entries(record(source['colors']))) {
    if (!SCOPES.has(scope)) continue;
    const parsedColors = parseColors(entry);
    if (Object.keys(parsedColors).length === 0) continue;
    colors[scope] = { ...colors[scope], ...parsedColors };
  }
  return {
    ...(Object.keys(colors).length > 0 ? { colors } : {}),
    ...(typeof source['radius'] === 'number' && source['radius'] >= 0 && source['radius'] <= 24
      ? { radius: Math.round(source['radius']) }
      : {}),
    ...(source['density'] === 'compact' || source['density'] === 'comfortable'
      ? { density: source['density'] }
      : {}),
  };
}

/** 存回设置的文本：什么都没覆盖时存空串，和出厂值一样，设置页不标「已改」。 */
export function serializeThemeOverrides(overrides: ThemeOverrides): string {
  return Object.keys(overrides).length === 0 ? '' : JSON.stringify(overrides);
}

/** 这一套主题实际用的覆盖颜色：对每套都生效的旧颜色打底，这一套自己改的盖在上面。 */
export function colorsFor(overrides: ThemeOverrides, scope: string): ThemeColors {
  return {
    ...overrides.colors?.[ALL_THEMES_SCOPE],
    ...(scope === ALL_THEMES_SCOPE ? {} : overrides.colors?.[scope]),
  };
}

/** 改这一套主题的一种颜色，别的主题和别的颜色不动。 */
export function withColor(
  overrides: ThemeOverrides,
  scope: string,
  key: ThemeColorKey,
  value: string,
): ThemeOverrides {
  return {
    ...overrides,
    colors: { ...overrides.colors, [scope]: { ...overrides.colors?.[scope], [key]: value } },
  };
}

/** 换间距疏密：标准就把这一项从覆盖里拿掉，不写「standard」。 */
export function withDensity(overrides: ThemeOverrides, value: string): ThemeOverrides {
  const next: { -readonly [K in keyof ThemeOverrides]: ThemeOverrides[K] } = { ...overrides };
  delete next.density;
  return value === 'compact' || value === 'comfortable' ? { ...next, density: value } : next;
}

/** 「0.75rem」「12px」这类长度乘上比例；认不出的长度原样不动。 */
export function scaleLength(value: string, factor: number): string | undefined {
  const match = /^\s*(\d+(?:\.\d+)?)(rem|px|em)\s*$/u.exec(value);
  if (match === null) return undefined;
  const scaled = Math.round(Number(match[1]) * factor * 10000) / 10000;
  return `${scaled}${match[2]}`;
}

/** 「10px」读成 10；不是像素写法的给 undefined。 */
export function pixelsOf(value: string): number | undefined {
  const match = /^\s*(\d+(?:\.\d+)?)px\s*$/u.exec(value);
  return match === null ? undefined : Number(match[1]);
}

/**
 * 覆盖换算成令牌取值：有值的写上，undefined 的撤掉回到主题包。
 * readToken 读当前主题包的原值，间距和圆角按它等比缩放；不给就只写 --radius-md，不缩放间距。
 * 宿主页面和插件面板共用这一份换算，两边看到的一样。
 */
export function overrideTokens(
  overrides: ThemeOverrides,
  scope: string,
  readToken?: (name: string) => string,
): Record<string, string | undefined> {
  const tokens: Record<string, string | undefined> = {};
  for (const token of SPACE_TOKENS) {
    tokens[token] =
      overrides.density === undefined || readToken === undefined
        ? undefined
        : scaleLength(readToken(token), DENSITY_SCALE[overrides.density]);
  }
  const radius = overrides.radius;
  const baseRadius = readToken === undefined ? undefined : pixelsOf(readToken('--radius-md'));
  for (const token of RADIUS_TOKENS) {
    if (radius === undefined) {
      tokens[token] = undefined;
    } else if (token === '--radius-md') {
      tokens[token] = `${radius}px`;
    } else {
      const own = readToken === undefined ? undefined : pixelsOf(readToken(token));
      tokens[token] =
        own === undefined || baseRadius === undefined || baseRadius === 0
          ? undefined
          : `${Math.round((own * radius) / baseRadius)}px`;
    }
  }
  const colors = colorsFor(overrides, scope);
  for (const key of THEME_COLOR_KEYS) tokens[COLOR_TOKENS[key]] = colors[key];
  return tokens;
}

/**
 * 把令牌的实际取值换成取色框认的六位十六进制；三位简写和 rgb、rgba 两种函数写法都认，认不出给空串。
 * 取色框没改过时显示当前主题包的真实颜色，不在代码里写死某一套的色值。
 */
export function cssColorToHex(value: string): string {
  const text = value.trim().toLowerCase();
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(text);
  if (short !== null)
    return (
      '#' +
      short
        .slice(1)
        .map((digit) => digit + digit)
        .join('')
    );
  if (/^#[0-9a-f]{6}$/.test(text)) return text;
  const rgb = /^rgba?\(\s*(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})/.exec(text);
  if (rgb === null) return '';
  const channels = rgb.slice(1, 4).map(Number);
  if (channels.some((channel) => channel > 255)) return '';
  return '#' + channels.map((channel) => channel.toString(16).padStart(2, '0')).join('');
}

function luminance(hex: string): number {
  const [red = 0, green = 0, blue = 0] = [1, 3, 5].map((start) => {
    const channel = Number.parseInt(hex.slice(start, start + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

/** 两种颜色的对比度（WCAG 2 的算法，1 到 21）；有一个不是六位十六进制就给 null。 */
export function contrastRatio(first: string, second: string): number | null {
  if (!color(first) || !color(second)) return null;
  const [light, dark] = [luminance(first), luminance(second)].sort((a, b) => b - a) as [
    number,
    number,
  ];
  return (light + 0.05) / (dark + 0.05);
}

/** 正文字号的对比度底线（WCAG 2 AA）。 */
export const MIN_TEXT_CONTRAST = 4.5;

export interface ApplyThemeOverridesOptions {
  /** 当前是哪套主题包的哪种明暗（themeScope 的结果）；不给就只套对每套都生效的旧颜色。 */
  readonly scope?: string;
  /** 读当前主题包的令牌原值（先撤掉覆盖再读）；不给就不做间距和圆角的等比缩放。 */
  readonly readToken?: (name: string) => string;
}

export function applyThemeOverrides(
  target: { readonly style: Pick<CSSStyleDeclaration, 'setProperty' | 'removeProperty'> },
  value: unknown,
  options: ApplyThemeOverridesOptions = {},
): void {
  // 先撤掉要按比例算的令牌，readToken 才读得到主题包自己的原值。
  for (const token of [...SPACE_TOKENS, ...RADIUS_TOKENS]) target.style.removeProperty(token);
  const tokens = overrideTokens(
    parseThemeOverrides(value),
    options.scope ?? ALL_THEMES_SCOPE,
    options.readToken,
  );
  for (const [property, next] of Object.entries(tokens)) {
    if (next === undefined) target.style.removeProperty(property);
    else target.style.setProperty(property, next);
  }
}

/** 旧值或坏值都退回默认包与 system；明暗解析不写 DOM，便于单测逐套核对。 */
export function resolveAppearance(
  modeValue: unknown,
  packageValue: unknown,
  systemDark: boolean,
): ResolvedAppearance {
  const mode = THEME_MODES.includes(modeValue as ThemeMode) ? (modeValue as ThemeMode) : 'system';
  const packageId = THEME_PACKAGES.includes(packageValue as ThemePackage)
    ? (packageValue as ThemePackage)
    : DEFAULT_THEME_PACKAGE;
  return {
    mode: mode === 'system' ? (systemDark ? 'dark' : 'light') : mode,
    packageId,
  };
}
