import { useEffect, useRef, useState, type RefObject } from 'react';

interface NavItem {
  readonly text: string;
  readonly heading: HTMLElement;
}

/**
 * 相邻几节归成一组（挑刺第二轮第 1 条：18 个分类平铺找不着）。走查 25 定目录只有一级、同一种样式，
 * 组名不画出来，组和组之间隔一段空，组名只给读屏读。
 * Gemini 网页版、记忆五组、资料库搬进了各自插件的页，插件开关搬进了插件中心，这里不再列。
 */
export const SETTINGS_CATEGORIES: readonly {
  readonly name: string;
  readonly sections: readonly string[];
}[] = [
  // 「会话」（新会话接谁、目标几轮、问答卡等多久）紧跟模型服务，和成员放一处。
  { name: '成员与模型', sections: ['成员', '分工规则', '模型服务', '会话'] },
  { name: '界面与通知', sections: ['外观', '阅读', '通知'] },
  { name: '安全与系统', sections: ['安全', '备份', '通用', '随手记', '任务日记'] },
  { name: '维护与模板', sections: ['体检', '提示词模板', '关于与更新', '恢复全部默认'] },
];

/**
 * 插件带来的节（Magpie 换模型、清理帮手对话，以及上面没登记的节）归进「插件」，排在目录最后，
 * 不管它在页面里排在哪；这类插件都关着、页面里没有这些节时，「插件」大类也不出现。
 */
export const PLUGIN_CATEGORY = '插件';

function categoryOf(section: string): string {
  return (
    SETTINGS_CATEGORIES.find((group) => group.sections.includes(section))?.name ?? PLUGIN_CATEGORY
  );
}

interface NavGroup {
  readonly name: string;
  /** 这组里各节在 items 里的下标。 */
  readonly indexes: readonly number[];
}

/**
 * 按先后把相邻的同一大类归成一组；同一大类隔开出现时各成一组，不打乱页面顺序。
 * 「插件」那几节不论在页面哪里，都收进排在最后的一组。
 */
