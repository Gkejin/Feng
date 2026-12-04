/** S15 「没有已加载的插件面板」：按错误态呈现，跟命令失败横幅分开。 */
export function NoPluginPanel() {
  return (
    <div className="no-plugin-panel" role="status" data-kind="no-plugin-panel">
      <p className="no-plugin-panel-title">这次没打开插件</p>
      <p className="state-reason">这次启动没开插件，正常重启风以后会自动打开。</p>
      <button
        type="button"
        className="link-btn"
        onClick={() => {
          window.location.hash = '#/settings/plugins';
        }}
      >
        看看插件设置
      </button>
    </div>
  );
}
