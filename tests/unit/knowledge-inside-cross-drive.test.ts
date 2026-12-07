import { Buffer } from 'node:buffer';
import { basename, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

interface DirentLike {
  name: string;
  isDirectory(): boolean;
  isFile(): boolean;
  isSymbolicLink(): boolean;
}

const searchUrl = new URL('../../plugins/knowledge/server/knowledge-search.mjs', import.meta.url)
  .href;
const { createKnowledgeFileValidator, scanKnowledgeGraph } = (await import(
  searchUrl
)) as unknown as {
  createKnowledgeFileValidator: (
    source: Record<string, unknown>,
    dependencies: Record<string, unknown>,
  ) => (id: string) => Promise<string>;
  scanKnowledgeGraph: (
    directory: string,
    dependencies: Record<string, unknown>,
  ) => Promise<{ nodes: { id: string; path: string }[]; links: unknown[] }>;
};

const file = (name: string): DirentLike => ({
  name,
  isDirectory: () => false,
  isFile: () => true,
  isSymbolicLink: () => false,
});
const folder = (name: string): DirentLike => ({
  name,
  isDirectory: () => true,
  isFile: () => false,
  isSymbolicLink: () => false,
});

describe.runIf(process.platform === 'win32')('知识库范围判断：跨盘越界', () => {
  const root = resolve('C:/vault');
  const sub = resolve('C:/vault/sub');
  const ok = resolve('C:/vault/ok.md');
  const insideFile = resolve('C:/vault/sub/inside.md');
  const linked = resolve('C:/vault/linked.md');
  const crossDrive = resolve('D:/secret.md');

  it('validator 拒绝资料文件夹外的跨盘路径，同盘文件照常放行', async () => {
    const validator = createKnowledgeFileValidator(
      { directory: () => root, indexed: () => new Set([crossDrive, ok]) },
      {
        realpath: (path: string) => Promise.resolve(path),
        lstat: () => Promise.resolve({ isSymbolicLink: () => false }),
      },
    );
    await expect(validator(crossDrive)).rejects.toThrow('文件不在知识库配置的范围里，不允许操作');
    await expect(validator(ok)).resolves.toBe(ok);
  });

  it('扫描图不收跨盘 realpath 节点，同盘子目录照常收录', async () => {
    const entries = new Map<string, DirentLike[]>([
      [root, [file('linked.md'), file('ok.md'), folder('sub')]],
      [sub, [file('inside.md')]],
    ]);
    const realpaths = new Map<string, string>([
      [root, root],
      [sub, sub],
      [ok, ok],
      [insideFile, insideFile],
      [linked, crossDrive],
    ]);
    const graph = await scanKnowledgeGraph(root, {
      readdir: (directory: string) =>
        entries.has(directory)
          ? Promise.resolve(entries.get(directory) ?? [])
          : Promise.reject(new Error('目录不存在')),
      readFile: (path: string) => Promise.resolve(Buffer.from(`# ${basename(path)}`)),
      realpath: (path: string) =>
        realpaths.has(path)
          ? Promise.resolve(realpaths.get(path) ?? path)
          : Promise.reject(new Error('路径不存在')),
      stat: () => Promise.resolve({ size: 10, mtimeMs: 1000 }),
    });
    expect(graph.nodes.map((node) => node.path)).toEqual([ok, insideFile]);
    expect(graph.nodes.map((node) => node.id)).toEqual(['ok.md', 'sub/inside.md']);
    expect(graph.nodes.some((node) => node.path === crossDrive)).toBe(false);
  });
});
