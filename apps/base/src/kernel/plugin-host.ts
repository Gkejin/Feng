/**
 * 兼容导出：同进程宿主的实现已搬到 ./host/in-process-host。
 * 旧路径保留，M2 的测试与 namespacing 用例不用跟着改。
 */
export * from './host/in-process-host';
