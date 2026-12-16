/**
 * 悬停提示（走查 72）：替掉系统自带的 title 黄底小条，样式跟界面一致。
 * 鼠标停一会儿或键盘焦点进来时出在元素下方；Esc、移开、失焦就收。
 * 提示的字一直在页面里（不显示时 hidden），触发元素经 aria-describedby 指向它，读屏照旧念。
 * 用 position: fixed 按元素位置摆，不被左栏的滚动区裁掉。
 */
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react';

/** 鼠标停多久才出：扫过一列不至于一路闪。 */
const SHOW_DELAY_MS = 450;

export interface HoverTipProps {
  readonly 'aria-describedby': string;
  readonly onMouseEnter: (event: { readonly currentTarget: Element }) => void;
  readonly onMouseLeave: () => void;
  readonly onFocus: (event: FocusEvent<Element>) => void;
  readonly onBlur: () => void;
  readonly onKeyDown: (event: KeyboardEvent<Element>) => void;
}

interface Place {
  readonly left: number;
  readonly top: number;
}

/** 提示出在元素左下方，贴着左边；超出窗口右边就往左收。 */
function placeOf(target: Element): Place {
  const box = target.getBoundingClientRect();
  const width = typeof window === 'undefined' ? 1024 : window.innerWidth;
  return { left: Math.max(4, Math.min(box.left + 8, width - 320)), top: box.bottom + 4 };
}

/**
 * 给一个元素挂悬停提示：把 props 摊到触发元素上，tip 放在它旁边（同一个父元素里就行）。
 * lines 空就什么都不挂。
 */
export function useHoverTip(lines: readonly string[]): {
  readonly props: Partial<HoverTipProps>;
  readonly tip: ReactNode;
} {
  const id = useId();
  const [place, setPlace] = useState<Place | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clear = useCallback(() => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  }, []);
  const hide = useCallback(() => {
    clear();
    setPlace(null);
  }, [clear]);
  useEffect(() => clear, [clear]);
  if (lines.length === 0) return { props: {}, tip: null };
  const props: HoverTipProps = {
    'aria-describedby': id,
    onMouseEnter: (event) => {
      clear();
      const target = event.currentTarget;
      timer.current = setTimeout(() => setPlace(placeOf(target)), SHOW_DELAY_MS);
    },
    onMouseLeave: hide,
    onFocus: (event) => {
      // 只认键盘焦点：鼠标点进来时已经有悬停那一路，不重复弹。
      if (event.currentTarget.matches(':focus-visible')) setPlace(placeOf(event.currentTarget));
    },
    onBlur: hide,
    onKeyDown: (event) => {
      if (event.key === 'Escape' && place !== null) {
        event.stopPropagation();
        hide();
      }
    },
  };
  const tip = (
    <span
      id={id}
      role="tooltip"
      className="hover-tip"
      hidden={place === null}
      style={place === null ? undefined : { left: place.left, top: place.top }}
    >
      {lines.map((line, index) => (
        <span key={index} className="hover-tip-line">
          {line}
        </span>
      ))}
    </span>
  );
  return { props, tip };
}
