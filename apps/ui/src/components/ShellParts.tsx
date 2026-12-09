import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ACTIVITY_JUMP } from '../host/contracts/activity';
import { Icon, type IconName } from '../host/kit/icons';
import type { RegionId } from '../host/contracts/slots';
import {
  PageBadge,
  RegionBadge,
  Slot,
  useRegion,
  useRuntime,
  useRuntimeState,
  useService,
} from '../host/react';
import { ActivityInbox } from './inbox/ActivityInbox';
import { SideFootReorder } from './SideFootReorder';
import { watchTitleBarColors } from './title-bar-colors';
import './inbox/activity.css';
import { UsageStatus, useUsageOpenPending } from './status/UsageCard';
import { moreClosesOnKey } from './status/more-keys';
import { UpdateNotice } from './update/UpdateNotice';
import { PreviewPane } from './preview/PreviewPane';
import {
  DispatchPauseButton,
  DispatchPauseState,
  DispatchReadOnlyButton,
  DispatchReadOnlyState,
  type DispatchPauseActions,
} from './status/DispatchPause';
import { isOverlayOpen, useOverlayLayer } from './preview/overlay-layers';
import { usePreview } from './preview/store';
import { useRecoveryView } from './recovery/recovery-state';
import {
  SafeModeCenter,
  SafeModeLeftNav,
  SafeModeSkippedList,
  SafeModeStatusChip,
} from './recovery/SafeModeLayout';

/** 左栏宽度和中栏最窄宽度：规格里预览放哪一档就按这两个数算。 */
const LEFT_COLUMN_WIDTH = 232;
const CENTER_MIN_WITH_PREVIEW = 480;
const PREVIEW_MIN_WIDTH = 420;
const PREVIEW_MAX_WIDTH = 720;

/** 窄档标题栏入口：图标 + 件数，点开以浮层展开对应栏，同一时刻只展开一栏（规格 3.2）。 */
function NarrowEntry({
  region,
  label,
  icon,
}: {
  readonly region: RegionId;
  readonly label: string;
  readonly icon: IconName;
}) {
  const runtime = useRuntime();
  const tab = useRuntimeState((state) => state.tab);
  const expanded = tab === region;
  return (
    <button
      type="button"
      className="tb-entry"
      aria-label={`${expanded ? '收起' : '展开'}${label}`}
      aria-expanded={expanded}
      onClick={() => runtime.show(expanded ? 'center' : region)}
    >
      <Icon name={icon} />
      <RegionBadge region={region}>
        {(badge) =>
          badge === null || badge.count === 0 ? null : (
            <span className="tb-entry-count">{badge.count}</span>
          )
        }
      </RegionBadge>
    </button>
  );
}

/**
 * 顶栏：应用名和一句全局状态（各插件各说一段）。系统标题栏已去掉，这一条就是拖动窗口的地方；
 * 最小化、最大化、关闭由 Windows 画在右侧，颜色跟着主题换。
 */
export function TitleBar({
  notice,
  onNotice,
  narrow,
}: {
  readonly notice: string;
  readonly onNotice: () => void;
  readonly narrow: boolean;
}) {
  const jump = useService(ACTIVITY_JUMP);
  const rightName = useRegion('right').meta.name;
  const ref = useRef<HTMLElement>(null);
  useEffect(() => watchTitleBarColors(ref.current), []);
  return (
    <header className="titlebar" ref={ref}>
      {narrow && <NarrowEntry region="left" label="对话列表" icon="list" />}
      <h1 className="titlebar-name">风</h1>
      {notice !== '' && (
        <button type="button" className="titlebar-notice" onClick={onNotice}>
          <span className="notice-dot" aria-hidden="true" />
          {notice}
        </button>
      )}
      <p className="titlebar-status">
        <Slot name="app.status" />
        {jump !== undefined && <ActivityInbox onJump={jump} />}
      </p>
      {narrow && <NarrowEntry region="right" label={rightName} icon="list" />}
    </header>
  );
}

