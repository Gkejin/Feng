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
      {/* 窄档只留一组栏按钮，排在最左：左栏、右栏图标各画在哪一边（走查第 83 条：左右各一个一样的「☰」分不清）。 */}
      {narrow && (
        <div className="tb-entries" role="group" aria-label="展开侧栏">
          <NarrowEntry region="left" label="对话列表" icon="sidebarLeft" />
          <NarrowEntry region="right" label={rightName} icon="sidebarRight" />
        </div>
      )}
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
  /** 中栏正开着这一页：入口标成当前页（左栏常驻，看得出自己在哪）。 */
  readonly current?: boolean;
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

/** 入口出现、消失的淡入淡出时长（规格：插件中心 3.3，150ms，不做位移）。 */
export const SIDE_FOOT_FADE_MS = 150;

/** 一个入口这会儿在干什么：刚出现在淡入、刚被关掉在淡出、平常为空。 */
export type SideFootPhase = 'entering' | 'leaving' | '';

function reducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

/** 两次之间入口有什么变化：被移走的（带原来的位置）和新出现的。 */
export function sideFootChanges(
  before: readonly SideShortcut[],
  after: readonly SideShortcut[],
): {
  readonly gone: readonly { readonly item: SideShortcut; readonly index: number }[];
  readonly added: readonly string[];
} {
  const now = new Set(after.map((item) => item.id));
  const old = new Set(before.map((item) => item.id));
  return {
    gone: before.map((item, index) => ({ item, index })).filter(({ item }) => !now.has(item.id)),
    added: after.filter((item) => !old.has(item.id)).map((item) => item.id),
  };
}

/** 把正在淡出的入口插回它原来的位置（又开回来的不重复插）。 */
export function withLeavingEntries(
  items: readonly SideShortcut[],
  leaving: readonly { readonly item: SideShortcut; readonly index: number }[],
): readonly SideShortcut[] {
  const shown = [...items];
  for (const { item, index } of leaving) {
    if (shown.some((entry) => entry.id === item.id)) continue;
    shown.splice(Math.min(index, shown.length), 0, item);
  }
  return shown;
}

/**
 * 插件组的入口开关时淡入淡出：头一回画出来的不淡入（启动时不闪）；之后新出现的标「淡入」150ms，
 * 刚被移走的在原位置多留 150ms 标「淡出」，到点再拿掉。用户要求少动画时不留、不标，直接出现和消失。
 * 返回要画的入口（含正在淡出的）和每个入口的状态。
 */
export function useSideFootFade(items: readonly SideShortcut[]): {
  readonly shown: readonly SideShortcut[];
  readonly phaseOf: (id: string) => SideFootPhase;
} {
  const previous = useRef<readonly SideShortcut[] | null>(null);
  const timers = useRef(new Map<string, number>());
  const [leaving, setLeaving] = useState<readonly { item: SideShortcut; index: number }[]>([]);
  const [entering, setEntering] = useState<ReadonlySet<string>>(() => new Set());

  useEffect(() => {
    const before = previous.current;
    previous.current = items;
    if (before === null || reducedMotion()) return;
    const ids = new Set(items.map((item) => item.id));
    const { gone, added } = sideFootChanges(before, items);
    const later = (id: string, done: () => void): void => {
      const old = timers.current.get(id);
      if (old !== undefined) window.clearTimeout(old);
      timers.current.set(
        id,
        window.setTimeout(() => {
          timers.current.delete(id);
          done();
        }, SIDE_FOOT_FADE_MS),
      );
    };
    // 又开回来的不再淡出。
    setLeaving((current) => [
      ...current.filter((entry) => !ids.has(entry.item.id)),
      ...gone.filter((entry) => !current.some((old) => old.item.id === entry.item.id)),
    ]);
    for (const { item } of gone) {
      later(item.id, () =>
        setLeaving((current) => current.filter((entry) => entry.item.id !== item.id)),
      );
    }
    if (added.length > 0) {
      setEntering((current) => new Set([...current, ...added]));
      for (const id of added) {
        later(id, () =>
          setEntering((current) => new Set([...current].filter((entry) => entry !== id))),
        );
      }
    }
  }, [items]);

  useEffect(() => {
    const pending = timers.current;
    return () => {
      for (const timer of pending.values()) window.clearTimeout(timer);
      pending.clear();
    };
  }, []);

  const shown = withLeavingEntries(items, leaving);
  const leavingIds = new Set(leaving.map((entry) => entry.item.id));
  return {
    shown,
    phaseOf: (id) => (leavingIds.has(id) ? 'leaving' : entering.has(id) ? 'entering' : ''),
  };
}

/**
 * 左栏底一个入口按钮：图标、名字，整页入口行尾带件数；插件报了有问题时右边一个警示小点。
 * 正在淡出的入口点不了、拖不动、读屏不念（已经关掉了，只是还没从眼前消失）。
 */
export function SideFootButton({
  item,
  phase = '',
}: {
  readonly item: SideShortcut;
  readonly phase?: SideFootPhase;
}) {
  const source = item.alert ?? NO_ALERT;
  const alert = useSyncExternalStore(source.subscribe, source.getAlert, source.getAlert);
  const leaving = phase === 'leaving';
  return (
    <button
      type="button"
      className={'side-foot-item' + (phase === '' ? '' : ` is-${phase}`)}
      data-testid={leaving ? undefined : item.testId}
      aria-label={alert === '' ? undefined : `${item.label}，${alert}`}
      aria-current={item.current === true ? 'page' : undefined}
      aria-hidden={leaving || undefined}
      disabled={leaving}
      tabIndex={leaving ? -1 : undefined}
      onClick={leaving ? undefined : item.onOpen}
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
  phaseOf,
}: {
  readonly label: string;
  readonly items: readonly SideShortcut[];
  readonly phaseOf?: (id: string) => SideFootPhase;
}) {
  return (
    <ul className="side-foot-list" role="list" aria-label={label}>
      {items.map((item) => (
        <li key={item.id} role="listitem" data-entry-id={item.id}>
          <SideFootButton item={item} phase={phaseOf?.(item.id) ?? ''} />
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
  const { shown: plugins, phaseOf } = useSideFootFade(groups.plugins);
  if (plugins.length === 0 && groups.essentials.length === 0) return null;
  return (
    <nav className="side-foot" aria-label="独立页入口">
      {plugins.length === 0 ? null : (
        <>
          {groups.saveOrder === undefined ? (
            <SideFootList label="插件入口" items={plugins} phaseOf={phaseOf} />
          ) : (
            <SideFootReorder
              items={plugins}
              order={groups.pluginOrder ?? []}
              save={groups.saveOrder}
              renderItem={(item) => <SideFootButton item={item} phase={phaseOf(item.id)} />}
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
