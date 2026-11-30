export type LayoutMode = 'wide' | 'medium' | 'narrow';

export const WIDE_MIN = 1280;
export const MEDIUM_MIN = 1024;

/** 等效布局宽度只按文字缩放折算，系统 DPI 不进这条公式（规范 3.4）。 */
export function effectiveLayoutWidth(cssWidth: number, textScale = 1): number {
  return cssWidth / textScale;
}

export function layoutForWidth(cssWidth: number, textScale = 1): LayoutMode {
  const width = effectiveLayoutWidth(cssWidth, textScale);
  if (width >= WIDE_MIN) {
    return 'wide';
  }
  return width >= MEDIUM_MIN ? 'medium' : 'narrow';
}
