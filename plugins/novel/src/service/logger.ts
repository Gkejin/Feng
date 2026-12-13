/** 插件里写日志用的接口；风里接到 plugin/log 事件，独立调试时接到控制台。 */
export interface Logger {
  info(msg: string, ...args: unknown[]): void;
  warn(msg: string, ...args: unknown[]): void;
  error(msg: string, ...args: unknown[]): void;
}

export const consoleLogger: Logger = {
  info: (m, ...a) => console.info(`[novel] ${m}`, ...a),
  warn: (m, ...a) => console.warn(`[novel] ${m}`, ...a),
  error: (m, ...a) => console.error(`[novel] ${m}`, ...a),
};
