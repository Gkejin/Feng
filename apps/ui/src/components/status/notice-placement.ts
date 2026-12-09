/**
 * 提示条栈放哪：贴在中栏输入框区上沿再往上 8，横向在中栏里居中；没有输入框区（整页盖住、
 * 独立页、还没挂上）时返回 null，退回 CSS 里的默认位置（状态栏上方 8、整窗居中）。
 * 规格见记忆仓库 项目/风/调研/界面参考/提示条位置/提示条位置.md 第 3 节（A 方案）。
 */

export interface BoxRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export interface StackPlacement {
  readonly left: number;
  readonly width: number;
  readonly bottom: number;
}

/** 栈底边离输入框区上沿的距离，和 --space-2 一样。 */
export const NOTICE_GAP = 8;

/**
 * 输入框区和中栏都量得到、而且输入框区确实露在外面时，算出栈的左边、宽度和离窗底的距离。
 * visible 为 false 表示输入框区被整页盖住了（设置页、插件整页），这时也退回默认位置。
 */
export function noticePlacement(
  composer: BoxRect | null,
  center: BoxRect | null,
  viewportHeight: number,
  visible: boolean,
): StackPlacement | null {
  if (composer === null || center === null || !visible) return null;
  if (composer.width <= 0 || composer.height <= 0 || center.width <= 0) return null;
  const bottom = Math.round(viewportHeight - composer.top + NOTICE_GAP);
  if (bottom <= 0 || bottom >= viewportHeight) return null;
  return { left: Math.round(center.left), width: Math.round(center.width), bottom };
}
