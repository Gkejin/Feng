import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  GUARDED_REAL_FILES,
  REAL_DISPATCH_CONFIG,
  changedRealFiles,
  fingerprintRealFiles,
} from '../e2e/helpers/realFiles.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.(?:[cm]?[jt]s)$/.test(name) ? [path] : [];
  });
}

// 2026-11-27 S09r5 截图用例没把派活配置改道到临时副本，点「定时休息」写进了真文件。
describe('e2e 不写应用默认读写的真文件', () => {
  it('守着的测试夹具不会被用例改写', () => {
    expect(REAL_DISPATCH_CONFIG.endsWith('派活配置.fixture.json')).toBe(true);
    expect(GUARDED_REAL_FILES).toContain(REAL_DISPATCH_CONFIG);
  });

  it('真路径只在 realFiles.mjs 一处写，用例要用就引它', () => {
    const fixed = /通用记忆分支[\\/]+派活配置\.json/;
    const offenders = sources(join(root, 'tests', 'e2e'))
      .filter((file) => !file.endsWith('realFiles.mjs') && !file.endsWith('realFiles.d.mts'))
      .filter((file) => fixed.test(readFileSync(file, 'utf8')))
      .map((file) => relative(root, file));
    expect(offenders).toEqual([]);
  });

  it('内容变了、读不到了都算变了，没变不报', () => {
    const file = join(root, 'package.json');
    const missing = join(root, '不存在的文件.json');
    const before = fingerprintRealFiles([file, missing]);
    expect(before[missing]).toBe('读不到');
    expect(changedRealFiles(before)).toEqual([]);
    expect(changedRealFiles({ ...before, [file]: '旧指纹' })).toEqual([file]);
    expect(changedRealFiles({ [missing]: '旧指纹' })).toEqual([missing]);
  });
});
