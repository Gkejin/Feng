import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readRulesText, type RulesFileSystem } from './memory-rules';

function fakeFileSystem(files: Readonly<Record<string, string>>, folders: readonly string[]) {
  const read: string[] = [];
  const fs: RulesFileSystem = {
    isDirectory: (path) => folders.map((folder) => resolve(folder)).includes(path),
    readText: (path) => {
      read.push(path);
      const text = files[path];
      if (text === undefined) throw new Error('读不到 ' + path);
      return text;
    },
  };
  return { fs, read };
}

describe('加载记忆规则读哪份', () => {
  const home = resolve('D:/风/数据/我的');
  const core = join(home, '通用记忆.md');
  const nestedCore = join(home, '记忆', '通用记忆.md');

  it('规则路径是「我的」这样的文件夹：没有新位置时读最外层的通用记忆.md', () => {
    const { fs, read } = fakeFileSystem({ [core]: '# 通用记忆' }, [home]);
    expect(readRulesText(home, fs)).toBe('# 通用记忆');
    // 先找「记忆/通用记忆.md」，没有才找最外层的。
    expect(read).toEqual([nestedCore, core]);
  });

  it('核心记忆挪进了「记忆」：先认 记忆/通用记忆.md', () => {
    const { fs, read } = fakeFileSystem({ [nestedCore]: '# 挪进来的通用记忆' }, [home]);
    expect(readRulesText(home, fs)).toBe('# 挪进来的通用记忆');
    expect(read).toEqual([nestedCore]);
  });

  it('只有最外层的也读得到：两个位置都在时先读「记忆」里的', () => {
    const both = fakeFileSystem({ [nestedCore]: '# 记忆里的', [core]: '# 最外层的' }, [home]);
    expect(readRulesText(home, both.fs)).toBe('# 记忆里的');
    expect(both.read).toEqual([nestedCore]);
    const outer = fakeFileSystem({ [core]: '# 最外层的' }, [home]);
    expect(readRulesText(home, outer.fs)).toBe('# 最外层的');
    expect(outer.read).toEqual([nestedCore, core]);
    // 两个位置都没有：两处都找过，最后还是空串。
    const none = fakeFileSystem({}, [home]);
    expect(readRulesText(home, none.fs)).toBe('');
    expect(none.read).toHaveLength(2);
  });

  it('规则路径是一份文件就读它；空路径、读不到都给空串', () => {
    const file = resolve('D:/别处/规则.md');
    const { fs } = fakeFileSystem({ [file]: '只读这份' }, []);
    expect(readRulesText(file, fs)).toBe('只读这份');
    expect(readRulesText('', fs)).toBe('');
    expect(readRulesText(resolve('D:/没有/这份.md'), fs)).toBe('');
    // 文件夹里两个位置都没有核心记忆也给空串。
    expect(readRulesText(home, fakeFileSystem({}, [home]).fs)).toBe('');
  });

  it('不传假文件系统时照真盘读：文件夹读通用记忆.md，文件读它自己', () => {
    const root = mkdtempSync(join(tmpdir(), 'feng-rules-'));
    try {
      writeFileSync(join(root, '通用记忆.md'), '# 真盘上的通用记忆', 'utf8');
      writeFileSync(join(root, '别的.md'), '别的规则', 'utf8');
      expect(readRulesText(root)).toBe('# 真盘上的通用记忆');
      expect(readRulesText(join(root, '别的.md'))).toBe('别的规则');
      expect(readRulesText(join(root, '没有这份.md'))).toBe('');
      // 核心记忆挪进「记忆」：真盘上也先读那一份。
      mkdirSync(join(root, '记忆'));
      writeFileSync(join(root, '记忆', '通用记忆.md'), '# 真盘上挪进记忆的', 'utf8');
      expect(readRulesText(root)).toBe('# 真盘上挪进记忆的');
    } finally {
      // 测试自己建的临时目录，用完当场删。
      rmSync(root, { recursive: true, force: true });
    }
  });
});
