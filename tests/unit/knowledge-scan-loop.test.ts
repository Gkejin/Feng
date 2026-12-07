import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  rmdir,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

interface KnowledgeDirent {
  name: string;
  isDirectory: () => boolean;
  isFile: () => boolean;
  isSymbolicLink: () => boolean;
}

interface ScanDependencies {
  readdir: (directory: string) => Promise<KnowledgeDirent[]>;
  readFile: (path: string) => Promise<Uint8Array>;
  realpath: (path: string) => Promise<string>;
  stat: (path: string) => Promise<{ size: number; mtimeMs: number }>;
}

const searchUrl = new URL('../../plugins/knowledge/server/knowledge-search.mjs', import.meta.url)
  .href;
const { scanKnowledgeGraph } = (await import(searchUrl)) as unknown as {
  scanKnowledgeGraph: (
    directory: string,
    dependencies?: ScanDependencies,
  ) => Promise<{ nodes: { id: string; path: string }[] }>;
};

const LINK_TYPE = process.platform === 'win32' ? 'junction' : 'dir';
const MAX_READDIR_CALLS = 200;
let root = '';
const links: string[] = [];

/**
 * 照 plugins/knowledge/server/index.mjs 的 adaptFs：Windows junction 的 size 会抛错，
 * 于是被当成普通目录跟进去，isSymbolicLink 始终是 false。真实 fs 的 Dirent 会把 junction
 * 标成链接，直接用它就复现不出问题，所以这里只替换目录类型判断。
 */
function realDependencies(): ScanDependencies {
  let readdirCalls = 0;
  return {
    async readdir(directory) {
      readdirCalls += 1;
      if (readdirCalls > MAX_READDIR_CALLS) {
        // 没有修复时扫描会一直围着链接转；到上限就抛错，让用例尽快变红而不是把测试跑死。
        return [
          {
            name: '__扫描循环保护__',
            isSymbolicLink: () => false,
            isDirectory: () => {
              throw new Error('目录链接循环：扫描没有在限时内结束');
            },
            isFile: () => false,
          },
        ];
      }
      const entries = await readdir(directory, { withFileTypes: true });
      const result: KnowledgeDirent[] = [];
      for (const entry of entries) {
        const full = join(directory, entry.name);
        let isDirectory = entry.isDirectory();
        if (entry.isSymbolicLink()) {
          try {
            isDirectory = (await stat(full)).isDirectory();
          } catch {
            isDirectory = false;
          }
        }
        result.push({
          name: entry.name,
          isDirectory: () => isDirectory,
          isFile: () => !isDirectory,
          isSymbolicLink: () => false,
        });
      }
      return result;
    },
    readFile: (path) => readFile(path),
    realpath: (path) => realpath(path),
    async stat(path) {
      const info = await stat(path);
      return { size: info.size, mtimeMs: info.mtimeMs };
    },
  };
}

async function makeTempRoot(): Promise<string> {
  root = await mkdtemp(join(tmpdir(), 'feng-knowledge-scan-loop-'));
  return root;
}

async function removeLink(link: string): Promise<void> {
  try {
    // Windows 上 rmdir 只拆 junction 本身，不会删到它指向的目录。
    await rmdir(link);
  } catch {
    await rm(link, { force: true });
  }
}

afterEach(async () => {
  for (const link of links.splice(0)) await removeLink(link).catch(() => undefined);
  if (root !== '') await rm(root, { recursive: true, force: true }).catch(() => undefined);
  root = '';
});

describe('scanKnowledgeGraph 目录链接', () => {
  it('目录链接指回上级时在 2 秒内返回，节点数等于真实 Markdown 数', async () => {
    const base = await makeTempRoot();
    const sub = join(base, '资料');
    await mkdir(sub);
    await writeFile(join(base, '根.md'), '# 根\n', 'utf8');
    await writeFile(join(sub, '子.md'), '# 子\n', 'utf8');
    const back = join(sub, '回到上级');
    await symlink(sub, back, LINK_TYPE);
    links.push(back);

    const started = Date.now();
    const graph = await scanKnowledgeGraph(base, realDependencies());

    expect(Date.now() - started).toBeLessThan(2000);
    expect(graph.nodes).toHaveLength(2);
    expect(graph.nodes.map((node) => node.id).sort()).toEqual(['根.md', '资料/子.md'].sort());
  }, 2000);

  it('同一个真实目录经多个目录链接进来只扫一遍', async () => {
    const base = await makeTempRoot();
    const real = join(base, '真实');
    await mkdir(real);
    await writeFile(join(real, '同一份.md'), '# 同一份\n', 'utf8');
    for (const name of ['别名一', '别名二']) {
      const alias = join(base, name);
      await symlink(real, alias, LINK_TYPE);
      links.push(alias);
    }

    const graph = await scanKnowledgeGraph(base, realDependencies());

    expect(graph.nodes).toHaveLength(1);
    expect(graph.nodes[0]?.id).toBe('真实/同一份.md');
    expect(graph.nodes[0]?.path).toBe(join(await realpath(real), '同一份.md'));
  });
});
