// Node 22.23 的 fs.cpSync 在 Windows 上遇到非 ASCII 路径会出错：目标目录名可能变成乱码，
// 源路径带中文时甚至会让进程直接崩掉（0xC0000409）。这里用 mkdirSync/copyFileSync 自己做递归拷贝，
// 路径原样按 UTF-16 传给系统，中文源、中文目标都能稳定工作。
import {
  chmodSync,
  copyFileSync,
  lstatSync,
  mkdirSync,
  readlinkSync,
  readdirSync,
  realpathSync,
  symlinkSync,
} from 'node:fs';
import { join } from 'node:path';

/**
 * 递归复制目录或文件。filter 收到的是源路径，返回 false 的项不复制（目录会整棵跳过）。
 * 符号链接默认原样保留；建链接失败时退回复制它指向的实际内容。
 */
export function copyTree(from, to, { filter } = {}) {
  if (filter !== undefined && !filter(from)) return;
  const stat = lstatSync(from);
  if (stat.isSymbolicLink()) {
    try {
      symlinkSync(readlinkSync(from), to);
    } catch {
      copyTree(realpathSync(from), to, { filter });
    }
    return;
  }
  if (stat.isDirectory()) {
    mkdirSync(to, { recursive: true, mode: stat.mode & 0o777 });
    for (const name of readdirSync(from)) {
      copyTree(join(from, name), join(to, name), { filter });
    }
    return;
  }
  if (stat.isFile()) {
    copyFileSync(from, to);
    try {
      chmodSync(to, stat.mode & 0o777);
    } catch {
      // Windows 上 chmod 基本不生效；复制内容本身已经成功。
    }
    return;
  }
  throw new Error(`不能复制这种文件类型：${from}`);
}