/** 左栏底的一个入口：独立的几张页（记忆管理、资料库、定时任务、设置）从这里进。 */
export interface SideShortcut {
  readonly id: string;
  readonly label: string;
  readonly icon: IconName;
  readonly testId: string;
  /** 插件整页的入口：这页报了件数就在行尾标出几件。 */
  readonly pageKey?: string;
  /** 插件报的「有问题」：有说法时入口右边出一个警示色小点，读屏念「<入口名>，<说法>」。 */
  readonly alert?: SideAlertSource;
  readonly onOpen: () => void;
}

/** 左栏底入口的两组：上面插件组（按用户排的顺序），下面必备组（任务中心、插件中心、设置，钉在最下）。 */
export interface SideShortcutGroups {
  readonly plugins: readonly SideShortcut[];
  readonly essentials: readonly SideShortcut[];
  /** 设置里存的插件组顺序（含关着的）；和 saveOrder 一起给了，插件组才能拖、能用菜单和 Alt+↑/↓ 排。 */
  readonly pluginOrder?: readonly string[];
  readonly saveOrder?: (next: readonly string[]) => Promise<void>;
}

const NO_SHORTCUTS: SideShortcutGroups = { plugins: [], essentials: [] };

/**
 * 插件给左栏入口报「有问题」的形状：插件经服务「<插件编号>.side-alert」交出来，
 * getAlert 回现在的说法（空串是没问题），说法变了经 subscribe 通知。
 */
export interface SideAlertSource {
  readonly getAlert: () => string;
  readonly subscribe: (listener: () => void) => () => void;
}

const NO_ALERT: SideAlertSource = { getAlert: () => '', subscribe: () => () => undefined };

/** 左栏底一个入口按钮：图标、名字，整页入口行尾带件数；插件报了有问题时右边一个警示小点。 */
function SideFootButton({ item }: { readonly item: SideShortcut }) {
  const source = item.alert ?? NO_ALERT;
  const alert = useSyncExternalStore(source.subscribe, source.getAlert, source.getAlert);
  return (
    <button
      type="button"
      className="side-foot-item"
      data-testid={item.testId}
      aria-label={alert === '' ? undefined : `${item.label}，${alert}`}
      onClick={item.onOpen}
    >
      <Icon name={item.icon} />
      <span>{item.label}</span>
      {alert === '' ? null : (
        <span className="side-foot-alert" aria-hidden="true" data-testid="side-foot-alert" />
      )}
      {item.pageKey === undefined ? null : <SideFootCount pageKey={item.pageKey} />}
    </button>
  );
}

/** 一组入口：一个 list，每项一个 listitem 里放入口按钮。 */
function SideFootList({
  label,
  items,
}: {
  readonly label: string;
  readonly items: readonly SideShortcut[];
}) {
  return (
    <ul className="side-foot-list" role="list" aria-label={label}>
      {items.map((item) => (
        <li key={item.id} role="listitem" data-entry-id={item.id}>
          <SideFootButton item={item} />
        </li>
      ))}
    </ul>
  );
}

/**
 * 左栏底入口：插件组在上，一个都没有时整组和分隔线都不出；必备组钉在最下。
 * 两组外观一样，只靠中间一条 1px 分隔线分开。
 */
export function SideFoot({ groups }: { readonly groups: SideShortcutGroups }) {
  if (groups.plugins.length === 0 && groups.essentials.length === 0) return null;
  return (
    <nav className="side-foot" aria-label="独立页入口">
      {groups.plugins.length === 0 ? null : (
        <>
          {groups.saveOrder === undefined ? (
            <SideFootList label="插件入口" items={groups.plugins} />
          ) : (
            <SideFootReorder
              items={groups.plugins}
              order={groups.pluginOrder ?? []}
              save={groups.saveOrder}
              renderItem={(item) => <SideFootButton item={item} />}
            />
          )}
          <hr className="side-foot-divider" data-testid="side-foot-divider" />
        </>
      )}
      <SideFootList label="必备入口" items={groups.essentials} />
    </nav>
  );
}

