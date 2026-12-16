/**
 * 中栏整页的页头和内容宽度：任务中心、资料库、记忆、画布、写小说、项目、随手记、我的资源、插件中心、设置共用一套。
 * 页头一行：页名（只写这一次，页里不再写）、页自己的动作（经 PageActions 摆进来）、最右一个关闭。
 * 内容区用 .page-content 收成同一条宽度（--page-content-max），画布、写小说这类工作台铺满（.page-content.is-full）。
 * 纯界面组件：不碰插件后端，插件经 @host 拿来用。
 */
import { createContext, useContext, useState, type ReactNode, type Ref } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './icons';
import './page-frame.css';

/** 页头里放页动作的那一格：页体里的 PageActions 经门户摆进去。undefined 是不在整页外框里，null 是那一格还没挂上。 */
const PageActionsTarget = createContext<HTMLElement | null | undefined>(undefined);

export function PageHead({
  title,
  titleId,
  titleRef,
  onClose,
  closeLabel,
  closeTestId,
  titleTestId,
  children,
}: {
  readonly title: string;
  readonly titleId?: string;
  readonly titleRef?: Ref<HTMLHeadingElement>;
  /** 给了才有右端的关闭；左栏常驻，关闭只是多一条回到对话的路。 */
  readonly onClose?: () => void;
  readonly closeLabel?: string;
  readonly closeTestId?: string;
  readonly titleTestId?: string;
  readonly children?: ReactNode;
}) {
  return (
    <header className="page-head">
      <h1
        className="page-title"
        id={titleId}
        ref={titleRef}
        tabIndex={-1}
        data-testid={titleTestId}
      >
        {title}
      </h1>
      <div className="page-head-actions">{children}</div>
      {onClose === undefined ? null : (
        <button
          type="button"
          className="icon-btn page-close"
          aria-label={closeLabel ?? `关闭${title}`}
          title={closeLabel ?? `关闭${title}`}
          data-testid={closeTestId}
          onClick={onClose}
        >
          <Icon name="x" />
        </button>
      )}
    </header>
  );
}

/** 整页外框：页头 + 页体；页体里的 PageActions 摆进页头的动作格。 */
export function PageFrame({
  head,
  className,
  children,
}: {
  /** 页头的参数（不含 children）；页头动作由页体里的 PageActions 摆进来。 */
  readonly head: Omit<Parameters<typeof PageHead>[0], 'children'>;
  readonly className?: string;
  readonly children: ReactNode;
}) {
  const [target, setTarget] = useState<HTMLElement | null>(null);
  return (
    <>
      <PageHead {...head}>
        <span className="page-head-slot" ref={setTarget} />
      </PageHead>
      <PageActionsTarget.Provider value={target}>
        <div
          className={className === undefined ? 'page-frame-body' : `page-frame-body ${className}`}
        >
          {children}
        </div>
      </PageActionsTarget.Provider>
    </>
  );
}

/**
 * 页自己的动作（新任务、新增资源…）摆进页头那一行，不在页体里再起一行标题栏。
 * 不在整页外框里（比如单测、别处借用）就原地画出来。
 */
export function PageActions({ children }: { readonly children: ReactNode }) {
  const target = useContext(PageActionsTarget);
  if (target === undefined) return <div className="page-actions-inline">{children}</div>;
  // 页头那一格刚挂上前先不画，免得动作在页体里闪一下再跳上去。
  if (target === null) return null;
  return createPortal(children, target);
}
