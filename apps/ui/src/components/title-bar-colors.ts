/** 顶栏右侧的三个窗口按钮由 Windows 画；主题一换，把顶栏的底色和字色报给主进程，按钮跟着换。 */

function hexOf(css: string): string | null {
  const m = /rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)(?:[\s,/]+([\d.]+%?))?\s*\)/u.exec(css);
  if (m === null) return null;
  const alpha =
    m[4] === undefined ? 1 : m[4].endsWith('%') ? Number.parseFloat(m[4]) / 100 : Number(m[4]);
  const part = (value: number) =>
    Math.max(0, Math.min(255, Math.round(value)))
      .toString(16)
      .padStart(2, '0');
  return `#${part(Number(m[1]))}${part(Number(m[2]))}${part(Number(m[3]))}${alpha >= 1 ? '' : part(alpha * 255)}`;
}

/** 顶栏自己是透明的，往上找第一层有底色的，就是窗口按钮该用的底色。 */
function backgroundOf(element: Element | null): string | null {
  for (let node = element; node !== null; node = node.parentElement) {
    const hex = hexOf(getComputedStyle(node).backgroundColor);
    if (hex !== null && hex.length === 7) return hex;
  }
  return hexOf(getComputedStyle(document.body).backgroundColor);
}

export function reportTitleBarColors(titlebar: Element | null): void {
  const app = window.fengApp;
  if (titlebar === null || typeof app?.setTitleBarColors !== 'function') return;
  const color = backgroundOf(titlebar);
  const symbolColor = hexOf(getComputedStyle(titlebar).color);
  if (color === null || symbolColor === null) return;
  app.setTitleBarColors({ color, symbolColor: symbolColor.slice(0, 7) });
}

/** 根元素的属性（主题、深浅色）或 <head> 里的样式表一变就重报；返回停止监听的函数。 */
export function watchTitleBarColors(titlebar: Element | null): () => void {
  if (titlebar === null) return () => undefined;
  let frame = 0;
  const report = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => reportTitleBarColors(titlebar));
  };
  report();
  const observer = new MutationObserver(report);
  observer.observe(document.documentElement, { attributes: true });
  observer.observe(document.head, { childList: true, subtree: true, characterData: true });
  const media = window.matchMedia('(prefers-color-scheme: dark)');
  media.addEventListener('change', report);
  return () => {
    cancelAnimationFrame(frame);
    observer.disconnect();
    media.removeEventListener('change', report);
  };
}