/** 左栏底入口行尾的件数：为零不出；数字不念，读屏念插件给的那句。 */
function SideFootCount({ pageKey }: { readonly pageKey: string }) {
  return (
    <PageBadge pageKey={pageKey}>
      {(badge) =>
        badge === null || badge.count === 0 ? null : (
          <>
            <span className="side-foot-count" aria-hidden="true">
              {badge.count}
            </span>
            <span className="sr-only">，{badge.label}</span>
          </>
        )
      }
    </PageBadge>
  );
}

/**
 * 三栏：每栏一个插槽；中宽时右栏收成抽屉，抽屉条挂在中栏右缘。
 * 开了预览时宽档把右栏换成预览窗格（宽 = 窗口宽 × 40%，夹在 420–720），中栏窄到 480 以下就改成盖住中栏。
 */
export function Regions({ shortcuts = NO_SHORTCUTS }: { readonly shortcuts?: SideShortcutGroups }) {
  const runtime = useRuntime();
  const left = useRegion('left').meta;
  const center = useRegion('center').meta;
  const right = useRegion('right').meta;
  const drawerOpen = useRuntimeState((state) => state.drawerOpen);
  const previewOpen = usePreview((state) => state.open);
  const view = useRecoveryView();
  const [viewWidth, setViewWidth] = useState(() => document.documentElement.clientWidth);
  // 中档的右栏是抽屉，展开时也压到预览：跟浮层记同一本账。
  useOverlayLayer(drawerOpen);
  // 安全模式下右栏主要放这次没加载的插件清单：入口条写清是什么，不写右栏平时的名字。
  const safeRight = view !== null && view.kind === 'safe';
  const rightName = safeRight ? '这次没加载的插件' : right.name;
  const railText = safeRight ? '没加载的插件' : (right.rail ?? right.name);

  useEffect(() => {
    const measure = (): void => setViewWidth(document.documentElement.clientWidth);
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, []);

  const previewWidth = Math.min(
    PREVIEW_MAX_WIDTH,
    Math.max(PREVIEW_MIN_WIDTH, Math.round(viewWidth * 0.4)),
  );
  const centerKeepsWidth = viewWidth - LEFT_COLUMN_WIDTH - previewWidth >= CENTER_MIN_WITH_PREVIEW;
  // 宽档才把预览放进右栏；中栏会窄到 480 以下时改成盖住中栏。
  const previewInRail = previewOpen && centerKeepsWidth;
  return (
    <div
      className="main"
      style={
        previewInRail
          ? {
              gridTemplateColumns: `${LEFT_COLUMN_WIDTH}px minmax(0, 1fr) ${previewWidth}px`,
            }
          : undefined
      }
    >
      <aside className="col-left side" aria-label={left.name}>
        <div className="side-scroll">
          <Slot name="region.left" />
          {view !== null && view.kind === 'safe' && <SafeModeLeftNav view={view} />}
        </div>
        <SideFoot groups={shortcuts} />
      </aside>
      <section className="col-center sheet" aria-label={center.name}>
        <Slot name="region.center" />
        {view !== null && view.kind === 'safe' && <SafeModeCenter view={view} />}
        {previewOpen && !previewInRail && <PreviewPane mode="overlay" />}
        <RegionBadge region="right">
          {(badge) => (
            <button
              type="button"
              className="rail"
              aria-label={badge?.label ?? railText}
              aria-expanded={drawerOpen}
              onClick={() => runtime.setDrawer(!drawerOpen)}
            >
              <span className="rail-icon" aria-hidden="true">
                <Icon name="list" />
              </span>
              <span className="rail-text">{railText}</span>
              {badge !== null && badge.count > 0 && (
                <span className="rail-count">{badge.count}</span>
              )}
            </button>
          )}
        </RegionBadge>
      </section>
      <div className="drawer-overlay" onClick={() => runtime.show('center')} />
      {previewInRail ? (
        <PreviewPane mode="rail" />
      ) : (
        <aside className="col-right index" aria-label={rightName}>
          <div className="index-scroll">
            <Slot name="region.right" />
            {view !== null && view.kind === 'safe' && <SafeModeSkippedList view={view} />}
          </div>
        </aside>
      )}
    </div>
  );
}

/** 状态栏放不下的按钮收进「更多」：点开从「更多」上方弹出，再点一次或按 Esc 收起。 */
function StatusMore({
  changedCount,
  dispatchPause,
}: {
  changedCount: number;
  dispatchPause: DispatchPauseActions;
}) {
  const [open, setOpen] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  // 设置里点「订阅额度」要开用量浮层：「用量」收在「更多」里（「更多」看得见）时先展开，里面那个按钮再接走请求。
  const usagePending = useUsageOpenPending();
  useEffect(() => {
    if (usagePending && (toggle.current?.getClientRects().length ?? 0) > 0) setOpen(true);
  }, [usagePending]);
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent): void => {
      if (!moreClosesOnKey(event.key, isOverlayOpen())) return;
      setOpen(false);
      // 里面那组按钮收起就拆掉了，焦点还给「更多」，不掉到页面最外层。
      toggle.current?.focus();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);
  return (
    <span className="statusbar-more-anchor">
      <button
        ref={toggle}
        type="button"
        className="link-btn statusbar-more-toggle"
        aria-expanded={open}
        data-testid="statusbar-more"
        onClick={() => setOpen((value) => !value)}
      >
        更多
      </button>
      {open ? (
        <span className="statusbar-more" role="group">
          {changedCount > 0 ? <span>已改 {changedCount} 项</span> : null}
          <UsageStatus />
          <DispatchReadOnlyButton actions={dispatchPause} compact />
          <DispatchPauseButton actions={dispatchPause} compact />
        </span>
      ) : null}
    </span>
  );
}

