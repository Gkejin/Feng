/**
 * S26 预览窗格：顶上写明正在看什么，身是一块原生视图的占位格。
 * 原生视图由壳按这块格子的位置摆，界面只量矩形、只管状态；换内容只换源，窗格和视图都不新建。
 */
import {
  useEffect,
  useRef,
  useState,
  type FocusEvent as ReactFocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { Icon } from '../../host/kit/icons';
import {
  capturePreviewSnapshot,
  closePreview,
  middleEllipsis,
  middleEllipsisKeepTail,
  openPreview,
  openPreviewUrl,
  openPreviewWithDefaultApp,
  refreshPreview,
  reportPreviewBounds,
  usePreview,
} from './store';
import { useOverlayOpen } from './overlay-layers';
import './preview.css';

/** 300 毫秒起出进度线，1 秒起才写「正在打开…」：快的时候别闪一下。 */
const PROGRESS_AFTER_MS = 300;
const SLOW_AFTER_MS = 1000;

/** 最近看过的列表主文字用文件名（路径最后一段），完整路径放悬停提示。 */
function fileNameOf(path: string): string {
  const parts = path.split(/[\\/]/u).filter((part) => part !== '');
  return parts[parts.length - 1] ?? path;
}

export function PreviewPane({ mode }: { readonly mode: 'rail' | 'overlay' }) {
  const open = usePreview((state) => state.open);
  const status = usePreview((state) => state.status);
  const source = usePreview((state) => state.source);
  const failure = usePreview((state) => state.failure);
  const recents = usePreview((state) => state.recents);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const paneRef = useRef<HTMLElement | null>(null);
  const [progress, setProgress] = useState(false);
  const [slow, setSlow] = useState(false);
  const overlayOpen = useOverlayOpen();
  const [snapshot, setSnapshot] = useState('');
  const [shotForced, setShotForced] = useState(false);
  const [recentsOpen, setRecentsOpen] = useState(false);
  const [recentsIndex, setRecentsIndex] = useState(0);
  const recentsButtonRef = useRef<HTMLButtonElement | null>(null);
  const recentsListRef = useRef<HTMLUListElement | null>(null);
  // 有浮层压上来（或截图要拍预览）时原生视图先让位：它是独立一层，永远画在界面上层。
  const blocked = overlayOpen || shotForced;

  useEffect(() => {
    if (status !== 'loading') {
      setProgress(false);
      setSlow(false);
      return;
    }
    const line = window.setTimeout(() => setProgress(true), PROGRESS_AFTER_MS);
    const hint = window.setTimeout(() => setSlow(true), SLOW_AFTER_MS);
    return () => {
      window.clearTimeout(line);
      window.clearTimeout(hint);
    };
  }, [status]);

  // 最近列表一开，焦点落在第一项；键盘走完整个列表，Esc 或选中后回到开它的按钮。
  useEffect(() => {
    if (!recentsOpen) {
      return;
    }
    const items = recentsListRef.current?.querySelectorAll<HTMLButtonElement>(
      '[data-kind="preview-recent-item"]',
    );
    items?.[recentsIndex]?.focus();
    // 只在刚打开时抢焦点；方向键由 onKeyDown 自己挪，不必每次索引变化都抢回来。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recentsOpen]);

  function closeRecents(): void {
    setRecentsOpen(false);
    recentsButtonRef.current?.focus();
  }

  function onRecentsKeyDown(event: ReactKeyboardEvent<HTMLUListElement>): void {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeRecents();
      return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') {
      return;
    }
    event.preventDefault();
    const step = event.key === 'ArrowDown' ? 1 : -1;
    const next = (recentsIndex + step + recents.length) % recents.length;
    setRecentsIndex(next);
    const items = recentsListRef.current?.querySelectorAll<HTMLButtonElement>(
      '[data-kind="preview-recent-item"]',
    );
    items?.[next]?.focus();
  }

  function onPaneBlur(event: ReactFocusEvent<HTMLElement>): void {
    if (!recentsOpen || event.currentTarget.contains(event.relatedTarget)) {
      return;
    }
    // 焦点离开窗格就把列表收掉，不把焦点抢回来。
    setRecentsOpen(false);
  }

  useEffect(() => {
    if (!recentsOpen) {
      return;
    }
    const onOutsidePointer = (event: PointerEvent): void => {
      if (!paneRef.current?.contains(event.target as Node)) {
        setRecentsOpen(false);
      }
    };
    document.addEventListener('pointerdown', onOutsidePointer);
    return () => document.removeEventListener('pointerdown', onOutsidePointer);
  }, [recentsOpen]);

  // 浮层一压上来就截一张放占位格、把原生视图藏起来；浮层关了把画面放回来。
  // 截图用例靠 s26-preview-test 事件走同一条路，不另开分支。
  useEffect(() => {
    const onTest = (event: Event): void => {
      const detail = (event as CustomEvent<{ snapshot?: boolean }>).detail;
      setShotForced(detail?.snapshot === true);
    };
    window.addEventListener('s26-preview-test', onTest);
    return () => window.removeEventListener('s26-preview-test', onTest);
  }, []);

  useEffect(() => {
    if (!open || !blocked) {
      setSnapshot('');
      return;
    }
    let active = true;
    let timer = 0;
    let first = true;
    const capture = (): void => {
      void capturePreviewSnapshot().then((dataUrl) => {
        if (active) {
          setSnapshot(dataUrl);
        }
      });
    };
    capture();
    // 浮层开着时窗格变了尺寸：等尺寸停下再截一张，占位格里始终是当前这一屏（S26c6c 第 4 条）。
    const observer = new ResizeObserver(() => {
      if (first) {
        first = false;
        return;
      }
      window.clearTimeout(timer);
      timer = window.setTimeout(capture, 150);
    });
    if (bodyRef.current !== null) {
      observer.observe(bodyRef.current);
    }
    return () => {
      active = false;
      window.clearTimeout(timer);
      observer.disconnect();
    };
    // 换源、加载状态变了也要重截：占位格里放的必须是当下这一屏。
  }, [open, blocked, source?.path, status]);

  // 占位格一变就报一次矩形：窗口缩放、换档、开关预览都要重新摆。
  useEffect(() => {
    if (!open) {
      return;
    }
    const report = (): void => {
      const element = bodyRef.current;
      if (element === null) {
        return;
      }
      const rect = element.getBoundingClientRect();
      reportPreviewBounds(
        { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
        status === 'ready' && !blocked,
      );
    };
    report();
    const observer = new ResizeObserver(report);
    if (bodyRef.current !== null) {
      observer.observe(bodyRef.current);
    }
    observer.observe(document.documentElement);
    window.addEventListener('resize', report);
    window.addEventListener('scroll', report, true);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', report);
      window.removeEventListener('scroll', report, true);
    };
  }, [open, status, blocked, mode]);

  // 来源认不出来（类型不在预览范围）时窗格照样开：打的是一句人话，不是空白。
  if (!open) {
    return null;
  }
  const title = source?.name ?? '预览';
  const missing = failure?.reason === 'missing';

  return (
    <section
      ref={paneRef}
      className={'preview-pane is-' + mode}
      aria-label="预览"
      onBlur={onPaneBlur}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && recentsOpen) {
          event.preventDefault();
          event.stopPropagation();
          closeRecents();
        }
      }}
      data-kind="preview-pane"
      data-status={status}
      data-mode={mode}
    >
      <header className="preview-head">
        <Icon
          name={source?.kind === 'image' ? 'photo' : source?.kind === 'app' ? 'globe' : 'file'}
        />
        <span className="preview-name" title={title}>
          {middleEllipsis(title, 28)}
        </span>
        {recents.length > 1 && (
          <button
            ref={recentsButtonRef}
            type="button"
            className="preview-recents"
            aria-label="最近看过的"
            title="最近看过的"
            aria-haspopup="menu"
            aria-expanded={recentsOpen}
            data-kind="preview-recents"
            onClick={() => {
              setRecentsIndex(0);
              setRecentsOpen((value) => !value);
            }}
          >
            ▾
          </button>
        )}
        {recentsOpen && (
          <ul
            ref={recentsListRef}
            className="preview-recent-list"
            role="menu"
            aria-label="最近看过的"
            data-kind="preview-recent-list"
            onKeyDown={onRecentsKeyDown}
          >
            {recents.map((entry, index) => (
              <li key={entry.path} role="none">
                <button
                  type="button"
                  role="menuitem"
                  tabIndex={index === recentsIndex ? 0 : -1}
                  className="preview-recent-item"
                  title={entry.path}
                  data-kind="preview-recent-item"
                  data-path={entry.path}
                  onClick={() => {
                    closeRecents();
                    if (entry.kind === 'app') {
                      openPreviewUrl(entry.path);
                    } else {
                      openPreview(entry.path);
                    }
                  }}
                >
                  <Icon
                    name={
                      entry.kind === 'image' ? 'photo' : entry.kind === 'app' ? 'globe' : 'file'
                    }
                    small
                  />
                  {entry.kind === 'app'
                    ? middleEllipsis(entry.path, 52)
                    : middleEllipsis(fileNameOf(entry.path), 52)}
                </button>
              </li>
            ))}
          </ul>
        )}
        <span className="preview-path" title={source?.path ?? ''}>
          {source === null ? '' : middleEllipsisKeepTail(source.path)}
        </span>
        <span className="preview-actions">
          <button
            type="button"
            className="icon-btn"
            aria-label="刷新"
            title="刷新"
            onClick={refreshPreview}
          >
            <Icon name="refresh" small />
          </button>
          <button
            type="button"
            className="icon-btn"
            aria-label={missing ? '找不到这个文件，打不开' : '用默认程序打开'}
            title={missing ? '找不到这个文件，打不开' : '用默认程序打开'}
            aria-disabled={missing ? true : undefined}
            data-kind="preview-default-open"
            onClick={() => {
              if (!missing) {
                openPreviewWithDefaultApp();
              }
            }}
          >
            <Icon name="external-link" small />
          </button>
          {mode === 'overlay' && (
            <button type="button" className="btn preview-back" onClick={closePreview}>
              回到对话
            </button>
          )}
          {mode !== 'overlay' && (
            <button
              type="button"
              className="icon-btn"
              aria-label="关闭预览"
              title="关闭预览"
              onClick={closePreview}
            >
              <Icon name="x" small />
            </button>
          )}
        </span>
      </header>
      {progress && <span className="preview-progress" aria-hidden="true" />}
      <div className="preview-body" ref={bodyRef} data-kind="preview-body">
        {status === 'loading' && slow && <p className="preview-hint">正在打开…</p>}
        {failure !== null && (
          <div className="preview-failure" data-kind="preview-failure">
            <p className="preview-failure-title">{failure.title}</p>
            {failure.reason === 'missing' ? (
              <>
                <p className="preview-failure-message">
                  没能打开：找不到这个文件，可能被挪走、改名或删掉了。确认它还在，再点「重试」
                </p>
                <p className="preview-failure-message" data-kind="preview-failure-path">
                  {failure.message}
                </p>
              </>
            ) : (
              failure.message !== '' && <p className="preview-failure-message">{failure.message}</p>
            )}
            <p className="preview-failure-actions">
              <button type="button" className="btn" onClick={refreshPreview}>
                重试
              </button>
              {failure.reason !== 'missing' && (
                <button type="button" className="link-btn" onClick={openPreviewWithDefaultApp}>
                  改用系统默认程序打开
                </button>
              )}
            </p>
          </div>
        )}
        {snapshot !== '' && <img className="preview-snapshot" src={snapshot} alt="" />}
      </div>
    </section>
  );
}
