/** 风自己画顶栏：系统那条标题栏去掉，只留三个窗口按钮叠在顶栏右侧。 */

/** 页面报顶栏颜色用的通道：主题一换，三个窗口按钮的底色和图标色跟着换。 */
export const TITLE_BAR_COLORS_CHANNEL = 'window:title-bar-colors';

/** 和页面 .titlebar 的高度一致。 */
export const TITLE_BAR_HEIGHT = 40;

export interface TitleBarColors {
  readonly color: string;
  readonly symbolColor: string;
}

const HEX = /^#[0-9a-f]{6}([0-9a-f]{2})?$/iu;

/** 只收两个十六进制颜色；别的一概不认，页面传什么都不能让主进程出错。 */
export function titleBarColorsOf(payload: unknown): TitleBarColors | null {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return null;
  const record = payload as Record<string, unknown>;
  const color = record['color'];
  const symbolColor = record['symbolColor'];
  if (typeof color !== 'string' || typeof symbolColor !== 'string') return null;
  if (!HEX.test(color) || !HEX.test(symbolColor)) return null;
  return { color, symbolColor };
}