/** 连上了不占位置，只有断开时才说；状态记在状态栏的 data-connection 上，测试和辅助工具读那里。 */
function ConnectionAlert({ connection }: { readonly connection: string }) {
  if (connection === '已连接') return null;
  return (
    <span className="statusbar-alert" role="status">
      连接状态：{connection}
    </span>
  );
}

export function StatusBar({
  connection,
  changedCount,
  compact,
  dispatchPause,
}: {
  connection: string;
  version: string;
  status: string;
  changedCount: number;
  compact: boolean;
  dispatchPause: DispatchPauseActions;
}) {
  const view = useRecoveryView();
  if (compact) {
    return (
      <footer className="statusbar is-compact" data-connection={connection}>
        <ConnectionAlert connection={connection} />
        <Slot name="app.statusbar" />
        <UpdateNotice />
        <DispatchReadOnlyState actions={dispatchPause} />
        <DispatchPauseState actions={dispatchPause} />
        <StatusMore changedCount={changedCount} dispatchPause={dispatchPause} />
        {view !== null && <SafeModeStatusChip view={view} compact={compact} />}
      </footer>
    );
  }
  return (
    <footer className="statusbar" data-connection={connection}>
      <ConnectionAlert connection={connection} />
      <Slot name="app.statusbar" />
      {changedCount > 0 ? (
        <span className="statusbar-secondary">已改 {changedCount} 项</span>
      ) : null}
      <span className="statusbar-actions">
        <UpdateNotice />
        <UsageStatus />
        <DispatchReadOnlyButton actions={dispatchPause} />
        <DispatchPauseButton actions={dispatchPause} />
      </span>
      <StatusMore changedCount={changedCount} dispatchPause={dispatchPause} />
      {view !== null && <SafeModeStatusChip view={view} compact={compact} />}
    </footer>
  );
}
