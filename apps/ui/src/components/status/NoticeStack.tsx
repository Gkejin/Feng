import { useCallback, useState, useSyncExternalStore, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

/**
 * 提示条栈：窗口里只挂一次。同时出几条提示条时，从状态栏上方 8 起往上依次排开、间距 8，
 * 新来的贴近状态栏，谁也不盖住谁的按钮。提示条经门户放进栈里；没挂栈（单测、独立页）时照旧原地渲染。
 */
let stackElement: Element | null = null;
const listeners = new Set<() => void>();

/** 栈的层级，和 workspace.css 里 .notice-stack 的 z-index 一致。 */
export const NOTICE_STACK_LAYER = 40;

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
 * 提示条是不是长在一层比栈高的界面里（弹窗、窄窗口的抽屉、整页的设置和插件页）：是的话留在原地，
 * 不然挪进栈就被那层盖住，弹窗还会拦着点不到、读屏也读不到。layers 从近到远排。
 */
export function insideRaisedLayer(layers: Iterable<LayerStyle>): boolean {
  for (const layer of layers) {
    if (layer.role === 'dialog' || layer.role === 'alertdialog') return true;
    if (layer.position === 'static') continue;
    const z = Number.parseInt(layer.zIndex, 10);
    if (Number.isFinite(z) && z > NOTICE_STACK_LAYER) return true;
  }
  return false;
}

function* ancestorLayers(node: Element): Generator<LayerStyle> {
  for (let element = node.parentElement; element !== null; element = element.parentElement) {
    const style = getComputedStyle(element);
    yield { role: element.getAttribute('role'), position: style.position, zIndex: style.zIndex };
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

/** 窗口里只挂一次的提示条栈：栈本身不挡鼠标，每条提示条自己能点。 */
export function NoticeStack() {
  return <div ref={attachStack} className="notice-stack" data-testid="notice-stack" />;
}

/** 不是 NoticeBar 画的提示条（比如命令失败那条）包一层，也进同一个栈；只给窗口这一层用。 */
export function InNoticeStack({ children }: { readonly children: ReactNode }) {
  return inNoticeStack(children, useNoticeStack());
}
