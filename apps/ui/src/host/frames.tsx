/**
 * 外部插件的 iframe 面板：照基座 /slots 的声明挂上，排进左栏、右栏和时间线末尾。
 * 它们走 postMessage 桥（bridge.ts），跟进程内的界面插件分开；这里只管取声明、排位置。
 */
import { type IframePanelDeclaration, type StartMode } from '@feng/contracts';
import { PluginFrame } from '../components/PluginFrame';
import { ChangesSection } from '../components/side-panel/ChangesSection';
import { ContextSection } from '../components/side-panel/ContextSection';
import { ContextButton } from '../components/side-panel/ContextButton';
import { EnvSection } from '../components/side-panel/EnvSection';
import { FilesSection } from '../components/side-panel/FilesSection';
import { ReviewSection } from '../components/side-panel/ReviewSection';
import { NoPluginPanel } from '../components/status/NoPluginPanel';
import type { UiPluginDefinition } from './define';
import { createStore, useStore } from './kit/store';
import { useRuntimeState } from './react';
import { fetchJson, type HostBridge } from './runtime';

interface FramesState {
  readonly panels: readonly IframePanelDeclaration[];
  /** 插件热更新一次加一，面板跟着重载。 */
  readonly reloadKey: number;
  /** 启动退档或启动时跳过了插件才出「没有已加载的插件面板」；正常空面板、用户自己关的都不打扰。 */
  readonly degraded: boolean;
}

/**
 * 要不要出「这次没打开插件」卡：只认这次启动出了岔子（退档启动、启动时跳过了插件）。
 * 用户在插件中心自己关掉的不算：那是用户的选择，卡上说「这次启动没开、重启会自动打开」是错的（真机复测第 5 条）。
 */
export function pluginsDegraded(status: {
  readonly startMode: StartMode;
  readonly skippedPlugins: number;
}): boolean {
  return status.startMode !== 'normal' || status.skippedPlugins > 0;
}

export function framePanels(bridge: HostBridge, getJson = fetchJson): UiPluginDefinition {
  const store = createStore<FramesState>(() => ({ panels: [], reloadKey: 0, degraded: false }));

  function useFrames(slot: string) {
    const panels = useStore(store, (state) => state.panels);
    const reloadKey = useStore(store, (state) => state.reloadKey);
    const loaded = useRuntimeState((state) => state.backendPlugins);
    const theme = useRuntimeState((state) => state.theme);
    const packageId = useRuntimeState((state) => state.themePackage);
    const overrides = useRuntimeState((state) => state.themeOverrides);
    return panels
      .filter((panel) => panel.slot === slot && loaded?.has(panel.pluginId) === true)
      .map((panel) => (
        <PluginFrame
          key={panel.id}
          declaration={panel}
          theme={theme}
          packageId={packageId}
          overrides={overrides}
          reloadKey={reloadKey}
        />
      ));
  }

  function LeftPanels() {
    const frames = useFrames('sidebar.panel');
    const degraded = useStore(store, (state) => state.degraded);
    const loaded = useRuntimeState((state) => state.backendPlugins);
    if (loaded === null) return null;
    if (frames.length === 0) {
      // 正常启动只是没有面板插件：整组连标题一起不显示；真没加载时才出错误卡。
      return degraded ? <NoPluginPanel /> : null;
    }
    return (
      <>
        <div className="side-sec">
          <span>插件面板</span>
        </div>
        <div className="side-panels">{frames}</div>
      </>
    );
  }

  function RightPanels() {
    const frames = useFrames('settings.section');
    return frames.length === 0 ? null : <div className="index-panels">{frames}</div>;
  }

  function FooterCards() {
    const frames = useFrames('chat.card');
    return frames.length === 0 ? null : <div className="plugin-cards">{frames}</div>;
  }

  return {
    id: 'host',
    title: '插件面板',
    activate: () => {
      let active = true;
      const loadSlots = (): void => {
        getJson('/slots')
          .then((declarations) => {
            // 基座忙时回 429 之类的错误体：不是列表就留着上一份，不拿去渲染。
            if (active && Array.isArray(declarations)) {
              store.setState({ panels: declarations as readonly IframePanelDeclaration[] });
            }
          })
          .catch(() => {
            if (active) {
              store.setState({ panels: [] });
            }
          });
      };
      loadSlots();
      // 「没加载」是退档启动的状态，不是「恰好没有面板插件」，也不是用户自己关的；只有这时才出错误卡。
      // safe 档的管家、体检、设置在名单内，只凭跳过清单会把它判成正常态，所以档位本身也算降级。
      const syncDegraded = (status: {
        readonly startMode: StartMode;
        readonly skippedPlugins: readonly unknown[];
      }): void => {
        if (active) {
          store.setState({
            degraded: pluginsDegraded({
              startMode: status.startMode,
              skippedPlugins: status.skippedPlugins.length,
            }),
          });
        }
      };
      void window.fengApp
        .getHostStatus()
        .catch(() => null)
        .then((status) => {
          if (status !== null) syncDegraded(status);
        });
      const offStartMode = window.fengApp.onHostStartModeChange(syncDegraded);
      const offPlugins = bridge.onHostPluginsChange(() => loadSlots());
      const offHmr = bridge.onHostPluginHmr(() => {
        store.setState((state) => ({ reloadKey: state.reloadKey + 1 }));
        loadSlots();
      });
      return () => {
        active = false;
        offPlugins();
        offHmr();
        offStartMode();
      };
    },
    contributes: [
      { slot: 'region.left', component: LeftPanels, order: 100 },
      // 右栏按 order 排：工作环境 10、对话容量 20、生成文件 30、文件 34、审阅 36、改动文件 40。
      // 文件、审阅只在对话绑了工作区时出现；那时改动文件合进审阅的「上一轮」，不单独画。
      // 定时任务不属于哪段对话，不放对话的右栏（走查第 83、93 条）；没内容的组整组不画。
      // 任务中心搬成整页后，右栏的名字由第一组给：「对话概览」。
      {
        slot: 'region.right',
        component: EnvSection,
        order: 10,
        region: { name: '对话概览', tab: '对话概览', rail: '对话概览' },
      },
      // 对话容量平时是对话头上的一个按钮（带用量比例），点开看明细；勾了常驻才摆进右栏。
      { slot: 'chat.header-actions', component: ContextButton, order: 50 },
      { slot: 'region.right', component: ContextSection, order: 20 },
      { slot: 'region.right', component: FilesSection, order: 34 },
      { slot: 'region.right', component: ReviewSection, order: 36 },
      { slot: 'region.right', component: ChangesSection, order: 40 },
      { slot: 'region.right', component: RightPanels, order: 100 },
      { slot: 'timeline.footer', component: FooterCards, order: 100 },
    ],
  };
}
