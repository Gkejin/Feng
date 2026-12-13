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

/** 量截断用的几样：页面上的元素都有，单测里给假的。 */
export interface MeasuredText {
  readonly scrollWidth: number;
  readonly clientWidth: number;
  readonly scrollHeight: number;
  readonly clientHeight: number;
  readonly textContent: string | null;
}

/** 文字被截断（一行省略号、或溢出被藏起）时悬停要显示的全文；没截断、没字回 null。差 1 像素以内算没截断。 */
export function truncatedTitle(element: MeasuredText): string | null {
  const text = (element.textContent ?? '').replace(/\s+/gu, ' ').trim();
  if (text === '') return null;
  const clipped =
    element.scrollWidth > element.clientWidth + 1 ||
    element.scrollHeight > element.clientHeight + 1;
  return clipped ? text : null;
}

/**
 * 给一块区域里会被截断的文字补悬停全文：指针移到 selector 命中的元素上时量一次，截断了写 title，
 * 窗口放宽后不再截断就撤掉。自己带 title 的元素不动。返回解绑函数。
 */
export function attachTruncationTitles(root: HTMLElement, selector: string): () => void {
  const onOver = (event: PointerEvent): void => {
    const hit = event.target instanceof Element ? event.target.closest(selector) : null;
    if (!(hit instanceof HTMLElement) || !root.contains(hit)) return;
    const ours = hit.dataset['autoTitle'] === 'true';
    if (hit.hasAttribute('title') && !ours) return;
    const title = truncatedTitle(hit);
    if (title !== null) {
      hit.title = title;
      hit.dataset['autoTitle'] = 'true';
    } else if (ours) {
      hit.removeAttribute('title');
      delete hit.dataset['autoTitle'];
    }
  };
  root.addEventListener('pointerover', onOver);
  return () => root.removeEventListener('pointerover', onOver);
}
