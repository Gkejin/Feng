/** 插件里写日志用的接口；风里接到 plugin/log 事件，交基座写日志。 */
export interface Logger {
  info(msg: string, ...args: unknown[]): void;
  warn(msg: string, ...args: unknown[]): void;
  error(msg: string, ...args: unknown[]): void;
}
