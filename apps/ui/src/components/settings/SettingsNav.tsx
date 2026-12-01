import { useEffect, useRef, useState, type RefObject } from 'react';

interface NavItem {
  readonly text: string;
  readonly heading: HTMLElement;
}

/** 标题离吸顶区底边留的空，和各节标题上方留白一致。 */
const HEADING_GAP = 16;

function stickyHeight(root: HTMLElement): number {
  return root.querySelector<HTMLElement>('.settings-sticky')?.offsetHeight ?? 0;
}

/** 节的名字：标题里还挂着「本组已改 N 项」「恢复本组默认」这类小字，只取名字本身。 */
function nameOf(heading: HTMLElement): string {
  const first = heading.firstElementChild;
  return ((first !== null ? first.textContent : heading.textContent) ?? '').trim();
}

function headingsOf(root: HTMLElement): NavItem[] {
  return Array.from(root.querySelectorAll<HTMLElement>('.settings-scroll h2'))
    .map((heading) => ({ text: nameOf(heading), heading }))
    .filter((item) => item.text !== '');
}

function sameItems(a: readonly NavItem[], b: readonly NavItem[]): boolean {
  return (
    a.length === b.length &&
    a.every((item, index) => item.heading === b[index]?.heading && item.text === b[index]?.text)
  );
}

/** 当前看到哪一节：标题已经滚到吸顶区底边以上的最后一节；滚到底时算最后一节。 */
function activeIndexOf(root: HTMLElement, items: readonly NavItem[]): number {
  if (items.length === 0) return -1;
  if (root.scrollTop + root.clientHeight >= root.scrollHeight - 2) return items.length - 1;
  const line = root.getBoundingClientRect().top + stickyHeight(root) + HEADING_GAP + 1;
  let active = 0;
  items.forEach((item, index) => {
    if (item.heading.getBoundingClientRect().top <= line) active = index;
  });
  return active;
}

/**
 * 设置页左侧的分类目录（挑刺 2026-12-01 第 15 条）：从页面里各节的标题现取，插件加的节也在；
 * 点一下滚到那一节，滚动时标出正在看的那节。窗口窄到左边放不下时不显示，靠搜索找。
 */
export function SettingsNav({ rootRef }: { readonly rootRef: RefObject<HTMLElement | null> }) {
  const [items, setItems] = useState<readonly NavItem[]>([]);
  const [active, setActive] = useState(-1);
  // 目录从吸顶区下沿开始：吸顶区里有提示条时会变高。
  const [top, setTop] = useState(0);
  const navRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const root = rootRef.current;
    if (root === null) return;
    const content = root.querySelector('.settings-scroll');
    let frame = 0;
    const refresh = (): void => {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() => {
        const next = headingsOf(root);
        setItems((prev) => (sameItems(prev, next) ? prev : next));
        setActive(activeIndexOf(root, next));
        setTop(root.getBoundingClientRect().top + stickyHeight(root));
      });
    };
    refresh();
    // 插件的节晚到、搜索筛掉一部分，都会改标题清单。
    const observer = new MutationObserver(refresh);
    if (content !== null) {
      observer.observe(content, { childList: true, subtree: true, characterData: true });
    }
    root.addEventListener('scroll', refresh, { passive: true });
    window.addEventListener('resize', refresh);
    return () => {
      window.cancelAnimationFrame(frame);
      observer.disconnect();
      root.removeEventListener('scroll', refresh);
      window.removeEventListener('resize', refresh);
    };
  }, [rootRef]);

  // 目录自己滚动时，正在看的那节跟着露出来。
  useEffect(() => {
    navRef.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  if (items.length < 2) return null;

  const jump = (item: NavItem): void => {
    const root = rootRef.current;
    if (root === null) return;
    const offset =
      item.heading.getBoundingClientRect().top -
      root.getBoundingClientRect().top -
      stickyHeight(root) -
      HEADING_GAP;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    root.scrollTo({ top: root.scrollTop + offset, behavior: reduce ? 'auto' : 'smooth' });
  };

  return (
    <nav
      ref={navRef}
      className="settings-nav"
      aria-label="设置分类"
      data-testid="settings-nav"
      style={{ top: `${String(top)}px` }}
    >
      {items.map((item, index) => (
        <button
          key={`${String(index)}-${item.text}`}
          type="button"
          className="settings-nav-item"
          aria-current={index === active ? 'true' : undefined}
          onClick={() => jump(item)}
        >
          {item.text}
        </button>
      ))}
    </nav>
  );
}