export function groupSections(names: readonly string[]): NavGroup[] {
  const groups: { name: string; indexes: number[] }[] = [];
  const plugins: number[] = [];
  names.forEach((name, index) => {
    const category = categoryOf(name);
    if (category === PLUGIN_CATEGORY) {
      plugins.push(index);
      return;
    }
    const last = groups[groups.length - 1];
    if (last?.name === category) last.indexes.push(index);
    else groups.push({ name: category, indexes: [index] });
  });
  if (plugins.length > 0) groups.push({ name: PLUGIN_CATEGORY, indexes: plugins });
  return groups;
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

/**
 * 阅读线的容差：点目录滚过去，标题停在阅读线上下一两个像素（缩放后有小数），
 * 不留余量就会算成上一节（走查第 4 条：点「界面与通知」高亮停在「模型服务」）。
 */
const LINE_SLACK = 4;

/**
 * 高亮哪一节：刚点过目录、滚动还没停稳时就是点的那项；
 * 否则取标题顶端已经过了阅读线的最后一节，滚到底算最后一节。tops 是各节标题顶端的位置。
 */
export function pickActive(
  tops: readonly number[],
  line: number,
  atBottom: boolean,
  pinned: number | null,
): number {
  if (tops.length === 0) return -1;
  if (pinned !== null && pinned >= 0 && pinned < tops.length) return pinned;
  if (atBottom) return tops.length - 1;
  let active = 0;
  tops.forEach((top, index) => {
    if (top <= line + LINE_SLACK) active = index;
  });
  return active;
}

/**
 * 阅读线放在吸顶区下沿往下可视高度的三成处（走查 58）：只看标题过没过吸顶区下沿时，
 * 一节内容已经占了大半屏、它的标题还没顶上去，目录就还停在上一节。
 */
export function readingLine(top: number, sticky: number, visible: number): number {
  return top + sticky + Math.max(HEADING_GAP, Math.round(visible * READING_LINE_RATIO));
}

const READING_LINE_RATIO = 0.3;

/** 当前看到哪一节。 */
function activeIndexOf(
  root: HTMLElement,
  items: readonly NavItem[],
  pinned: number | null,
): number {
  const atBottom = root.scrollTop + root.clientHeight >= root.scrollHeight - 2;
  const sticky = stickyHeight(root);
  const line = readingLine(root.getBoundingClientRect().top, sticky, root.clientHeight - sticky);
  return pickActive(
    items.map((item) => item.heading.getBoundingClientRect().top),
    line,
    atBottom,
    pinned,
  );
}

/** 目录要出现至少得有几节：只剩一节（搜索筛过）时目录没有用。 */
const MIN_ITEMS = 2;

/** 用户自己动了滚动（滚轮、拖滚动条、按键、触摸）：点目录钉住的高亮交回滚动位置判断。 */
const USER_SCROLL_EVENTS = ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const;

interface NavBox {
  readonly top: number;
  readonly left: number;
  readonly height: number;
}

function sameBox(a: NavBox | null, b: NavBox): boolean {
  return a !== null && a.top === b.top && a.left === b.left && a.height === b.height;
}

/**
 * 设置页左侧的目录（走查 25、58）：贴在设置页左边的固定侧栏，从设置页顶上一直到底，
 * 各节一级平铺、同一种样式，大类之间只隔一段空，不再写大类名、不再两级展开。
 * 节从页面里各节的标题现取，插件加的节也在；点一下滚到那一节，滚动时标出正在看的那节。
 * 窗口窄到放不下侧栏时不显示（见 settings-page.css），靠搜索找。
 */
export function SettingsNav({ rootRef }: { readonly rootRef: RefObject<HTMLElement | null> }) {
  const [items, setItems] = useState<readonly NavItem[]>([]);
  const [active, setActive] = useState(-1);
  // 侧栏贴着设置页本身的左上角：设置页换了位置（比如放进中栏）也跟着走。
  const [box, setBox] = useState<NavBox | null>(null);
  const navRef = useRef<HTMLElement | null>(null);
  // 点了目录哪一项：用户自己再动滚动之前，高亮钉在这项（短的节滚不到阅读线也算看着它）。
  const pinnedRef = useRef<number | null>(null);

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
        setActive(activeIndexOf(root, next, pinnedRef.current));
        const rect = root.getBoundingClientRect();
        // clientTop 是宽档整页给顶栏让位的上边框，侧栏从它下面开始。
        const nextBox: NavBox = {
          top: rect.top + root.clientTop,
          left: rect.left + root.clientLeft,
          height: root.clientHeight,
        };
        setBox((prev) => (sameBox(prev, nextBox) ? prev : nextBox));
      });
    };
    const release = (): void => {
      if (pinnedRef.current === null) return;
      pinnedRef.current = null;
      refresh();
    };
    refresh();
    // 插件的节晚到、搜索筛掉一部分，都会改标题清单。
    const observer = new MutationObserver(refresh);
    if (content !== null) {
      observer.observe(content, { childList: true, subtree: true, characterData: true });
    }
    root.addEventListener('scroll', refresh, { passive: true });
    for (const name of USER_SCROLL_EVENTS) root.addEventListener(name, release, { passive: true });
    window.addEventListener('resize', refresh);
    return () => {
      window.cancelAnimationFrame(frame);
      observer.disconnect();
      root.removeEventListener('scroll', refresh);
      for (const name of USER_SCROLL_EVENTS) root.removeEventListener(name, release);
      window.removeEventListener('resize', refresh);
    };
  }, [rootRef]);

  // 目录自己滚动时，正在看的那节跟着露出来。
  useEffect(() => {
    // 只滚目录自己：scrollIntoView 会连带滚设置页，把点目录引起的平滑滚动打断。
    const nav = navRef.current;
    const item = nav?.querySelector<HTMLElement>('[aria-current="true"]');
    if (nav == null || item == null) return;
    // 目录是 fixed 定位，条目的 offsetTop 就是相对目录的。
    const top = item.offsetTop;
    if (top < nav.scrollTop) nav.scrollTop = top;
    else if (top + item.offsetHeight > nav.scrollTop + nav.clientHeight) {
      nav.scrollTop = top + item.offsetHeight - nav.clientHeight;
    }
  }, [active]);

  if (items.length < MIN_ITEMS) return null;

  const jump = (item: NavItem): void => {
    const root = rootRef.current;
    if (root === null) return;
    const index = items.indexOf(item);
    pinnedRef.current = index;
    setActive(index);
    const offset =
      item.heading.getBoundingClientRect().top -
      root.getBoundingClientRect().top -
      stickyHeight(root) -
      HEADING_GAP;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    root.scrollTo({ top: root.scrollTop + offset, behavior: reduce ? 'auto' : 'smooth' });
  };

  const groups = groupSections(items.map((item) => item.text));
  return (
    <nav
      ref={navRef}
      className="settings-nav"
      aria-label="设置分类"
      data-testid="settings-nav"
      style={
        box === null
          ? undefined
          : {
              top: `${String(box.top)}px`,
              left: `${String(box.left)}px`,
              height: `${String(box.height)}px`,
            }
      }
    >
      {groups.map((group) => (
        <div
          key={`${group.name}-${String(group.indexes[0])}`}
          className="settings-nav-group"
          role="group"
          aria-label={group.name}
        >
          {group.indexes.map((index) => {
            const item = items[index];
            if (item === undefined) return null;
            return (
              <button
                key={`${String(index)}-${item.text}`}
                type="button"
                className="settings-nav-item"
                aria-current={index === active ? 'true' : undefined}
                onClick={() => jump(item)}
              >
                {item.text}
              </button>
            );
          })}
        </div>
      ))}
    </nav>
  );
}
