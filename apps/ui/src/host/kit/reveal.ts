import { createContext, useCallback, useContext, useRef, useState } from 'react';
import { flushSync } from 'react-dom';

/**
 * 把刚展开的内容露出来。时间线里由 Timeline 换成「先让虚拟列表量好这一行，再滚到看得见」；
 * 不在时间线里就直接滚到看得见。
 */
export const RevealContext = createContext<(element: HTMLElement) => void>((element) => {
  element.scrollIntoView({ block: 'nearest' });
});

/**
 * 点开、收起的一块。点开时先把内容画出来再滚到看得见：贴着底展开最后一条，不会只露出它的尾巴。
 * 由别的状态自动打开（比如某一步没成）时不滚，免得抢走正在读的位置。
 */
export function useDisclosure<T extends HTMLElement>(initial: boolean) {
  const [open, setOpen] = useState(initial);
  const ref = useRef<T>(null);
  const reveal = useContext(RevealContext);
  const toggle = useCallback(() => {
    const opening = !open;
    flushSync(() => {
      setOpen(opening);
    });
    if (opening && ref.current !== null) {
      reveal(ref.current);
    }
  }, [open, reveal]);
  return { open, setOpen, toggle, ref };
}
