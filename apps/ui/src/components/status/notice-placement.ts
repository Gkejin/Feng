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

/**
 * 资料库、命令面板这类弹窗开着时，暗层盖住了输入框区，量出来会当成「输入框被盖住」退回默认位置、
 * 压在输入框上。弹窗开着时提示条本来就在暗层下面跟着压暗，所以位置原样不动，弹窗关了再重摆。
 */
export function holdPlacement(modalOpen: boolean): boolean {
  return modalOpen;
}

/** 页面上开着的弹窗暗层（各弹窗统一用 .dialog-overlay）。 */
export const MODAL_OVERLAY_SELECTOR = '.dialog-overlay';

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
  return {
    left: Math.round(center.left),
    width: Math.round(center.width),
    bottom,
  };
}

/**
 * 右栏抽屉开着时（中档、窄档的右栏是贴右边浮出来的抽屉），栈的右边收到抽屉左边缘，不伸进抽屉；
 * 没有抽屉、或栈本来就在抽屉左边时宽度原样返回。返回收过以后的宽度，不会小于 0。
 */
export function widthBesideDrawer(left: number, width: number, drawer: BoxRect | null): number {
  if (drawer === null || drawer.width <= 0 || drawer.height <= 0) return width;
  if (left + width <= drawer.left) return width;
  return Math.max(0, Math.floor(drawer.left - left));
}

/**
 * 左右两边的抽屉都让开（窄档左栏、中窄档右栏都是浮出来的抽屉）：左边收到左抽屉右边缘，
 * 右边收到右抽屉左边缘。没开的抽屉给 null。返回让开后的左边和宽度，宽度不会小于 0。
 */
export function spanBesideDrawers(
  left: number,
  width: number,
  drawers: { readonly left: BoxRect | null; readonly right: BoxRect | null },
): { readonly left: number; readonly width: number } {
  let start = left;
  let span = width;
  const leftDrawer = drawers.left;
  if (leftDrawer !== null && leftDrawer.width > 0 && leftDrawer.height > 0) {
    const edge = Math.ceil(leftDrawer.left + leftDrawer.width);
    if (edge > start) {
      span = Math.max(0, span - (edge - start));
      start = edge;
    }
  }
  return { left: start, width: widthBesideDrawer(start, span, drawers.right) };
}

function overlaps(a: BoxRect, b: BoxRect): boolean {
  return (
    a.left < b.left + b.width &&
    b.left < a.left + a.width &&
    a.top < b.top + b.height &&
    b.top < a.top + a.height
  );
}

/**
 * 栈不盖住插件出错条：栈的框（摆好后量到的）和哪条出错条叠上了，就把栈的底边抬到那条上沿再往上 8，
 * 抬完再看有没有叠上别的，直到谁也不叠。返回新的离窗底距离；本来就不叠时原样返回 bottom。
 * 抬到窗顶也放不下时不再抬，免得栈被推出窗外。
 */
export function liftAboveObstacles(
  stack: BoxRect,
  bottom: number,
  obstacles: readonly BoxRect[],
  viewportHeight: number,
): number {
  if (stack.width <= 0 || stack.height <= 0) return bottom;
  let box = stack;
  let next = bottom;
  for (let round = 0; round <= obstacles.length; round += 1) {
    const hit = obstacles.find((item) => item.width > 0 && item.height > 0 && overlaps(box, item));
    if (hit === undefined) return next;
    const lifted = Math.round(viewportHeight - hit.top + NOTICE_GAP);
    if (lifted + box.height >= viewportHeight || lifted <= next) return next;
    box = { ...box, top: box.top - (lifted - next) };
    next = lifted;
  }
  return next;
}
