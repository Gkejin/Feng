import {
  acceptProgress,
  acceptReport,
  beginCheck,
  createHealthStore,
  definePlugin,
  failCheck,
  HEALTH,
  HealthSettingsSection,
  HealthStatus,
  type Disposer,
  type PluginHost,
} from '@host';

const REPORT_EVENT = 'health/report';
const PROGRESS_EVENT = 'health/progress';

function startHealth(host: PluginHost): Disposer {
  const store = createHealthStore();
  const run = async (): Promise<void> => {
    store.setState((state) => beginCheck(state));
    try {
      // 命令打到本插件自己的后端；报告与逐行进度随后由事件回来。
      await host.backend.command({ op: 'runHealthCheck' });
    } catch (error) {
      host.log.error('体检没跑成', error);
      // 原因写给人看：原始错误只进日志
      store.setState((state) => failCheck(state, '体检插件没有回话'));
    }
  };
  const stopReport = host.events.on(REPORT_EVENT, (event: { report?: unknown }) => {
    store.setState((state) => acceptReport(state, event.report));
  });
  const stopProgress = host.events.on(
    PROGRESS_EVENT,
    (event: { done?: number; total?: number; row?: unknown }) => {
      store.setState((state) => acceptProgress(state, event));
    },
  );
  // 壳连上基座就跑一遍体检，界面开得晚会漏掉那次的结果：开起来、重新连上都先要壳里存的最近一份。
  // 正在重查时不拿旧的盖掉
  const sync = async (): Promise<void> => {
    try {
      const answer: unknown = await host.backend.command({ op: 'latest' });
      const report =
        typeof answer === 'object' && answer !== null
          ? (answer as { report?: unknown }).report
          : undefined;
      if (report === undefined || report === null) return;
      if (store.getState().phase === 'checking') return;
      store.setState((state) => acceptReport(state, report));
    } catch (error) {
      host.log.error('没取到最近一次体检', error);
    }
  };
  const stopConnection = host.connection.on((connected: boolean) => {
    if (connected) void sync();
  });
  host.services.provide(HEALTH, { store, run });
  void sync();
  return () => {
    stopReport();
    stopProgress();
    stopConnection();
  };
}

export default definePlugin({
  id: 'health',
  title: '体检',
  backend: 'health',
  activate: startHealth,
  contributes: [
    { slot: 'app.status', component: HealthStatus, order: 30 },
    { slot: 'settings.section', component: HealthSettingsSection, order: 0 },
  ],
});
