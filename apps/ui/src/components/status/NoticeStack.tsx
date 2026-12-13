import { useCallback, useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  holdPlacement,
  liftAboveObstacles,
  MODAL_OVERLAY_SELECTOR,
  noticePlacement,
  spanBesideDrawers,
  type BoxRect,
} from './notice-placement';

/**
 * 提示条栈：窗口里只挂一次。同时出几条提示条时，从中栏输入框区上沿再往上 8 起往上依次排开、间距 8，
 * 新来的贴近输入框区，谁也不盖住谁的按钮，也不压住输入框区的按钮；没有输入框区时退回状态栏上方 8。提示条经门户放进栈里；没挂栈（单测、独立页）时照旧原地渲染。
 */
let stackElement: Element | null = null;
const listeners = new Set<() => void>();

/** 栈的层级：tokens.css 的 --z-toast，workspace.css 里 .notice-stack 用的就是它。抽屉之上、弹窗之下。 */
export const NOTICE_STACK_LAYER = 250;

/**
 * 整页（插件、设置、记忆页）、抽屉、弹窗这些盖住中栏的层从 --z-sticky 起。
 * 提示条长在这些层里就留在原地：栈贴着中栏输入框区排，那里正被这层盖着，挪过去就和它说的东西分开了。
 */
export const RAISED_LAYER_MIN = 100;

