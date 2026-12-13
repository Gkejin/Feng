import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { dirname } from 'node:path';
import { AppError, type BaseRuntimeAddress } from '@feng/contracts';
import { log } from './log';

/** 权限命令超时：卡住不能拖住基座启动。 */
const COMMAND_TIMEOUT_MS = 5_000;

/** 当前 Windows 账号：优先 whoami（带域名），拿不到再用 USERDOMAIN + 用户名拼。 */
function currentWindowsAccount(): string {
  const who = spawnSync('whoami', {
    encoding: 'utf8',
    windowsHide: true,
    timeout: COMMAND_TIMEOUT_MS,
  });
  let account = who.status === 0 && who.error === undefined ? (who.stdout ?? '').trim() : '';
  if (account === '') {
    account = userInfo().username;
  }
  if (!account.includes('\\')) {
    const domain = process.env['USERDOMAIN']?.trim();
    if (domain !== undefined && domain !== '') {
      account = `${domain}\\${account}`;
    }
  }
  return account;
}

/**
 * 收紧地址文件权限：Windows 上先去掉继承再只给当前账号完全控制；其他系统设 0600。
 * 权限命令失败（FAT 盘、非管理员、命令不存在）只记一行日志，不挡地址文件和基座启动。
 */
function restrictAddressFile(file: string): void {
  try {
    if (process.platform !== 'win32') {
      chmodSync(file, 0o600);
      return;
    }
    const result = spawnSync(
      'icacls',
      [file, '/inheritance:r', '/grant:r', `${currentWindowsAccount()}:F`],
      { encoding: 'utf8', windowsHide: true, timeout: COMMAND_TIMEOUT_MS },
    );
    if (result.error !== undefined) {
      throw result.error;
    }
    if (result.status !== 0) {
      const detail = (result.stderr ?? '').trim();
      throw new Error(detail === '' ? `icacls 退出码 ${String(result.status)}` : detail);
    }
  } catch (error: unknown) {
    log.warn(
      'base:runtime-address',
      `收紧地址文件权限失败（${file}）：${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/**
 * 先写同目录临时文件再改名：读的一方要么读到完整一份，要么读不到，不会读到写了一半的 JSON。
 * 文件里有令牌，改名前先把临时文件权限收紧，改名后权限跟着过去。
 * 目录只读、盘满等写不出去的情况抛带路径和原因的明确错误，由基座的启动失败路径接住。
 */
export function writeRuntimeAddress(file: string, address: BaseRuntimeAddress): void {
  let temp = '';
  try {
    mkdirSync(dirname(file), { recursive: true });
    temp = `${file}.${String(process.pid)}.tmp`;
    writeFileSync(temp, `${JSON.stringify(address, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
    restrictAddressFile(temp);
    renameSync(temp, file);
  } catch (error: unknown) {
    // 临时文件里带令牌，写失败也别留半份在盘上；清不掉就算了，不让清理盖掉主错误。
    if (temp !== '') {
      try {
        rmSync(temp, { force: true });
      } catch {
        // 清理失败不改变下面的明确报错。
      }
    }
    const reason = error instanceof Error ? error.message : String(error);
    throw new AppError('data-dir-unwritable', `数据目录不可写：${file}：${reason}`, error);
  }
}

/** 退出时删掉地址文件；删不掉（盘只读、已经被删）也不能挡住关停。 */
export function removeRuntimeAddress(file: string): void {
  try {
    rmSync(file, { force: true });
  } catch {
    // 关停路径上删不掉只能算了，下次启动会覆盖。
  }
}
