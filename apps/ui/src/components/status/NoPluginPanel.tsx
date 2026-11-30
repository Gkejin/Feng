/** S15 「没有已加载的插件面板」：按错误态呈现，跟命令失败横幅分开。 */
export function NoPluginPanel() {
  return (
    <div className="no-plugin-panel" role="status" data-kind="no-plugin-panel">
      <p className="no-plugin-panel-title">没有已加载的插件面板</p>
      <p className="state-reason">插件这次没加载，回到正常启动后会重新加载。</p>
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