/** 栈挂上、卸下时记下它，在用的提示条跟着换地方。 */
function attachStack(element: Element | null): void {
  if (stackElement === element) return;
  stackElement = element;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const currentStack = (): Element | null => stackElement;
// 服务端渲染没有页面，也就没有栈：提示条原地渲染。
const noStack = (): Element | null => null;

/** 当前挂着的提示条栈；没挂时是 null。 */
export function useNoticeStack(): Element | null {
  return useSyncExternalStore(subscribe, currentStack, noStack);
}

/**
 * 有栈就经门户放进栈里，没栈就原地渲染。每条提示条各走一个门户，新挂上的排在栈里已有的后面；
 * 栈从上往下排、底边贴着状态栏，所以先出的在上、后出的贴近状态栏。
 */
export function inNoticeStack(node: ReactNode, stack: Element | null): ReactNode {
  return stack === null ? node : createPortal(node, stack);
}

/** 一层祖先的样子：只看判断要用的几项，单测里拿普通对象就能造。 */
export interface LayerStyle {
  readonly role: string | null;
  readonly position: string;
  readonly zIndex: string;
}

/**
 * 提示条是不是长在盖住中栏的那层界面里（弹窗、窄窗口的抽屉、整页的设置和插件页）：是的话留在原地，
 * 不然挪进栈就离开了那层，弹窗还会拦着点不到、读屏也读不到。layers 从近到远排。
 */
export function insideRaisedLayer(layers: Iterable<LayerStyle>): boolean {
  for (const layer of layers) {
    if (layer.role === 'dialog' || layer.role === 'alertdialog') return true;
    if (layer.position === 'static') continue;
    const z = Number.parseInt(layer.zIndex, 10);
    if (Number.isFinite(z) && z >= RAISED_LAYER_MIN) return true;
  }
  return false;
}

function* ancestorLayers(node: Element): Generator<LayerStyle> {
  for (let element = node.parentElement; element !== null; element = element.parentElement) {
    const style = getComputedStyle(element);
    yield {
      role: element.getAttribute('role'),
      position: style.position,
      zIndex: style.zIndex,
    };
  }
}

/**
 * 一条提示条该放哪：返回栈（放进栈里）、null（原地渲染）或 undefined（还没量好，先只放记号）。
 * 记号是原地一个看不见的 span，挂上时量一次它在不在比栈高的那层里；量好前提示条不出，
 * 免得先在原地出一下再挪进栈，读屏报两遍。
 */
function useNoticeTarget(): readonly [
  Element | null | undefined,
  (anchor: HTMLElement | null) => void,
] {
  const stack = useNoticeStack();
  const [raised, setRaised] = useState<boolean | null>(null);
  const measure = useCallback((anchor: HTMLElement | null) => {
    if (anchor !== null) setRaised(insideRaisedLayer(ancestorLayers(anchor)));
  }, []);
  if (stack === null) return [null, measure];
  if (raised === null) return [undefined, measure];
  return [raised ? null : stack, measure];
}

/** 提示条的外框：有栈就进栈排开；没栈、或长在弹窗抽屉这类比栈高的层里，就原地出。 */
export function NoticeFrame({
  className,
  role,
  children,
}: {
  readonly className: string;
  readonly role: 'status' | 'alert';
  readonly children: ReactNode;
}) {
  const [target, anchorRef] = useNoticeTarget();
  if (target === undefined) return <span ref={anchorRef} hidden />;
  return inNoticeStack(
    <div className={className} role={role}>
      {children}
    </div>,
    target,
  );
}

function rectOf(element: Element | null): BoxRect | null {
  if (element === null || element.getClientRects().length === 0) return null;
  const rect = element.getBoundingClientRect();
  return {
    left: rect.left,
    top: rect.top,
    width: rect.width,
    height: rect.height,
  };
}

/**
 * 输入框区露没露在外面：它中间那一点、跳过提示条栈自己以后最上层的元素还在输入框区里才算
 * （设置页、插件整页盖住时不算）。要跳过栈：摆好之前提示条还在老位置，正好压在输入框区上。
 * 也跳过右栏抽屉的暗层：抽屉开着时输入框区还在原处，提示条照旧贴在它上方，只是右边让开抽屉。
 */
function composerVisible(composer: Element, rect: BoxRect, stack: Element): boolean {
  const hits = document.elementsFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
  const top = hits.find(
    (element) => !stack.contains(element) && !element.matches('.drawer-overlay'),
  );
  return top !== undefined && composer.contains(top);
}

/**
 * 开着的抽屉的框：中档、窄档的右栏和窄档的左栏是固定定位、从边上滑出来的抽屉；宽档的栏是普通一栏、
 * 抽屉关着时那栏藏起来，这两种都返回 null。
 */
function openDrawerRect(selector: '.col-left' | '.col-right'): BoxRect | null {
  const drawer = document.querySelector(selector);
  if (drawer === null) return null;
  const style = getComputedStyle(drawer);
  if (style.position !== 'fixed' || style.visibility === 'hidden') return null;
  return rectOf(drawer);
}

/** 栈里几条提示条合起来占的框；栈本身整窗宽，只看条本身。 */
function itemsRect(stack: HTMLElement): BoxRect | null {
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const child of stack.children) {
    const rect = child.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) continue;
    left = Math.min(left, rect.left);
    top = Math.min(top, rect.top);
    right = Math.max(right, rect.right);
    bottom = Math.max(bottom, rect.bottom);
  }
  if (!Number.isFinite(left)) return null;
  return { left, top, width: right - left, height: bottom - top };
}

/** 看得见的插件出错条（时间线里那块、右下角浮出的那条）；行内那种只是一行字，不算。 */
function faultRects(stack: HTMLElement): BoxRect[] {
  const rects: BoxRect[] = [];
  for (const element of document.querySelectorAll('.plugin-fault:not(span)')) {
    if (stack.contains(element)) continue;
    const rect = rectOf(element);
    if (rect !== null) rects.push(rect);
  }
  return rects;
}

/** 中栏时间线底部要给提示条留的空：提示条上沿再往上 8 到时间线底边这一段，没有提示条或量不到时是 0。 */
export function noticeStackSpace(items: BoxRect | null, flow: BoxRect | null): number {
  if (items === null || flow === null) return 0;
  return Math.max(0, Math.ceil(flow.top + flow.height - items.top + NOTICE_GAP));
}

/** 提示条和它下面那条消息之间留的空，和栈里条与条的间距一样是 8。 */
const NOTICE_GAP = 8;

