import type { ConnectionState } from './connection';
import { toneOfState } from './status-text';

/**
 * 左栏「Gemini 网页版」入口上的警示小点：断线、没登录、页面出错、端口被占、扩展文件夹没备好时出，
 * 连上了、还在看、还没装过都不出。外壳按「<插件编号>.side-alert」这个服务名来取，形状见 SideAlertSource。
 */
export const SIDE_ALERT_SERVICE = 'gemini-bridge.side-alert';

/** 入口上那个小点的说法：读屏念成「Gemini 网页版，连接有问题」；没问题是空串。 */
export function sideAlertOf(state: ConnectionState): string {
  return toneOfState(state) === 'warn' ? '连接有问题' : '';
}

/** 交给外壳的形状：取现在的说法，变了通知一声。 */
export interface SideAlertSource {
  readonly getAlert: () => string;
  readonly subscribe: (listener: () => void) => () => void;
}
