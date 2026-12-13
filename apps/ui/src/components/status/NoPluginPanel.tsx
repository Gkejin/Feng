/** 叫外壳打开插件中心的事件：插件开关表搬进了插件中心（b1c2f42），App 听到就打开那一整页。 */
export const OPEN_PLUGIN_CENTER_EVENT = 'feng-open-plugin-center';

export function requestPluginCenter(target: EventTarget = window): void {
  target.dispatchEvent(new Event(OPEN_PLUGIN_CENTER_EVENT));
}

/** S15 「没有已加载的插件面板」：按错误态呈现，跟命令失败横幅分开。 */
export function NoPluginPanel() {
  return (
    <div className="no-plugin-panel" role="status" data-kind="no-plugin-panel">
      <p className="no-plugin-panel-title">这次没打开插件</p>
      <p className="state-reason">这次启动没开插件，正常重启风以后会自动打开。</p>
      <button
        type="button"
        className="link-btn"
        data-testid="no-plugin-panel-open-center"
        onClick={() => requestPluginCenter()}
      >
        打开插件中心
      </button>
    </div>
  );
}