/** 写给时间线用的变量：activity.css 里 .col-center .flow 的底部留白跟着它走，最后一条消息能滚到提示条上面。 */
export const NOTICE_SPACE_VAR = '--notice-stack-space';

function writeNoticeSpace(px: number): void {
  document.documentElement.style.setProperty(NOTICE_SPACE_VAR, `${px}px`);
}

/** 提示条那一摞最上沿再往上 8 离窗口底边多高；没有提示条时是 0。 */
export function noticeStackReach(items: BoxRect | null, viewportHeight: number): number {
  if (items === null) return 0;
  return Math.max(0, Math.ceil(viewportHeight - items.top + NOTICE_GAP));
}

/** 写给整页用的变量：layout.css 里设置、记忆、插件页的底边跟着它让开提示条（t2075）。 */
export const NOTICE_REACH_VAR = '--notice-stack-reach';

/** 量提示条那一摞盖住时间线多高、离窗底多高，写进变量；没有提示条时写 0。 */
function updateNoticeSpace(stack: HTMLElement): void {
  const items = stack.childElementCount > 0 ? itemsRect(stack) : null;
  writeNoticeSpace(noticeStackSpace(items, rectOf(document.querySelector('.col-center .flow'))));
  document.documentElement.style.setProperty(
    NOTICE_REACH_VAR,
    `${noticeStackReach(items, window.innerHeight)}px`,
  );
}

/**
 * 量一次输入框区和中栏，把栈摆到输入框区上方；量不到就清掉，退回 CSS 默认位置。
 * 摆好后再看有没有盖住插件出错条，盖住了就往上抬到出错条上方 8。
 */
function placeStack(stack: HTMLElement): void {
  const composer = document.querySelector('.col-center .composer');
  const composerRect = rectOf(composer);
  // 横向对齐输入框的框子（它和正文同一栏、同一条左右边线）；量不到框子才按整个中栏居中。
  const placement = noticePlacement(
    composerRect,
    rectOf(document.querySelector('.col-center .composer-box')) ??
      rectOf(document.querySelector('.col-center')),
    window.innerHeight,
    composer !== null && composerRect !== null && composerVisible(composer, composerRect, stack),
  );
  const drawers = { left: openDrawerRect('.col-left'), right: openDrawerRect('.col-right') };
  stack.style.removeProperty('bottom');
  if (placement === null) {
    stack.style.removeProperty('width');
    // 退回整窗居中时，抽屉开着就只在抽屉以外那块里居中。
    if (drawers.left === null) stack.style.removeProperty('left');
    else stack.style.left = `${Math.ceil(drawers.left.left + drawers.left.width)}px`;
    if (drawers.right === null) stack.style.removeProperty('right');
    else stack.style.right = `${Math.max(0, Math.ceil(window.innerWidth - drawers.right.left))}px`;
    stack.removeAttribute('data-anchor');
  } else {
    const span = spanBesideDrawers(placement.left, placement.width, drawers);
    stack.style.left = `${span.left}px`;
    stack.style.right = 'auto';
    stack.style.width = `${span.width}px`;
    stack.style.bottom = `${placement.bottom}px`;
    stack.setAttribute('data-anchor', 'composer');
  }
  const box = itemsRect(stack);
  const faults = faultRects(stack);
  if (box === null || faults.length === 0) return;
  const base = Number.parseFloat(getComputedStyle(stack).bottom);
  if (!Number.isFinite(base)) return;
  const lifted = liftAboveObstacles(box, base, faults, window.innerHeight);
  if (lifted !== base) stack.style.bottom = `${lifted}px`;
}

/**
 * 窗口里只挂一次的提示条栈：栈本身不挡鼠标，每条提示条自己能点。
 * 有提示条时贴在中栏输入框区上沿再往上 8，不压住输入框区的按钮；进出提示条、窗口和输入框区变大小时重摆。
 */
