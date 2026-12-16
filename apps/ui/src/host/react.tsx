/**
 * 宿主的 React 一侧：插槽、出错隔离、给插件组件用的几个钩子。
 * 每份贡献各包一层出错边界：一块画崩了只换成那一块的出错提示，别的照常。
 */
import {
  Component,
  createContext,
  createElement,
  Fragment,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ComponentType,
  type ErrorInfo,
  type ReactNode,
} from 'react';
import type { RegionId, SlotName, SlotProps } from './contracts/slots';
import type { Badge, PageMeta, PluginHost, ServiceRef } from './define';
import type { PortableStateView } from '@feng/contracts';
import { useStore } from './kit/store';
import type { HostRuntime, RegionView, RuntimeState, SlotEntry } from './runtime';

const RuntimeContext = createContext<HostRuntime | null>(null);
const PluginContext = createContext<PluginHost | null>(null);

export function RuntimeProvider({
  runtime,
  children,
}: {
  readonly runtime: HostRuntime;
  readonly children: ReactNode;
}) {
  return <RuntimeContext.Provider value={runtime}>{children}</RuntimeContext.Provider>;
}

export function useRuntime(): HostRuntime {
  const runtime = useContext(RuntimeContext);
  if (runtime === null) {
    throw new Error('界面还没连上风的后台服务');
  }
  return runtime;
}

/** 拿得到运行时就给，拿不到（单测里单独画的部件）返回 null，不抛错。 */
export function useOptionalRuntime(): HostRuntime | null {
  return useContext(RuntimeContext);
}

export function useRuntimeState<T>(selector: (state: RuntimeState) => T): T {
  return useStore(useRuntime().store, selector);
}

export function useRegion(region: RegionId): RegionView {
  return useRuntimeState((state) => state.regions[region]);
}

/** 插件组件里拿自己的 PluginHost。 */
export function useHost(): PluginHost {
  const host = useContext(PluginContext);
  if (host === null) {
    throw new Error('useHost 只能在插件放进插槽的组件里用');
  }
  return host;
}

export function useService<T>(ref: ServiceRef<T>): T | undefined {
  return useRuntimeState((state) => state.services[ref.id]) as T | undefined;
}

/** 停写（移动硬盘断开）状态：从宿主的便携状态接口拿，重连后自动恢复。 */
export function usePortableState(): PortableStateView | null {
  const bridge = useRuntime().bridge;
  const [view, setView] = useState<PortableStateView | null>(null);
  useEffect(() => {
    const off = bridge.onPortableState(setView);
    void bridge
      .getPortableState()
      .then(setView)
      .catch(() => undefined);
    return off;
  }, [bridge]);
  return view;
}

/** 跟基座连上没有：装上时问一次初值，之后跟连接变化；插件不读 window.fengApp。 */
export function useHostConnected(): boolean {
  const bridge = useRuntime().bridge;
  const [connected, setConnected] = useState(false);
  useEffect(() => {
    let alive = true;
    void bridge
      .getHostStatus()
      .then((status) => {
        if (alive) setConnected(status.connected);
      })
      .catch(() => undefined);
    const off = bridge.onHostConnectionChange((next) => setConnected(next));
    return () => {
      alive = false;
      off();
    };
  }, [bridge]);
  return connected;
}

/** 插件定义里 requires 写了的服务：装上时一定有。 */
export function useRequiredService<T>(ref: ServiceRef<T>): T {
  const service = useService(ref);
  if (service === undefined) {
    throw new Error(`缺服务 ${ref.id}`);
  }
  return service;
}

/** 等着落焦点的目标里前缀对得上的那个（去掉前缀后的部分）；焦点落好或找不到目标时调 done。 */
export function useFocusTarget(prefix: string): readonly [string, () => void] {
  const host = useHost();
  const target = useRuntimeState((state) => state.focus);
  const id = target.startsWith(prefix) ? target.slice(prefix.length) : '';
  const done = useCallback(() => {
    if (id !== '') {
      host.focus.done(`${prefix}${id}`);
    }
  }, [host, prefix, id]);
  return [id, done];
}

type FaultVariant = 'block' | 'inline' | 'toast';

function variantOf(slot: SlotName): FaultVariant {
  if (slot === 'app.status') {
    return 'inline';
  }
  return slot === 'app.overlay' ? 'toast' : 'block';
}

