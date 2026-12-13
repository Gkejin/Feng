/** M9 派活插件：全文件通用的小工具：对象判定和取字符串。 */
export function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function str(value, fallback = '') {
  return typeof value === 'string' && value !== '' ? value : fallback;
}
