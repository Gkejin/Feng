/**
 * 插件整页工作区的外框：页头只放「← 回到对话」和页名，下面整块交给插件画。
 * 和记忆管理页同一种盖法（盖住三栏、留出标题栏和状态栏）；Esc 不关页，画布这类要拿 Esc 取消选中。
 * 打开（换了一张页）时焦点落到页名上：从插件中心「去看看」、左栏入口过来，读屏先念这是哪一页。
 */
import { useEffect, useRef } from 'react';
import { PageSlot, type PageEntry } from '../../host/react';
import './plugin-page.css';

export function PluginPage({
  page,
  onBack,
}: {
  readonly page: PageEntry;
  readonly onBack: () => void;
}) {
  const title = useRef<HTMLElement>(null);
  useEffect(() => {
    title.current?.focus({ preventScroll: true });
  }, [page.key]);
  return (
    <section
      className="plugin-page"
      aria-label={page.meta.label}
      data-testid={`plugin-page-${page.pluginId}-${page.meta.id}`}
    >
      <header className="plugin-page-head">
        <button className="btn" type="button" onClick={onBack} data-testid="plugin-page-back">
          ← 回到对话
        </button>
        <strong ref={title} tabIndex={-1} data-testid="plugin-page-title">
          {page.meta.label}
        </strong>
      </header>
      <div className="plugin-page-body">
        <PageSlot pageKey={page.key} />
      </div>
    </section>
  );
}