/**
 * 出错提示：说哪块坏了、别的还能用、点哪里继续，每种样子都带「重试」。
 * 出错代号不往界面上印，只记在 data-fault-code 上给测试和排查读；技术细节进日志。
 */
export function Fault({
  variant,
  pluginId,
  title,
  code,
  onRetry,
}: {
  readonly variant: FaultVariant;
  readonly pluginId: string;
  readonly title: string;
  readonly code: string;
  readonly onRetry: () => void;
}) {
  if (variant === 'inline') {
    return (
      <span
        className="plugin-fault"
        role="alert"
        data-plugin-fault={pluginId}
        data-fault-code={code}
      >
        {title}出错了{' '}
        <button type="button" className="link-btn" onClick={onRetry}>
          重试
        </button>
      </span>
    );
  }
  const className =
    variant === 'toast' ? 'is-error plugin-fault plugin-fault-toast' : 'is-error plugin-fault';
  return (
    <div className={className} role="alert" data-plugin-fault={pluginId} data-fault-code={code}>
      <p className="state-reason">
        「{title}」这块出错了，别的部分照常能用。点「重试」再试一次，还不行就重启风。
      </p>
      <button type="button" className="ctl" onClick={onRetry}>
        重试
      </button>
    </div>
  );
}

interface BoundaryProps {
  readonly pluginId: string;
  readonly title: string;
  readonly where: string;
  /** silent：出错时不提示，换成 fallback（件数这类可有可无的东西）。 */
  readonly variant: FaultVariant | 'silent';
  readonly fallback?: ReactNode;
  readonly log: HostRuntime['logError'];
  readonly children: ReactNode;
}

interface BoundaryState {
  readonly failed: boolean;
  readonly attempt: number;
}

class PluginBoundary extends Component<BoundaryProps, BoundaryState> {
  override state: BoundaryState = { failed: false, attempt: 0 };

  static getDerivedStateFromError(): Partial<BoundaryState> {
    return { failed: true };
  }

  override componentDidCatch(error: unknown, info: ErrorInfo): void {
    this.props.log(this.props.pluginId, `${this.props.where}画的时候出错`, {
      error,
      componentStack: info.componentStack,
    });
  }

  private readonly retry = (): void => {
    this.setState((state) => ({ failed: false, attempt: state.attempt + 1 }));
  };

  override render(): ReactNode {
    if (!this.state.failed) {
      return <Fragment key={this.state.attempt}>{this.props.children}</Fragment>;
    }
    if (this.props.variant === 'silent') {
      return this.props.fallback ?? null;
    }
    return (
      <Fault
        variant={this.props.variant}
        pluginId={this.props.pluginId}
        title={this.props.title}
        code="UI_PLUGIN_CRASH"
        onRetry={this.retry}
      />
    );
  }
}

function SlotItem({
  entry,
  slot,
  props,
}: {
  readonly entry: SlotEntry;
  readonly slot: SlotName;
  readonly props: object;
}) {
  const runtime = useRuntime();
  const variant = variantOf(slot);
  if (entry.kind === 'failed') {
    // 时间线里一行一个插槽，启动失败的插件不在每一行都报一遍，栏里那块提示就够了。
    if (slot.startsWith('timeline.')) {
      return null;
    }
    return (
      <Fault
        variant={variant}
        pluginId={entry.pluginId}
        title={entry.title}
        code="UI_PLUGIN_START"
        onRetry={() => runtime.retry(entry.pluginId)}
      />
    );
  }
  return (
    <PluginBoundary
      pluginId={entry.pluginId}
      title={entry.title}
      where={`插槽 ${slot} `}
      variant={variant}
      log={runtime.logError}
    >
      <PluginContext.Provider value={entry.host}>
        {createElement(entry.contribution.component as ComponentType<object>, props)}
      </PluginContext.Provider>
    </PluginBoundary>
  );
}

/** 整页工作区一页：哪份贡献、叫什么。 */
export interface PageEntry {
  readonly key: string;
  readonly pluginId: string;
  readonly meta: PageMeta;
}

/** 列出插件放进 app.page 的整页工作区；没写 page 的贡献不算，启动失败的也不出入口。 */
export function usePages(): readonly PageEntry[] {
  const entries = useRuntimeState((state) => state.slots['app.page']);
  return useMemo(
    () =>
      entries.flatMap((entry) =>
        entry.kind === 'active' && entry.contribution.page !== undefined
          ? [{ key: entry.key, pluginId: entry.pluginId, meta: entry.contribution.page }]
          : [],
      ),
    [entries],
  );
}

