import { PLUGIN_EVENT_OWNERS } from '@feng/contracts';

/**
 * 主界面要看的插件事件：群状态与时间线增量、审批队列与决定、执行条的确定性状态、风的系统提示词。
 * 界面要等某个插件回状态，那类事件就得登记在这里，不然主进程不转、界面永远等不到。
 * 类型和归属插件都必须匹配；别的事件仍只留在主进程（通知、唤醒锁、调试记录）。
 * 沙箱化的预加载脚本不能引本地模块，那边镜像同一张表；单测逐项对账。
 */
export const HOST_PLUGIN_EVENT_CHANNEL = 'host:plugin-event';

export const RENDERER_EVENT_OWNERS = PLUGIN_EVENT_OWNERS;
export const RENDERER_EVENT_TYPES: readonly string[] = Object.keys(PLUGIN_EVENT_OWNERS);

export function isRendererEvent(type: unknown, pluginId: unknown): boolean {
  return typeof type === 'string' && PLUGIN_EVENT_OWNERS[type] === pluginId;
}
