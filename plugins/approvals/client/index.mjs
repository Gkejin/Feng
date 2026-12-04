/** iframe 入口留空：审批的界面（签条、任务中心、顶栏件数）是进程内界面插件，在 client/ui/。 */
export function mount() {
  return () => undefined;
}
