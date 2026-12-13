import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const SHELL_DIR = join(__dirname, '..', '..', 'apps', 'shell');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    if (name === 'node_modules' || name === 'dist') {
      return [];
    }
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      return sourceFiles(path);
    }
    return /\.[cm]?ts$/u.test(name) && !name.endsWith('.test.ts') ? [path] : [];
  });
}

/**
 * 双击打开时壳没有控制台：壳拉子进程只要有一路标准输入输出写成继承，Electron 就去复制一个不存在的句柄，
 * 整个应用一启动就崩（2026-11-27 体验版双击打不开；测试和开发都从管道或终端起，一直没暴露）。
 */
describe('壳拉子进程不继承标准输入输出', () => {
  it('apps/shell 的源码里没有 inherit', () => {
    const offenders = sourceFiles(SHELL_DIR)
      .filter((path) => /['"`]inherit['"`]/u.test(readFileSync(path, 'utf8')))
      .map((path) => relative(SHELL_DIR, path));
    expect(offenders).toEqual([]);
  });
});
