/** 主界面插件事件按类型登记归属；base、shell 和 renderer 共用这份来源口径。 */
export const PLUGIN_EVENT_OWNERS: Readonly<Record<string, string>> = {
  'groups/state': 'groups',
  'groups/timeline': 'groups',
  'groups/running-stale-alert': 'groups',
  'approvals/state': 'approvals',
  'approvals/decision': 'approvals',
  'approvals/notice': 'approvals',
  'render-run/state': 'render-run',
  'session-cleanup/state': 'session-cleanup',
  'dispatch/state': 'dispatch',
  'dispatch/notice': 'dispatch',
  'task-board/state': 'task-board',
  'health/report': 'health',
  'health/progress': 'health',
  'member-feng/state': 'member-feng',
  'dispatch-rules/state': 'dispatch-rules',
  'memory/state': 'memory',
  'worktrees/state': 'worktrees',
  'ui-frame/templates': 'ui-frame',
  'ui-frame/overall-status': 'ui-frame',
  'gemini-bridge/state': 'gemini-bridge',
  'canvas/state': 'canvas',
  'novel/state': 'novel',
  'novel/event': 'novel',
  'projects/state': 'projects',
  'projects/files': 'projects',
  'quick-memo/state': 'quick-memo',
  'my-resources/state': 'my-resources',
  'knowledge/state': 'knowledge',
  // 定时任务页要收插件的命令回执（没办成时带 ok:false 和原因）；清单照旧经派活状态并进来。
  'schedule/state': 'schedule',
};

/**
 * 基座广播事件的唯一注册表：键是监听的事件类型，值是允许的真实来源插件。
 * 渲染进程只放行上面的 PLUGIN_EVENT_OWNERS，两张表职责不同、互不冒充。
 */
export const BASE_PLUGIN_EVENT_OWNERS: Readonly<Record<string, readonly string[]>> = {
  // 我的资源在续费或到期前 3 天发系统通知，经外壳按用户的通知设置弹出。
  'notify/test': ['sample-panel', 'my-resources'],
  'member/activity': ['sample-panel'],
  'render-run/state': ['render-run'],
  'groups/state': ['groups'],
  'groups/timeline': ['groups'],
  'groups/preview': ['groups'],
  'groups/running-stale-alert': ['groups'],
  'avatar/updated': ['groups'],
  'approvals/state': ['approvals'],
  'approvals/decision': ['approvals'],
  'approvals/notice': ['approvals'],
  'guard/hit': ['guard'],
  'audit/entry': ['approvals', 'guard', 'member-marvis', 'worktrees'],
  'dispatch/state': ['dispatch'],
  'dispatch/notice': ['dispatch', 'member-marvis'],
  // 定时任务插件从派活插件里分出来以后，自己的状态和通知由它发；外壳再把它们并回界面的派活状态。
  'schedule/state': ['schedule'],
  'schedule/notice': ['schedule'],
  'task-board/state': ['task-board'],
  'task-board/log': ['task-board'],
  'health/report': ['health'],
  'health/progress': ['health'],
  'worktrees/state': ['worktrees'],
  'worktrees/path': ['worktrees'],
  'memory/state': ['memory'],
  'dispatch-rules/state': ['dispatch-rules'],
  'member-feng/state': ['member-feng'],
  'session-cleanup/state': ['session-cleanup'],
  // 主助手那个群里的风经 MCP 调主助手的工具，结果在主助手的状态里；MCP 连的是基座，所以基座得广播它。
  'butler/state': ['butler'],
  // 任务中心 MCP 的 Gemini 命令由外壳转给插件，回执状态经基座广播给外壳认领。
  'gemini-bridge/state': ['gemini-bridge'],
  // 画布命令由界面经外壳转给 canvas 插件，回执状态经基座广播给外壳认领。
  'canvas/state': ['canvas'],
  // 写小说命令由界面经外壳转给 novel 插件，回执和写作中的片段经基座广播给外壳认领。
  'novel/state': ['novel'],
  'novel/event': ['novel'],
  // 项目工作台命令由界面经外壳转给 projects 插件，回执和清单变化经基座广播给外壳认领。
  'projects/state': ['projects'],
  // 右栏「文件」「审阅」看工作区：回执带文件内容，单走一个不以 /state 结尾的事件，不进 MCP 回包攒的状态。
  'projects/files': ['projects'],
  // 随手记命令由界面和速记小窗经外壳转给 quick-memo 插件，回执经基座广播给外壳认领。
  'quick-memo/state': ['quick-memo'],
  // 我的资源命令由界面经外壳转给 my-resources 插件，回执和清单变化经基座广播给外壳认领。
  'my-resources/state': ['my-resources'],
  // 任务中心 MCP 的资料库命令由外壳转给 knowledge 插件，回执状态经基座广播给外壳认领。
  'knowledge/state': ['knowledge'],
  // 模型服务命令由外壳转给 model-services 插件，回执状态经基座广播给外壳认领。
  'model-services/state': ['model-services'],
  'ui-frame/templates': ['ui-frame'],
  'ui-frame/overall-status': ['ui-frame'],
  'member/update': ['acp-driver', 'member-marvis'],
  'member/attention': ['acp-driver', 'member-marvis'],
  'usage/updated': ['acp-driver'],
  'context/compacted': ['acp-driver'],
  'acp/state': ['acp-driver', 'member-marvis'],
  'acp/traffic': ['acp-driver'],
};

/** 发给插件的命令用独立目标字段；pluginId 始终只表示真实发出者。 */
export const PLUGIN_TARGET_FIELD = 'targetPluginId';
export const ACP_DRIVER_PLUGIN_ID = 'acp-driver';

export interface PluginCommandRoute {
  readonly target: string;
  readonly sources: readonly string[];
}

/** 命令按「目标 + 允许来源」登记，不沿用单归属的事件表。 */
export const PLUGIN_COMMAND_ROUTES: Readonly<Record<string, PluginCommandRoute>> = {
  'acp/command': {
    target: ACP_DRIVER_PLUGIN_ID,
    sources: ['dispatch', 'groups', 'render-run'],
  },
};

export function pluginEventOwner(type: unknown): string | undefined {
  return typeof type === 'string' ? PLUGIN_EVENT_OWNERS[type] : undefined;
}

export function isBasePluginEvent(type: unknown, pluginId: unknown): boolean {
  if (typeof type !== 'string' || typeof pluginId !== 'string') {
    return false;
  }
  return BASE_PLUGIN_EVENT_OWNERS[type]?.includes(pluginId) === true;
}

export function pluginCommandRoute(type: unknown): PluginCommandRoute | undefined {
  return typeof type === 'string' ? PLUGIN_COMMAND_ROUTES[type] : undefined;
}

export function isPluginCommandForTarget(
  type: unknown,
  record: Readonly<Record<string, unknown>>,
  target: unknown,
): boolean {
  const route = pluginCommandRoute(type);
  const source = record['pluginId'];
  return (
    route !== undefined &&
    route.target === target &&
    record[PLUGIN_TARGET_FIELD] === target &&
    typeof source === 'string' &&
    route.sources.includes(source)
  );
}

/** 基座只改来源，不碰调用方写明的目标。 */
export function withPluginSource(payload: unknown, pluginId: string): Record<string, unknown> {
  const record =
    typeof payload === 'object' && payload !== null && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : { value: payload };
  return { ...record, pluginId };
}
