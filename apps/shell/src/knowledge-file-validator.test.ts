import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createKnowledgeFileValidator } from './knowledge-file-validator';

/** 路径都在系统临时目录里拼，realpath/lstat 是假件，不碰真实文件。 */
const ROOT = resolve(tmpdir(), 'kb-validator-test');
const key = (path: string) => resolve(ROOT, path);

function deps(
  options: {
    outside?: Set<string>;
    links?: Set<string>;
    missing?: Set<string>;
  } = {},
) {
  const outside = options.outside ?? new Set<string>();
  const links = options.links ?? new Set<string>();
  const missing = options.missing ?? new Set<string>();
  return {
    realpath: (path: string) =>
      missing.has(path)
        ? Promise.reject(new Error('没了'))
        : Promise.resolve(outside.has(path) ? key('outside.png') : path),
    lstat: (path: string) => Promise.resolve({ isSymbolicLink: () => links.has(path) }),
  };
}

describe('createKnowledgeFileValidator', () => {
  const directory = key('知识');

  it('只放行索引里、资料文件夹里、非符号链接的文件', async () => {
    const indexed = new Set([key('知识/红.png'), key('知识/链接.png'), key('知识/外面.png')]);
    const validator = createKnowledgeFileValidator(
      { directory: () => directory, indexed: () => indexed },
      deps({
        outside: new Set([key('知识/外面.png')]),
        links: new Set([key('知识/链接.png')]),
      }),
    );
    await expect(validator('相对/红.png')).rejects.toThrow('绝对路径');
    await expect(validator(key('知识/别的.png'))).rejects.toThrow('不在知识索引里');
    await expect(validator(key('知识/链接.png'))).rejects.toThrow('符号链接');
    await expect(validator(key('知识/外面.png'))).rejects.toThrow('不在资料文件夹里');
    await expect(validator(key('知识/红.png'))).resolves.toBe(key('知识/红.png'));
  });

  it('统一索引搜出的仓库文档目录也放行，范围外的路径照旧拒', async () => {
    const indexed = new Set([
      key('知识/找原文.md'),
      key('文档/机制/机制手册.md'),
      key('别处/越界.md'),
    ]);
    const validator = createKnowledgeFileValidator(
      {
        directory: () => directory,
        indexed: () => indexed,
        documentDirectories: () => [key('文档/代码结构'), key('文档/机制'), key('文档/测试状态')],
      },
      deps({ outside: new Set([key('别处/越界.md')]) }),
    );
    await expect(validator(key('知识/找原文.md'))).resolves.toBe(key('知识/找原文.md'));
    await expect(validator(key('文档/机制/机制手册.md'))).resolves.toBe(
      key('文档/机制/机制手册.md'),
    );
    await expect(validator(key('别处/越界.md'))).rejects.toThrow('不允许操作');
  });

  it('文档目录读不了时照旧放行资料文件夹里的文件', async () => {
    const validator = createKnowledgeFileValidator(
      {
        directory: () => directory,
        indexed: () => new Set([key('知识/红.png')]),
        documentDirectories: () => [key('文档/不存在')],
      },
      {
        ...deps(),
        realpath: (path: string) =>
          path === key('文档/不存在') ? Promise.reject(new Error('没了')) : Promise.resolve(path),
      },
    );
    await expect(validator(key('知识/红.png'))).resolves.toBe(key('知识/红.png'));
  });

  it('没搜索过先拒绝；文件消失时说明原因', async () => {
    const unset = createKnowledgeFileValidator(
      { directory: () => '', indexed: () => new Set([key('知识/红.png')]) },
      deps(),
    );
    await expect(unset(key('知识/红.png'))).rejects.toThrow('还没搜过');
    const gone = createKnowledgeFileValidator(
      { directory: () => directory, indexed: () => new Set([key('知识/没了.png')]) },
      deps({ missing: new Set([key('知识/没了.png')]) }),
    );
    await expect(gone(key('知识/没了.png'))).rejects.toThrow('已不存在');
  });

  it('lstat 报错视为文件不存在', async () => {
    const validator = createKnowledgeFileValidator(
      { directory: () => directory, indexed: () => new Set([key('知识/红.png')]) },
      {
        ...deps(),
        lstat: () => Promise.reject(new Error('读不了')),
      },
    );
    await expect(validator(key('知识/红.png'))).rejects.toThrow('已不存在');
  });

  it('资料文件夹的 realpath 读不了时说明原因', async () => {
    const validator = createKnowledgeFileValidator(
      { directory: () => directory, indexed: () => new Set([key('知识/红.png')]) },
      {
        realpath: (path: string) =>
          path === directory ? Promise.reject(new Error('读不了')) : Promise.resolve(path),
        lstat: () => Promise.resolve({ isSymbolicLink: () => false }),
      },
    );
    await expect(validator(key('知识/红.png'))).rejects.toThrow('资料文件夹读不了');
  });

  it('符号链接指向目录内部也不放行', async () => {
    const validator = createKnowledgeFileValidator(
      { directory: () => directory, indexed: () => new Set([key('知识/内链.png')]) },
      deps({ links: new Set([key('知识/内链.png')]) }),
    );
    await expect(validator(key('知识/内链.png'))).rejects.toThrow('符号链接');
  });
});
