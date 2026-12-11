import { lstat as fsLstat, realpath as fsRealpath } from 'node:fs/promises';
import { isAbsolute, relative, sep } from 'node:path';

function inside(root: string, candidate: string): boolean {
  const path = relative(root, candidate);
  return path !== '' && path !== '..' && !path.startsWith(`..${sep}`);
}

export interface KnowledgeFileCheckDependencies {
  realpath?: (path: string) => Promise<string>;
  lstat?: (path: string) => Promise<{ isSymbolicLink(): boolean }>;
}

export interface KnowledgeFileSource {
  /** 当前知识目录（设置的绝对路径）；空串表示还没搜索过。 */
  directory: () => string;
  /** 图片索引里登记过的绝对路径。 */
  indexed: () => ReadonlySet<string>;
  /** 统一索引里的仓库文档目录（代码结构、机制、测试状态）；没配就空。 */
  documentDirectories?: () => Iterable<string>;
}

/**
 * 「知识库」来源的受控文件校验：只放行搜索登记过、确实在资料文件夹或统一索引文档目录里、
 * 且不是符号链接的文件；其余一律拒绝并说明原因。
 */
export function createKnowledgeFileValidator(
  source: KnowledgeFileSource,
  dependencies: KnowledgeFileCheckDependencies = {},
): (id: string) => Promise<string> {
  const realpath = dependencies.realpath ?? fsRealpath;
  const lstat = dependencies.lstat ?? fsLstat;
  return async (id: string): Promise<string> => {
    const directory = source.directory().trim();
    if (directory === '') throw new Error('还没搜过资料文件夹，请先在资料库搜索一次');
    if (!isAbsolute(id)) throw new Error('文件标识不是本机绝对路径');
    if (!source.indexed().has(id)) throw new Error('文件不在知识索引里，请重新搜索后再操作');
    let link: { isSymbolicLink(): boolean };
    try {
      link = await lstat(id);
    } catch {
      throw new Error('文件已不存在或读不了');
    }
    if (link.isSymbolicLink()) throw new Error('文件是符号链接，不允许操作');
    let roots: string[];
    try {
      roots = [await realpath(directory)];
    } catch {
      throw new Error('资料文件夹读不了，先确认设置里的目录还在');
    }
    for (const extra of source.documentDirectories?.() ?? []) {
      try {
        roots.push(await realpath(extra));
      } catch {
        // 打包后文档目录不在，跳过；资料文件夹里的文件照旧可打开。
      }
    }
    let actual: string;
    try {
      actual = await realpath(id);
    } catch {
      throw new Error('文件已不存在或读不了');
    }
    if (!roots.some((root) => inside(root, actual))) {
      throw new Error('文件不在资料文件夹里，也不在知识文档目录里，不允许操作');
    }
    return actual;
  };
}