export function NoticeStack() {
  const [stack, setStack] = useState<HTMLDivElement | null>(null);
  const ref = useCallback((element: HTMLDivElement | null) => {
    attachStack(element);
    setStack(element);
  }, []);
  useEffect(() => {
    if (stack === null) return undefined;
    let frame = 0;
    const sizes =
      typeof ResizeObserver === 'function' ? new ResizeObserver(() => schedule()) : null;
    const schedule = (): void => {
      if (frame !== 0) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        // 输入框区可能比栈晚挂上（对话插件后装），每次都补着盯一下；同一个元素重复盯不碍事。
        const composer = document.querySelector('.col-center .composer');
        if (composer !== null) sizes?.observe(composer);
        // 弹窗开着时位置原样不动（暗层盖着输入框，量了会误判成被整页盖住）；弹窗一关就重摆。
        if (holdPlacement(document.querySelector(MODAL_OVERLAY_SELECTOR) !== null)) return;
        // 没有提示条时不用量；来了第一条再摆，免得空栈白量。
        if (stack.childElementCount > 0) placeStack(stack);
        // 摆好以后再量这一摞盖住时间线多高，给时间线底部留空；提示条走光了留空归 0。
        updateNoticeSpace(stack);
      });
    };
    const children = new MutationObserver(schedule);
    children.observe(stack, { childList: true });
    // 插件出错条随时会出、时间线里那块还跟着滚：有提示条时界面一变就重摆一次（每帧最多一次）。
    const faults = new MutationObserver(() => {
      if (stack.childElementCount > 0) schedule();
    });
    const app = stack.parentElement;
    if (app !== null) faults.observe(app, { childList: true, subtree: true });
    // 弹窗经门户挂在 body 下：开关弹窗时 body 的直接子元素会增减，关上那一刻当场重摆。
    const portals = new MutationObserver(schedule);
    portals.observe(document.body, { childList: true });
    // 抽屉开关（.app 的 data-drawer、窄档的 data-tab）和滑动结束时重摆：栈的两边跟着左右抽屉让开、关上恢复。
    const drawerState = new MutationObserver(() => {
      if (stack.childElementCount > 0) schedule();
    });
    const shell = document.querySelector('.app');
    if (shell !== null) {
      drawerState.observe(shell, {
        attributes: true,
        attributeFilter: ['data-drawer', 'data-tab', 'data-layout'],
      });
    }
    const onDrawerSlid = (event: TransitionEvent): void => {
      const target = event.target;
      if (
        target instanceof Element &&
        target.matches('.col-left, .col-right') &&
        stack.childElementCount > 0
      )
        schedule();
    };
    document.addEventListener('transitionend', onDrawerSlid, true);
    const onScroll = (): void => {
      if (stack.childElementCount > 0) schedule();
    };
    document.addEventListener('scroll', onScroll, true);
    const watched = [
      document.querySelector('.col-center'),
      document.querySelector('.col-center .composer'),
    ];
    for (const element of watched) if (element !== null) sizes?.observe(element);
    // 提示条换行变高、窗口变窄折成两行时，栈的高度会变：跟着重量留空。
    sizes?.observe(stack);
    window.addEventListener('resize', schedule);
    schedule();
    return () => {
      if (frame !== 0) cancelAnimationFrame(frame);
      children.disconnect();
      faults.disconnect();
      portals.disconnect();
      drawerState.disconnect();
      document.removeEventListener('transitionend', onDrawerSlid, true);
      document.removeEventListener('scroll', onScroll, true);
      sizes?.disconnect();
      window.removeEventListener('resize', schedule);
      document.documentElement.style.removeProperty(NOTICE_SPACE_VAR);
      document.documentElement.style.removeProperty(NOTICE_REACH_VAR);
    };
  }, [stack]);
  return <div ref={ref} className="notice-stack" data-testid="notice-stack" />;
}

/** 不是 NoticeBar 画的提示条（比如命令失败那条）包一层，也进同一个栈；只给窗口这一层用。 */
export function InNoticeStack({ children }: { readonly children: ReactNode }) {
  return inNoticeStack(children, useNoticeStack());
}
