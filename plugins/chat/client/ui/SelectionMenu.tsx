/**
 * 回答里划选一段字：选区旁浮出「添加到会话」「回复」。
 * 「添加到会话」把这段挂进输入框，随下一句话一起发；「回复」也挂进去，光标落进输入框接着写对这段的话，
 * 回复里照样能粘贴图片、拖进文件和文件夹（都是输入框本来的本事）。
 * 只认成员回答正文里的选区（Entries 给回答正文标了 data-quote-source，值是成员名）。
 */
import { useEffect, useRef, useState } from 'react';
import { Icon, Popover } from '@host';
import { requestQuote } from './quote-bus';
import type { QuoteKind } from './quote';

interface Picked {
  readonly text: string;
  readonly from: string;
  readonly rect: DOMRect;
}

const SOURCE = '[data-quote-source]';

/** 选区落在哪段回答里：两头都在同一段回答正文里才算，跨了几段的不弹。 */
function sourceOf(range: Range): HTMLElement | null {
  const node = range.commonAncestorContainer;
  const element = node instanceof Element ? node : node.parentElement;
  return element?.closest<HTMLElement>(SOURCE) ?? null;
}

function currentPick(): Picked | null {
  const selection = window.getSelection();
  if (selection === null || selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  const source = sourceOf(range);
  if (source === null) return null;
  const text = selection.toString().trim();
  if (text === '') return null;
  return { text, from: source.dataset['quoteSource'] ?? '', rect: range.getBoundingClientRect() };
}

export function SelectionMenu({ sessionId }: { readonly sessionId: string }) {
  const [picked, setPicked] = useState<Picked | null>(null);
  const anchor = useRef<{ getBoundingClientRect: () => DOMRect }>({
    getBoundingClientRect: () => new DOMRect(),
  });

  useEffect(() => {
    // 松开鼠标、松开键（Shift+方向键选字）时才看选区：拖着选的过程中不跟着闪。
    const settle = (): void => {
      window.requestAnimationFrame(() => setPicked(currentPick()));
    };
    // 选区没了（点了别处、打字）就收起来。
    const changed = (): void => {
      const selection = window.getSelection();
      if (selection === null || selection.isCollapsed) setPicked(null);
    };
    const hide = (): void => setPicked(null);
    document.addEventListener('mouseup', settle);
    document.addEventListener('keyup', settle);
    document.addEventListener('selectionchange', changed);
    // 时间线一滚，选区跟着走，浮条不追：先收起，再松手时重新弹。
    window.addEventListener('scroll', hide, true);
    return () => {
      document.removeEventListener('mouseup', settle);
      document.removeEventListener('keyup', settle);
      document.removeEventListener('selectionchange', changed);
      window.removeEventListener('scroll', hide, true);
    };
  }, []);

  useEffect(() => setPicked(null), [sessionId]);

  if (picked !== null) {
    const rect = picked.rect;
    anchor.current = { getBoundingClientRect: () => rect };
  }

  function put(kind: QuoteKind): void {
    if (picked === null) return;
    requestQuote(sessionId, { kind, from: picked.from, text: picked.text });
    window.getSelection()?.removeAllRanges();
    setPicked(null);
  }

  return (
    <Popover.Root
      open={picked !== null}
      onOpenChange={(next) => (next ? undefined : setPicked(null))}
    >
      <Popover.Anchor virtualRef={anchor} />
      <Popover.Portal>
        <Popover.Content
          className="popover selection-menu"
          side="top"
          align="center"
          sideOffset={6}
          collisionPadding={16}
          aria-label="选中的这段"
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => event.preventDefault()}
        >
          {/* 按下时不让选区丢掉：点按钮那一下选区还在，才知道要引哪段 */}
          <button
            type="button"
            className="btn"
            data-kind="quote-add"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => put('add')}
          >
            <Icon name="quote" small />
            添加到会话
          </button>
          <button
            type="button"
            className="btn"
            data-kind="quote-reply"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => put('reply')}
          >
            <Icon name="reply" small />
            回复
          </button>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
