// 风的路径：数据都放在风自己的目录下，程序在哪，数据就在哪（用户原话 27）。
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** 风的根目录：`apps/风/`；设了 FENG_HOME 就用它。 */
export const FENG_HOME =
  process.env['FENG_HOME'] ?? join(dirname(fileURLToPath(import.meta.url)), '..');

/** 放额外命令行程序的目录，shell.ts 找 bash 时会先看这里。 */
export function getBinDir(): string {
  return join(FENG_HOME, 'bin');
}

/** 会话记录目录。 */
export function getSessionsDir(): string {
  return join(FENG_HOME, 'sessions');
}