/** 只画 app.page 里的那一页；那页的插件卸掉了就什么也不画，由调用方关掉。 */
export function PageSlot({ pageKey }: { readonly pageKey: string }) {
  const entry = useRuntimeState((state) =>
    state.slots['app.page'].find((item) => item.key === pageKey),
  );
  return entry === undefined ? null : <SlotItem entry={entry} slot="app.page" props={{}} />;
}

/**
 * 插槽：按先后画出各插件放进来的组件；separator 夹在相邻两份中间。
 * only / except 按插件编号只画、不画哪几家（插件中心详情只画这一家的设置那节，设置页就不再画它）。
 */
export function Slot<S extends SlotName>({
  name,
  props,
  separator,
  only,
  except,
}: {
  readonly name: S;
  readonly props?: SlotProps[S];
  readonly separator?: ReactNode;
  readonly only?: readonly string[];
  readonly except?: readonly string[];
}) {
  const all = useRuntimeState((state) => state.slots[name]);
  const entries = all.filter(
    (entry) =>
      (only?.includes(entry.pluginId) ?? true) && !(except?.includes(entry.pluginId) ?? false),
  );
  return (
    <>
      {entries.map((entry, index) => (
        <Fragment key={entry.key}>
          {index > 0 ? separator : null}
          <SlotItem entry={entry} slot={name} props={props ?? {}} />
        </Fragment>
      ))}
    </>
  );
}

function BadgeCall({
  useBadge,
  render,
}: {
  readonly useBadge: () => Badge | null;
  readonly render: (badge: Badge | null) => ReactNode;
}) {
  return <>{render(useBadge())}</>;
}

/** 某一栏的件数：由给这一栏起名的插件报；没人报或报的时候出错，就当没有件数。 */
export function RegionBadge({
  region,
  children,
}: {
  readonly region: RegionId;
  readonly children: (badge: Badge | null) => ReactNode;
}) {
  const runtime = useRuntime();
  const source = useRuntimeState((state) => state.regions[region].badge);
  const useBadge = source?.contribution.useBadge;
  if (source === null || useBadge === undefined) {
    return <>{children(null)}</>;
  }
  return (
    <PluginBoundary
      key={source.key}
      pluginId={source.pluginId}
      title={source.title}
      where={`${region} 栏的件数`}
      variant="silent"
      fallback={children(null)}
      log={runtime.logError}
    >
      <PluginContext.Provider value={source.host}>
        <BadgeCall useBadge={useBadge} render={children} />
      </PluginContext.Provider>
    </PluginBoundary>
  );
}

/** 一张插件整页的件数：左栏底入口上显示；那页没报件数或报的时候出错，就当没有。 */
export function PageBadge({
  pageKey,
  children,
}: {
  readonly pageKey: string;
  readonly children: (badge: Badge | null) => ReactNode;
}) {
  const runtime = useRuntime();
  const source = useRuntimeState((state) =>
    state.slots['app.page'].find((item) => item.key === pageKey),
  );
  const useBadge = source?.contribution.useBadge;
  if (source?.kind !== 'active' || useBadge === undefined) {
    return <>{children(null)}</>;
  }
  return (
    <PluginBoundary
      key={source.key}
      pluginId={source.pluginId}
      title={source.title}
      where="整页入口的件数"
      variant="silent"
      fallback={children(null)}
      log={runtime.logError}
    >
      <PluginContext.Provider value={source.host}>
        <BadgeCall useBadge={useBadge} render={children} />
      </PluginContext.Provider>
    </PluginBoundary>
  );
}

/** 整个界面的最后一道：宿主自己画崩了才到这里，给一个重新加载。 */
export class RootBoundary extends Component<
  { readonly children: ReactNode },
  { readonly failed: boolean }
> {
  override state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override componentDidCatch(error: unknown, info: ErrorInfo): void {
    console.error('[界面] 宿主画崩了', error, info.componentStack);
  }

  override render(): ReactNode {
    if (!this.state.failed) {
      return this.props.children;
    }
    return (
      <div className="is-error app-fault" role="alert" data-fault-code="UI_HOST_CRASH">
        <p className="state-reason">界面出错了。点「重新加载」再试一次，还不行就关掉风再打开。</p>
        <button type="button" className="ctl" onClick={() => window.location.reload()}>
          重新加载
        </button>
      </div>
    );
  }
}
