/**
 * 后台运行地址文件（数据/缓存/运行/基座地址.json）里有端口、令牌和 pid。
 * 成员读一次，令牌就进了会话记录，之后可能被交回、导出或同步出去；这里统一拦下读，
 * 要查任务中心现场改用任务中心工具。
 */

export const SECRET_RUNTIME_ADDRESS_FILE = '基座地址.json';

export const SECRET_FILE_GUARD_MESSAGE =
  '不读基座地址文件：里面有后台端口和令牌，读了令牌会进会话记录。要查任务中心现场，用 task_list / task_status 等任务中心工具。';

/** 路径的末段是基座地址.json 就算地址文件（不管前面是数据/缓存还是别的盘符）。 */
export function isSecretRuntimeAddressPath(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, '/').replace(/\/+$/, '');
  const name = normalized.slice(normalized.lastIndexOf('/') + 1);
  return name.toLowerCase() === SECRET_RUNTIME_ADDRESS_FILE.toLowerCase();
}

/** 命令里只要出现地址文件名就拦：shell 的读法太多，逐种识别不如一律不碰。 */
export function commandTouchesSecretRuntimeAddress(command: string): boolean {
  return /基座地址\.json/i.test(command);
}
