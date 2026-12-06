import { readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { CORE_MEMORY_PATHS } from '@feng/contracts';

/** 读规则要用到的两样文件操作；测试换成假的。 */
export interface RulesFileSystem {
  isDirectory(path: string): boolean;
  readText(path: string): string;
}

const realFileSystem: RulesFileSystem = {
  isDirectory: (path) => statSync(path).isDirectory(),
  readText: (path) => readFileSync(path, 'utf8'),
};

/**
 * 「加载记忆规则」带进新对话的规则文本。设置里的规则路径可以是一份文件，也可以是「我的」这样的记忆文件夹：
 * 文件就读它；文件夹先读「记忆/通用记忆.md」，没有再读最外层的通用记忆.md
 * （各家 AI 每次开工前读的那份核心记忆，位置挪进「记忆」的、还没挪的两个都认）。
 * 读不到给空串，不让对话起不来。
 */
export function readRulesText(path: string, fs: RulesFileSystem = realFileSystem): string {
  if (path === '') return '';
  try {
    const target = resolve(path);
    if (!fs.isDirectory(target)) return fs.readText(target);
    for (const relative of CORE_MEMORY_PATHS) {
      try {
        return fs.readText(join(target, ...relative.split('/')));
      } catch {
        // 这个位置没有，看下一个。
      }
    }
    return '';
  } catch {
    return '';
  }
}
