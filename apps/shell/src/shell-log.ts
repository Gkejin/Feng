/**
 * 窗口壳自己的日志：数据/缓存/日志/窗口壳-<日期>.log，和基座日志（基座-<日期>.log）同目录。
 * 打包后壳没有控制台，更新这类只在壳里发生的事只 console.error 的话，打包版里一个字都查不到，
 * 所以把结果和失败原因落盘；目录用壳启动时算好的（resolveRuntimeDataDirs 的 logs），写失败不抛错。
 */
import { appendFileSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';

/** 窗口壳日志文件名前缀，实际写成 窗口壳-<日期>.log。 */
export const SHELL_LOG_PREFIX = '窗口壳';
/** 单文件上限，和基座日志同一套规矩。 */
const SHELL_LOG_MAX_BYTES = 20 * 1024 * 1024;
/** 轮转后保留的旧文件份数。 */
const SHELL_LOG_KEEP = 3;

/** 本地日期：日志文件名用它，用户对得上自己那一天。 */
function shellLogStamp(now: Date): string {
  const month = `${now.getMonth() + 1}`.padStart(2, '0');
  const day = `${now.getDate()}`.padStart(2, '0');
  return `${now.getFullYear()}-${month}-${day}`;
}

function fileSizeOf(path: string): number {
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
}

/** 当前文件挪成 .1.log，旧的往后挪一格，超出保留份数的删掉。 */
function rotateShellLog(path: string, keep: number): void {
  rmSync(`${path}.${keep}`, { force: true });
  for (let index = keep - 1; index >= 1; index -= 1) {
    const from = `${path}.${index}`;
    if (existsSync(from)) {
      renameSync(from, `${path}.${index + 1}`);
    }
  }
  renameSync(path, `${path}.1`);
}

function errorText(error: unknown): string {
  if (error instanceof Error) return `${error.name}: ${error.message}`;
  try {
    return JSON.stringify(error) ?? String(error);
  } catch {
    return String(error);
  }
}

/**
 * 窗口壳日志写出口，签名和 PortableUpdateDeps.log 一致。
 * 目录不存在自动建；盘满、只读、没权限时只丢这一份，不把调用方带崩。
 */
export function createShellLog(
  logsDir: string,
  now: () => Date = () => new Date(),
  maxBytes: number = SHELL_LOG_MAX_BYTES,
  keep: number = SHELL_LOG_KEEP,
): (message: string, error?: unknown) => void {
  let stamp = '';
  let file = '';
  let size = 0;
  return (message, error) => {
    try {
      const current = shellLogStamp(now());
      if (current !== stamp) {
        stamp = current;
        file = join(logsDir, `${SHELL_LOG_PREFIX}-${current}.log`);
        size = fileSizeOf(file);
      }
      const line = error === undefined ? message : `${message} ${errorText(error)}`;
      const text = `${line}\n`;
      const bytes = Buffer.byteLength(text);
      if (size > 0 && size + bytes > maxBytes) {
        rotateShellLog(file, keep);
        size = 0;
      }
      mkdirSync(logsDir, { recursive: true });
      appendFileSync(file, text);
      size += bytes;
    } catch {
      // 盘满、只读、没权限：只丢这一份，不把调用方带崩。
    }
  };
}
