import { Buffer } from 'node:buffer';
import { basename, dirname, join, resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
interface ImageAnalysis {
  color: string;
  width: number;
  height: number;
  thumbnail: string;
  style: string;
}
type ImageIndexEntry = Record<string, unknown>;
interface ImageIndexStore {
  load: () => Promise<{ version: number; entries: Record<string, ImageIndexEntry> }>;
  save: (index: { version: number; entries: Record<string, ImageIndexEntry> }) => Promise<void>;
}
interface KnowledgeDirent {
  name: string;
  isDirectory: () => boolean;
  isFile: () => boolean;
  isSymbolicLink: () => boolean;
}
interface KnowledgeGraph {
  nodes: {
    id: string;
    title: string;
    path: string;
    text: string;
    links: string[];
    dir?: string;
    tags?: string[];
  }[];
  links: unknown[];
  skipped?: { count: number; reasons: string[] };
}
interface Passage {
  heading: string;
  startLine: number;
  endLine: number;
  text: string;
  path: string;
  title: string;
  dir?: string;
  titlePath?: string[];
  tags?: string[];
  deprecated?: boolean;
  matched: string[];
  score: number;
}
interface ImageResult {
  name: string;
  path: string;
  thumbnail: string;
  mtimeMs: number;
  width: number;
  height: number;
  color?: string;
  style?: string;
  [key: string]: unknown;
}
interface KnowledgeSearchDependencies {
  readdir?: ((directory: string) => Promise<KnowledgeDirent[]>) | undefined;
  readFile?: ((path: string) => Promise<Uint8Array>) | undefined;
  realpath?: ((path: string) => Promise<string>) | undefined;
  stat?: ((path: string) => Promise<{ size: number; mtimeMs: number }>) | undefined;
  lstat?: ((path: string) => Promise<{ isSymbolicLink: () => boolean }>) | undefined;
  writeFile?: ((path: string, data: Uint8Array) => Promise<void>) | undefined;
  mkdir?: ((path: string) => Promise<void>) | undefined;
  analyze?: ((buffer: Uint8Array) => ImageAnalysis) | undefined;
  index?: ImageIndexStore | undefined;
  [key: string]: unknown;
}
const searchUrl = new URL('../../plugins/knowledge/server/knowledge-search.mjs', import.meta.url)
  .href;
const {
  analyzeImage,
  createFileImageIndexStore,
  createKnowledgeFileValidator,
  IMAGE_INDEX_FILE_NAME,
  noteTags,
  noteTitle,
  recommendRelatedNotes,
  refreshKnowledgeGraph,
  scanKnowledgeGraph,
  searchPassages,
  searchImages,
} = (await import(searchUrl)) as unknown as {
  IMAGE_INDEX_FILE_NAME: string;
  noteTags: (text: string) => string[];
  noteTitle: (text: string, fallback: string) => string;
  refreshKnowledgeGraph: (
    directory: string,
    previous: KnowledgeGraph | null,
    dependencies?: KnowledgeSearchDependencies,
  ) => Promise<KnowledgeGraph>;
  scanKnowledgeGraph: (
    directory: string,
    dependencies?: KnowledgeSearchDependencies,
  ) => Promise<KnowledgeGraph>;
  recommendRelatedNotes: (
    path: string,
    options: Record<string, unknown>,
  ) => Promise<{ path: string; score: number; reasons: string[] }[]>;
  searchPassages: (
    question: string,
    options: {
      graph: KnowledgeGraph;
      limit?: number;
      dir?: string;
      heading?: string;
      tags?: string[];
    },
  ) => Passage[];
  searchImages: (
    directory: string,
    query: string,
    color: string,
    style: string,
    dependencies?: KnowledgeSearchDependencies,
  ) => Promise<ImageResult[]>;
  createFileImageIndexStore: (
    filePath: string,
    dependencies?: KnowledgeSearchDependencies,
  ) => ImageIndexStore;
  createKnowledgeFileValidator: (
    source: Record<string, unknown>,
    dependencies?: KnowledgeSearchDependencies,
  ) => (path: string) => Promise<string>;
  analyzeImage: (buffer: Uint8Array, nativeImage: unknown) => ImageAnalysis;
};

const ROOT = resolve('/vault');
type FakeNode = string | Uint8Array | { symlink: string };

function key(path: string): string {
  return resolve(ROOT, path);
}

function fakeTree(files: Record<string, FakeNode>, realpaths: Record<string, string> = {}) {
  const nodes = new Map(Object.entries(files).map(([path, value]) => [key(path), value]));
  const directories = new Set<string>([ROOT]);
  for (const path of nodes.keys()) {
    let parent = dirname(path);
    while (parent.startsWith(ROOT)) {
      directories.add(parent);
      if (parent === ROOT) break;
      parent = dirname(parent);
    }
  }
  const actualPaths = new Map(
    Object.entries(realpaths).map(([path, value]) => [key(path), key(value)]),
  );
  const dependencies: KnowledgeSearchDependencies = {
    readdir(directory) {
      if (!directories.has(directory)) return Promise.reject(new Error('目录不存在'));
      const names = new Set<string>();
      for (const path of [...directories, ...nodes.keys()]) {
        if (dirname(path) === directory) names.add(basename(path));
      }
      const entries = [...names].sort().map((name): KnowledgeDirent => {
        const path = join(directory, name);
        const node = nodes.get(path);
        return {
          name,
          isDirectory: () => !node && directories.has(path),
          isFile: () => typeof node === 'string' || node instanceof Uint8Array,
          isSymbolicLink: () => !!node && typeof node === 'object' && 'symlink' in node,
        };
      });
      return Promise.resolve(entries);
    },
    readFile(path) {
      const node = nodes.get(path);
      if (typeof node === 'string') return Promise.resolve(Buffer.from(node));
      if (node instanceof Uint8Array) return Promise.resolve(node);
      return Promise.reject(new Error('文件不存在'));
    },
    realpath(path) {
      const actual = actualPaths.get(path);
      if (actual) return Promise.resolve(actual);
      if (nodes.has(path) || directories.has(path)) return Promise.resolve(path);
      return Promise.reject(new Error('路径不存在'));
    },
    stat(path) {
      const actual = actualPaths.get(path) ?? path;
      const node = nodes.get(actual);
      if (typeof node === 'string')
        return Promise.resolve({ size: Buffer.byteLength(node), mtimeMs: 1000 });
      if (node instanceof Uint8Array)
        return Promise.resolve({ size: node.byteLength, mtimeMs: 1000 });
      if (directories.has(actual)) return Promise.resolve({ size: 0, mtimeMs: 1000 });
      return Promise.reject(new Error('路径不存在'));
    },
  };
  return { dependencies, nodes, actualPaths };
}

function image(name: string): ImageAnalysis {
  if (name.startsWith('red'))
    return { width: 640, height: 480, color: 'red', style: '鲜艳', thumbnail: '' };
  if (name.startsWith('blue'))
    return { width: 800, height: 600, color: 'blue', style: '柔和', thumbnail: '' };
  return { width: 100, height: 100, color: 'gray', style: '黑白', thumbnail: '' };
}

function solidNative(red: number, green: number, blue: number, alpha = 255) {
  const data = Buffer.alloc(24 * 24 * 4);
  for (let index = 0; index < 24 * 24; index += 1) {
    data.set([red, green, blue, alpha], index * 4);
  }
  const resize = vi.fn(() => ({
    toBitmap: () => ({ width: 24, height: 24, data }),
    toPNG: () => Buffer.from('thumbnail-png'),
  }));
  return {
    nativeImage: {
      createFromBuffer: vi.fn(() => ({
        getSize: () => ({ width: 640, height: 480 }),
        resize,
      })),
    },
    resize,
  };
}

describe('scanKnowledgeGraph', () => {
  it('解析 wiki、别名、相对与 basename 链接，并忽略外链和非 Markdown 链接', async () => {
    const { dependencies } = fakeTree({
      'a.md': '# 标题\n[[b|Bee]] [B](b.md) [远](https://example.com/c.md) ![图](x.png)',
      'sub/b.md': '[[a]] [[a.md#章节]] [回](../a.md)',
      'sub/c.md': '[[b]]',
    });
    const graph = await scanKnowledgeGraph(ROOT, dependencies);
    expect(graph.nodes.map((node) => node.id)).toEqual(['a.md', 'sub/b.md', 'sub/c.md']);
    expect(graph.nodes[0]).toMatchObject({ title: '标题', path: key('a.md') });
    // 没有一级标题的用文件名。
    expect(graph.nodes[1]).toMatchObject({ title: 'b' });
    expect(graph.nodes[0]!.links).toEqual(['sub/b.md']);
    expect(graph.nodes[1]!.links).toEqual(['a.md']);
    expect(graph.nodes[2]!.links).toEqual(['sub/b.md']);
    expect(graph.links).toHaveLength(3);
  });

  it('跳过符号链接、越界、超限与坏文件，保留 1 MB 边界文件', async () => {
    const { dependencies } = fakeTree(
      {
        'ok.md': 'x'.repeat(1024 * 1024),
        'large.md': 'x'.repeat(1024 * 1024 + 1),
        'bad.md': '读不了',
        'linked.md': { symlink: 'ok.md' },
        'linked-dir': { symlink: 'sub' },
        'sub/inside.md': '内部',
        'outside.md': '外部',
      },
      { 'outside.md': '../secret.md' },
    );
    const graph = await scanKnowledgeGraph(ROOT, {
      ...dependencies,
      readFile: (path) =>
        path.endsWith('bad.md')
          ? Promise.reject(new Error('读取失败'))
          : dependencies.readFile!(path),
    });
    expect(graph.nodes.map((node) => node.id)).toEqual(['ok.md', 'sub/inside.md']);
    // 超过 1 MB 的 large.md 没进搜索，按「过大」计入跳过；符号链接、越界、坏文件不算跳过。
    expect(graph.skipped).toEqual({ count: 1, reasons: ['过大'] });
  });

  it('最多扫描 1000 份 Markdown', async () => {
    const files: Record<string, FakeNode> = {};
    for (let index = 0; index < 1001; index += 1) files[`${index}.md`] = '笔记';
    const graph = await scanKnowledgeGraph(ROOT, fakeTree(files).dependencies);
    expect(graph.nodes).toHaveLength(1000);
    expect(graph.skipped).toEqual({ count: 1, reasons: ['超过上限'] });
  });

  it('目录无效时返回空图', async () => {
    await expect(
      scanKnowledgeGraph(ROOT, {
        realpath: () => Promise.reject(new Error('no')),
      }),
    ).resolves.toEqual({ nodes: [], links: [], skipped: { count: 0, reasons: [] } });
  });
});

describe('refreshKnowledgeGraph', () => {
  it('文件没变时不重读，变了或新增的才重读，删掉的去掉', async () => {
    const root = resolve('/vault');
    const files = new Map<string, { text: string; mtimeMs: number; size: number }>([
      [join(root, 'a.md'), { text: '# A\n\n内容甲', mtimeMs: 1000, size: 12 }],
      [join(root, 'b.md'), { text: '# B\n\n内容乙', mtimeMs: 2000, size: 12 }],
    ]);
    const directories = new Set<string>([root]);
    for (const path of files.keys()) {
      let parent = dirname(path);
      while (parent.startsWith(root)) {
        directories.add(parent);
        if (parent === root) break;
        parent = dirname(parent);
      }
    }
    let readCalls = 0;
    const dependencies: KnowledgeSearchDependencies = {
      readdir(directory) {
        if (!directories.has(directory)) return Promise.reject(new Error('目录不存在'));
        const names = new Set<string>();
        for (const path of files.keys()) {
          if (dirname(path) === directory) names.add(basename(path));
        }
        return Promise.resolve(
          [...names].sort().map((name): KnowledgeDirent => ({
            name,
            isDirectory: () => false,
            isFile: () => true,
            isSymbolicLink: () => false,
          })),
        );
      },
      readFile(path) {
        readCalls += 1;
        const node = files.get(path);
        if (node !== undefined) return Promise.resolve(Buffer.from(node.text));
        return Promise.reject(new Error('文件不存在'));
      },
      realpath(path) {
        if (files.has(path) || directories.has(path)) return Promise.resolve(path);
        return Promise.reject(new Error('路径不存在'));
      },
      stat(path) {
        const node = files.get(path);
        if (node !== undefined) return Promise.resolve({ size: node.size, mtimeMs: node.mtimeMs });
        return Promise.reject(new Error('路径不存在'));
      },
    };

    // 首次全量扫描：两篇都读。
    const first = await refreshKnowledgeGraph(root, null, dependencies);
    expect(first.nodes).toHaveLength(2);
    expect(readCalls).toBe(2);

    // 文件都没变：增量刷新不重读任何文件，节点照旧。
    readCalls = 0;
    const second = await refreshKnowledgeGraph(root, first, dependencies);
    expect(readCalls).toBe(0);
    expect(second.nodes.map((node) => node.id).sort()).toEqual(['a.md', 'b.md']);

    // 改一篇的修改时间：只重读这一篇。
    files.get(join(root, 'a.md'))!.mtimeMs = 3000;
    readCalls = 0;
    const third = await refreshKnowledgeGraph(root, second, dependencies);
    expect(readCalls).toBe(1);
    expect(third.nodes).toHaveLength(2);

    // 删掉一篇：节点里去掉，剩下的没变不重读。
    files.delete(join(root, 'b.md'));
    readCalls = 0;
    const fourth = await refreshKnowledgeGraph(root, third, dependencies);
    expect(readCalls).toBe(0);
    expect(fourth.nodes.map((node) => node.id)).toEqual(['a.md']);
  });
});

describe('recommendRelatedNotes', () => {
  it('互相链接的当前笔记和交接文档互相推荐', async () => {
    const { dependencies } = fakeTree({
      '当前.md': '[[sub/交接]]',
      'sub/交接.md': '[回](../当前.md)',
      'other/无关.md': '饮食旅游',
    });
    const graph = await scanKnowledgeGraph(ROOT, dependencies);
    const forward = await recommendRelatedNotes(key('当前.md'), {
      directory: ROOT,
      graph,
      realpath: dependencies.realpath,
    });
    const backward = await recommendRelatedNotes(key('sub/交接.md'), {
      directory: ROOT,
      graph,
      realpath: dependencies.realpath,
    });
    expect(forward).toEqual([
      {
        path: key('sub/交接.md'),
        title: '交接',
        score: 200,
        reasons: ['互相链接'],
      },
    ]);
    expect(backward).toEqual([
      {
        path: key('当前.md'),
        title: '当前',
        score: 200,
        reasons: ['互相链接'],
      },
    ]);
  });

  it('没有链接时按词项相似度排序，少见的词排在理由前面', async () => {
    const { dependencies } = fakeTree({
      '当前.md': '接口 设计 发布 发布',
      '重叠多.md': '接口 设计 发布',
      '重叠少.md': '接口 设计',
      'sub/无关.md': '饮食旅游',
    });
    const graph = await scanKnowledgeGraph(ROOT, dependencies);
    const results = await recommendRelatedNotes(key('当前.md'), {
      directory: ROOT,
      graph,
      realpath: dependencies.realpath,
    });
    expect(results.map((item) => item.path)).toEqual([key('重叠多.md'), key('重叠少.md')]);
    expect(results.map((item) => item.score)).toEqual([51, 38]);
    expect(results[0]!.reasons).toEqual(['共同的关键词：发布、接口、设计', '都在资料文件夹最外层']);
  });

  it('中英文常用虚词不参与词项重叠', async () => {
    const { dependencies } = fakeTree({
      '当前.md': 'the and 这个 然后 我们',
      'sub/虚词.md': 'and the 我们 然后 这个',
    });
    const graph = await scanKnowledgeGraph(ROOT, dependencies);
    await expect(
      recommendRelatedNotes(key('当前.md'), {
        directory: ROOT,
        graph,
        realpath: dependencies.realpath,
      }),
    ).resolves.toEqual([]);
  });

  it('理由区分谁链接谁，并列出共同词和同目录', async () => {
    const { dependencies } = fakeTree({
      'sub/当前.md': '[[旧笔记]] 接口 设计',
      'sub/旧笔记.md': '接口 设计',
    });
    const graph = await scanKnowledgeGraph(ROOT, dependencies);
    const results = await recommendRelatedNotes(key('sub/当前.md'), {
      directory: ROOT,
      graph,
      realpath: dependencies.realpath,
    });
    expect(results).toEqual([
      {
        path: key('sub/旧笔记.md'),
        title: '旧笔记',
        score: 128,
        reasons: ['当前笔记链接了它', '共同的关键词：接口、设计', '在同一个文件夹：sub'],
      },
    ]);
    const reverse = await recommendRelatedNotes(key('sub/旧笔记.md'), {
      directory: ROOT,
      graph,
      realpath: dependencies.realpath,
    });
    expect(reverse[0]!.reasons).toEqual([
      '它链接了当前笔记',
      '共同的关键词：接口、设计',
      '在同一个文件夹：sub',
    ]);
  });

  it('拒绝目录外、不存在和未进入扫描图的路径', async () => {
    const { dependencies } = fakeTree({
      '当前.md': '笔记',
      'sub/旧笔记.md': '笔记',
      '太大.md': 'x'.repeat(1024 * 1024 + 1),
      '../外面.md': '外部',
    });
    const graph = await scanKnowledgeGraph(ROOT, dependencies);
    await expect(
      recommendRelatedNotes(resolve(ROOT, '../外面.md'), {
        directory: ROOT,
        graph,
        realpath: dependencies.realpath,
      }),
    ).rejects.toThrow('不在资料文件夹里');
    await expect(
      recommendRelatedNotes(key('不存在.md'), {
        directory: ROOT,
        graph,
        realpath: dependencies.realpath,
      }),
    ).rejects.toThrow('笔记路径不存在');
    await expect(
      recommendRelatedNotes(key('太大.md'), {
        directory: ROOT,
        graph,
        realpath: dependencies.realpath,
      }),
    ).rejects.toThrow('不在知识扫描结果里');
  });

  it('只校验路径并复用传入的扫描结果，不再次读目录或正文', async () => {
    const base = fakeTree({ '当前.md': '[[旧笔记]]', '旧笔记.md': '笔记' }).dependencies;
    const dependencies = {
      ...base,
      readdir: vi.fn(base.readdir),
      readFile: vi.fn(base.readFile),
      realpath: vi.fn(base.realpath),
    };
    const graph = await scanKnowledgeGraph(ROOT, dependencies);
    vi.clearAllMocks();
    const results = await recommendRelatedNotes(key('当前.md'), {
      directory: ROOT,
      graph,
      realpath: dependencies.realpath,
    });
    expect(results[0]!.path).toBe(key('旧笔记.md'));
    expect(dependencies.readdir).not.toHaveBeenCalled();
    expect(dependencies.readFile).not.toHaveBeenCalled();
    expect(dependencies.realpath).toHaveBeenCalledTimes(2);
  });

  it('只共用到处都有的词不算相关，理由最多列五个词', async () => {
    const { dependencies } = fakeTree({
      '当前.md': '笔记 甲乙丙丁戊己庚辛',
      '子.md': '笔记 子丑寅卯辰巳午未',
      '天.md': '笔记 天地玄黄宇宙洪荒',
      '日.md': '笔记 日月盈昃辰宿列张',
      '同.md': '甲乙丙丁戊己庚辛',
    });
    const graph = await scanKnowledgeGraph(ROOT, dependencies);
    const results = await recommendRelatedNotes(key('当前.md'), {
      directory: ROOT,
      graph,
      realpath: dependencies.realpath,
    });
    expect(results.map((item) => item.path)).toEqual([key('同.md')]);
    const words = results[0]!.reasons[0]!.replace('共同的关键词：', '').split('、');
    expect(words).toHaveLength(5);
    expect(words).not.toContain('笔记');
  });

  it('限制返回数量，0 篇返回空结果', async () => {
    const { dependencies } = fakeTree({
      '当前.md': '笔记',
      '甲.md': '笔记',
      '乙.md': '笔记',
    });
    const graph = await scanKnowledgeGraph(ROOT, dependencies);
    await expect(
      recommendRelatedNotes(key('当前.md'), {
        directory: ROOT,
        graph,
        realpath: dependencies.realpath,
        limit: 1,
      }),
    ).resolves.toHaveLength(1);
    await expect(
      recommendRelatedNotes(key('当前.md'), {
        directory: ROOT,
        graph,
        realpath: dependencies.realpath,
        limit: 0,
      }),
    ).resolves.toEqual([]);
    await expect(
      recommendRelatedNotes(key('当前.md'), {
        directory: ROOT,
        graph,
        realpath: dependencies.realpath,
        limit: 21,
      }),
    ).rejects.toThrow('0 到 20');
  });
});

describe('noteTitle', () => {
  it('取第一个一级标题，去掉收尾的井号；二级标题和代码块里的不算；没有就用文件名', () => {
    expect(noteTitle('前言\n## 二级\n# 真标题 #\n# 第二个', 'README')).toBe('真标题');
    expect(noteTitle('```bash\n# 注释\n```\n正文', 'README')).toBe('README');
    expect(noteTitle('# C# 入门', 'x')).toBe('C# 入门');
    expect(noteTitle('#没有空格不算', '文件名')).toBe('文件名');
  });
});

describe('searchPassages', () => {
  it('按标题和空行切段，并记录从 1 开始的行号和所在标题', async () => {
    const { dependencies } = fakeTree({
      '笔记.md': '# 总览\n\n正文甲\n\n## 接口\n接口说明\n补充\n\n### 结尾\n结尾内容',
    });
    const graph = await scanKnowledgeGraph(ROOT, dependencies);
    const results = searchPassages('正文甲 接口说明 补充 结尾内容', { graph });
    expect(results).toHaveLength(3);
    expect(
      results
        .map(({ heading, startLine, endLine, text }) => ({ heading, startLine, endLine, text }))
        .sort((left, right) => left.startLine - right.startLine),
    ).toEqual([
      { heading: '总览', startLine: 3, endLine: 3, text: '正文甲' },
      { heading: '接口', startLine: 5, endLine: 7, text: '## 接口\n接口说明\n补充' },
      { heading: '结尾', startLine: 9, endLine: 10, text: '### 结尾\n结尾内容' },
    ]);
    expect(results.every((item) => item.path === key('笔记.md') && item.title === '总览')).toBe(
      true,
    );
  });

  it('命中词多的段排前面，相同命中数下少见词的段排前面', async () => {
    const { dependencies } = fakeTree({
      '多命中.md': '常见 罕见',
      '少见.md': '罕见',
      '常见一.md': '常见',
      '常见二.md': '常见',
      '常见三.md': '常见',
      '常见四.md': '常见',
      '无关.md': '饮食旅游',
    });
    const graph = await scanKnowledgeGraph(ROOT, dependencies);
    const results = searchPassages('常见 罕见', { graph });
    expect(results.slice(0, 2).map((item) => item.path)).toEqual([
      key('多命中.md'),
      key('少见.md'),
    ]);
    expect(results[0]!.matched).toEqual(['罕见', '常见']);
    expect(results[1]!.matched).toEqual(['罕见']);
    expect(results[0]!.score).toBeGreaterThan(results[1]!.score);
    expect(results[1]!.score).toBeGreaterThan(results[2]!.score);
  });

  it('问题里的常用虚词不算分', async () => {
    const { dependencies } = fakeTree({ '虚词.md': 'the and 这个 然后 我们' });
    const graph = await scanKnowledgeGraph(ROOT, dependencies);
    expect(searchPassages('the and 这个 然后 我们', { graph })).toEqual([]);
  });

  it('一个词都没命中的段不返回', async () => {
    const { dependencies } = fakeTree({ '无关.md': '饮食旅游' });
    const graph = await scanKnowledgeGraph(ROOT, dependencies);
    expect(searchPassages('接口 设计', { graph })).toEqual([]);
  });

  it('单字查询能命中含它的段落', async () => {
    const { dependencies } = fakeTree({
      '单字.md': '# 缘起\n\n风\n\n## 其他\n风险管理',
      '无关.md': '饮食旅游',
    });
    const graph = await scanKnowledgeGraph(ROOT, dependencies);
    const results = searchPassages('风', { graph });
    // 独立的「风」靠单字兜底命中，「风险管理」里的「风」靠子串匹配命中。
    expect(results.map((item) => item.text).sort()).toEqual(['## 其他\n风险管理', '风'].sort());
    expect(results.every((item) => item.path === key('单字.md'))).toBe(true);
  });

  it('默认返回五段，limit 只接受 1 到 20 的整数', async () => {
    const files: Record<string, FakeNode> = {};
    for (let index = 0; index < 6; index += 1) files[String(index) + '.md'] = '关键词';
    const graph = await scanKnowledgeGraph(ROOT, fakeTree(files).dependencies);
    expect(searchPassages('关键词', { graph })).toHaveLength(5);
    expect(searchPassages('关键词', { graph, limit: 2 })).toHaveLength(2);
    for (const limit of [0, 21, 1.5]) {
      expect(() => searchPassages('关键词', { graph, limit })).toThrow('1 到 20');
    }
  });

  it('超过六百字的段按行再切，并保留各段行号', async () => {
    const lines = Array.from({ length: 7 }, (_, index) => '关键词 ' + String(index).repeat(100));
    const { dependencies } = fakeTree({ '长段.md': lines.join('\n') });
    const graph = await scanKnowledgeGraph(ROOT, dependencies);
    const results = searchPassages('关键词', { graph, limit: 20 });
    expect(results.map(({ startLine, endLine }) => [startLine, endLine])).toEqual([
      [1, 5],
      [6, 7],
    ]);
    expect(results.every((item) => Array.from(item.text).length <= 600)).toBe(true);
  });
});

describe('按目录、标题路径、标签筛选', () => {
  it('frontmatter 标签、目录前缀、标题路径都能筛；作废归档排后，结果带新字段', async () => {
    const { dependencies } = fakeTree({
      '项目/额度.md':
        '---\ntags: [财务, 现行]\n---\n# 额度上限\n\n## 审批\n额度上限 今天 按新规矩来。\n',
      '项目/额度旧.md':
        '---\ntags:\n  - 财务\n  - 旧规\n---\n# 额度上限\n\n## 审批\n额度上限 旧版 先别用。\n',
      '归档/旧额度.md':
        '---\ntags: [财务]\n---\n# 额度上限（作废）\n\n## 审批\n额度上限 归档 留底。\n',
    });
    const graph = await scanKnowledgeGraph(ROOT, dependencies);
    expect(noteTags('---\ntags: [甲, 乙]\n---\n# 标题')).toEqual(['甲', '乙']);
    expect(noteTags('---\ntags:\n  - 甲\n  - 乙\n---\n# 标题')).toEqual(['甲', '乙']);
    expect(graph.nodes.map((node) => node.dir)).toEqual(['归档', '项目', '项目']);

    const all = searchPassages('额度上限', { graph, limit: 20 });
    const filesOf = (passages: Passage[]) => [...new Set(passages.map((passage) => passage.path))];
    expect(filesOf(all)).toEqual([
      key('项目/额度.md'),
      key('项目/额度旧.md'),
      key('归档/旧额度.md'),
    ]);
    expect(
      all.find((passage) => passage.path === key('项目/额度.md') && passage.heading === '审批'),
    ).toMatchObject({
      dir: '项目',
      titlePath: ['额度上限', '审批'],
      tags: ['财务', '现行'],
    });
    expect(all.find((passage) => passage.path === key('归档/旧额度.md'))?.deprecated).toBe(true);

    const byDir = searchPassages('额度上限', { graph, limit: 20, dir: '项目' });
    expect(filesOf(byDir)).toEqual([key('项目/额度.md'), key('项目/额度旧.md')]);
    const byHeading = searchPassages('额度上限', { graph, limit: 20, heading: '审批' });
    expect(byHeading).toHaveLength(3);
    const byTags = searchPassages('额度上限', {
      graph,
      limit: 20,
      dir: '项目',
      heading: '审批',
      tags: ['财务', '旧规'],
    });
    expect(filesOf(byTags)).toEqual([key('项目/额度旧.md')]);
    expect(() => searchPassages('额度上限', { graph, dir: '../越界' })).toThrow(/不许填/);
    expect(() => searchPassages('额度上限', { graph, tags: '财务' } as never)).toThrow(/一组文字/);
  });
});

describe('searchImages', () => {
  it('按文件名、色系和风格过滤，并保留分析结果', async () => {
    const analyze = vi.fn((bytes: Uint8Array) => image(Buffer.from(bytes).toString()));
    const { dependencies } = fakeTree({
      'red.png': 'red-one',
      'sub/blue.JPG': 'blue-two',
      'sub/gray.webp': 'gray-three',
      'note.txt': 'red-not-image',
    });
    expect(await searchImages(ROOT, 'BLUE', '蓝色', '', { ...dependencies, analyze })).toEqual([
      {
        path: key('sub/blue.JPG'),
        name: 'blue.JPG',
        kind: 'image',
        ...image('blue'),
        size: 8,
        mtimeMs: 1000,
      },
    ]);
    expect(await searchImages(ROOT, '', 'red', '鲜艳', { ...dependencies, analyze })).toHaveLength(
      1,
    );
    expect(analyze).toHaveBeenCalled();
  });

  it('svg 列进结果：宽高从根元素读，原文当预览，不走像素分析', async () => {
    const analyze = vi.fn(() => image('red'));
    const { dependencies } = fakeTree({
      'huge.svg': `<svg width="1" height="1"></svg>${'x'.repeat(1024 * 1024)}`,
      'logo.svg': '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="480"><rect/></svg>',
      'viewbox.svg': "<svg viewBox='0 0 800 600'></svg>",
    });
    const results = await searchImages(ROOT, '', '', '', { ...dependencies, analyze });
    expect(results).toHaveLength(3);
    expect(results[0]!).toMatchObject({
      name: 'huge.svg',
      kind: 'image',
      width: 0,
      height: 0,
      color: '',
      style: '',
      thumbnail: '',
    });
    expect(results[1]!.thumbnail.startsWith('data:image/svg+xml;base64,')).toBe(true);
    expect(results[1]!).toMatchObject({
      name: 'logo.svg',
      kind: 'image',
      width: 640,
      height: 480,
      color: '',
      style: '',
    });
    expect(results[2]!).toMatchObject({ name: 'viewbox.svg', width: 800, height: 600 });
    expect(analyze).not.toHaveBeenCalled();
  });

  it('pdf 和设计源文件列进结果，按文件名或所在文件夹搜，解不出预览就留图标', async () => {
    const analyze = vi.fn((bytes: Uint8Array) => {
      if (!Buffer.from(bytes).toString().startsWith('png:')) throw new Error('解不出预览');
      return image('red');
    });
    const { dependencies } = fakeTree({
      '设计稿/海报.pdf': '%PDF-1.4',
      '设计稿/图标.sketch': 'sketch-archive',
      '素材/字体.psd': 'psd-bytes',
    });
    const base = { ...dependencies, analyze };
    expect(await searchImages(ROOT, '', '', '', base)).toHaveLength(3);
    expect((await searchImages(ROOT, '素材', '', '', base)).map((row) => row.name)).toEqual([
      '字体.psd',
    ]);
    expect(await searchImages(ROOT, '海报', '', '', base)).toEqual([
      {
        path: key('设计稿/海报.pdf'),
        name: '海报.pdf',
        kind: 'design',
        width: 0,
        height: 0,
        color: '',
        style: '',
        thumbnail: '',
        size: 8,
        mtimeMs: 1000,
      },
    ]);
    // 设计稿解不出颜色就不参与颜色和风格过滤
    expect(await searchImages(ROOT, '', 'red', '', base)).toHaveLength(0);
    expect(await searchImages(ROOT, '', '', '鲜艳', base)).toHaveLength(0);
  });

  it('设计稿能解出内嵌预览时就取预览', async () => {
    const analyze = vi.fn(() => ({
      width: 800,
      height: 600,
      color: 'blue' as const,
      style: '柔和' as const,
      thumbnail: 'data:image/png;base64,preview',
    }));
    const { dependencies } = fakeTree({ '画板.fig': 'png:embedded-preview' });
    const results = await searchImages(ROOT, '', '', '', { ...dependencies, analyze });
    expect(results).toEqual([
      expect.objectContaining({
        path: key('画板.fig'),
        name: '画板.fig',
        kind: 'design',
        width: 800,
        height: 600,
        color: 'blue',
        style: '柔和',
        thumbnail: 'data:image/png;base64,preview',
      }),
    ]);
  });

  it('索引复用：文件没变不重算，大小或修改时间变了才重算', async () => {
    const analyze = vi.fn(() => image('red'));
    const { dependencies, nodes } = fakeTree({ 'red.png': 'red-one' });
    const entries = new Map<string, ImageIndexEntry>();
    let saves = 0;
    const store: ImageIndexStore = {
      load: () => Promise.resolve({ version: 1, entries: Object.fromEntries(entries) }),
      save: (index) => {
        saves += 1;
        for (const [path, entry] of Object.entries(index.entries)) entries.set(path, entry);
        return Promise.resolve();
      },
    };
    const base = { ...dependencies, analyze, index: store };
    const first = await searchImages(ROOT, '', '', '', base);
    expect(first).toHaveLength(1);
    expect(entries.size).toBe(1);
    expect(analyze).toHaveBeenCalledTimes(1);
    expect(saves).toBe(1);
    // 文件没变：第二次整个结果走索引，分析器一次都不跑
    expect(await searchImages(ROOT, '', '', '', base)).toEqual(first);
    expect(analyze).toHaveBeenCalledTimes(1);
    expect(saves).toBe(1);
    // 大小变了：重算并回写索引
    nodes.set(key('red.png'), 'red-one-longer');
    await searchImages(ROOT, '', '', '', base);
    expect(analyze).toHaveBeenCalledTimes(2);
    expect(saves).toBe(2);
    // 只有修改时间变了：也重算
    const bumped = {
      ...base,
      stat: async (path: string) => ({ ...(await dependencies.stat!(path)), mtimeMs: 2000 }),
    };
    const last = await searchImages(ROOT, '', '', '', bumped);
    expect(analyze).toHaveBeenCalledTimes(3);
    expect(entries.get(key('red.png'))?.['mtimeMs']).toBe(2000);
    expect(last[0]!).toMatchObject({ mtimeMs: 2000, width: 640 });
  });

  it('跳过符号链接、越界、超限和坏图片', async () => {
    const analyze = vi.fn(() => image('red'));
    const { dependencies } = fakeTree(
      {
        'ok.png': 'ok',
        'large.jpg': new Uint8Array(10 * 1024 * 1024 + 1),
        'link.png': { symlink: 'ok.png' },
        'link-dir': { symlink: 'sub' },
        'outside.webp': 'outside',
      },
      { 'outside.webp': '../secret.png' },
    );
    const readFile = vi.fn(dependencies.readFile);
    expect(
      await searchImages(ROOT, '', '', '', { ...dependencies, readFile, analyze }),
    ).toHaveLength(1);
    expect(analyze).toHaveBeenCalledTimes(1);
    expect(readFile).toHaveBeenCalledTimes(1);
  });

  it('最多返回 300 张图片', async () => {
    const files: Record<string, FakeNode> = {};
    for (let index = 0; index < 301; index += 1) files[`${index}.png`] = 'png';
    const analyze = vi.fn(() => image('red'));
    const result = await searchImages(ROOT, '', '', '', {
      ...fakeTree(files).dependencies,
      analyze,
    });
    expect(result).toHaveLength(300);
    expect(analyze).toHaveBeenCalledTimes(300);
  });

  it('没有注入分析器时明确报错', async () => {
    const { dependencies } = fakeTree({ 'a.png': 'png' });
    await expect(searchImages(ROOT, '', '', '', dependencies)).rejects.toThrow('analyze');
  });
});

describe('createFileImageIndexStore', () => {
  it('存成 JSON 能读回来；读坏了或还没有都当空索引，删了能重建', async () => {
    const written = new Map<string, Uint8Array>();
    const path = join('/cache', IMAGE_INDEX_FILE_NAME);
    const store = createFileImageIndexStore(path, {
      readFile: (file) => {
        const data = written.get(file);
        return data === undefined ? Promise.reject(new Error('还没有索引')) : Promise.resolve(data);
      },
      writeFile: (file, data) => {
        written.set(file, data);
        return Promise.resolve();
      },
      mkdir: () => Promise.resolve(undefined),
    });
    expect(await store.load()).toEqual({ version: 1, entries: {} });
    const entry: ImageIndexEntry = {
      path: key('a.png'),
      name: 'a.png',
      kind: 'image',
      width: 10,
      height: 20,
      color: 'red',
      style: '鲜艳',
      thumbnail: '',
      size: 3,
      mtimeMs: 1000,
    };
    await store.save({ version: 1, entries: { [key('a.png')]: entry } });
    expect(await store.load()).toEqual({ version: 1, entries: { [key('a.png')]: entry } });
    written.set(path, Buffer.from('不是 JSON'));
    expect(await store.load()).toEqual({ version: 1, entries: {} });
  });
});

describe('createKnowledgeFileValidator', () => {
  const directory = key('知识');

  it('只放行索引里、知识目录里、非符号链接的文件', async () => {
    const indexed = new Set([key('知识/红.png'), key('知识/链接.png'), key('知识/外面.png')]);
    const validator = createKnowledgeFileValidator(
      { directory: () => directory, indexed: () => indexed },
      {
        realpath: (path) =>
          Promise.resolve(path === key('知识/外面.png') ? key('outside.png') : path),
        lstat: (path) => Promise.resolve({ isSymbolicLink: () => path === key('知识/链接.png') }),
      },
    );
    await expect(validator('相对/红.png')).rejects.toThrow('绝对路径');
    await expect(validator(key('知识/别的.png'))).rejects.toThrow('不在知识索引里');
    await expect(validator(key('知识/链接.png'))).rejects.toThrow('符号链接');
    await expect(validator(key('知识/外面.png'))).rejects.toThrow(
      '文件不在知识库配置的范围里，不允许操作',
    );
    await expect(validator(key('知识/红.png'))).resolves.toBe(key('知识/红.png'));
  });

  it('没搜索过先拒绝；文件消失时说明原因', async () => {
    const unset = createKnowledgeFileValidator(
      { directory: () => '', indexed: () => new Set([key('知识/红.png')]) },
      {
        realpath: (path) => Promise.resolve(path),
        lstat: () => Promise.resolve({ isSymbolicLink: () => false }),
      },
    );
    await expect(unset(key('知识/红.png'))).rejects.toThrow('还没搜过');
    const gone = createKnowledgeFileValidator(
      { directory: () => directory, indexed: () => new Set([key('知识/没了.png')]) },
      {
        realpath: (path) =>
          path === key('知识/没了.png') ? Promise.reject(new Error('没了')) : Promise.resolve(path),
        lstat: () => Promise.resolve({ isSymbolicLink: () => false }),
      },
    );
    await expect(gone(key('知识/没了.png'))).rejects.toThrow('已不存在');
  });
});

describe('analyzeImage', () => {
  it('缩到缩略图档位并识别全部主色', () => {
    const colors: [number, number, number, string][] = [
      [255, 0, 0, 'red'],
      [255, 128, 0, 'orange'],
      [255, 255, 0, 'yellow'],
      [0, 255, 0, 'green'],
      [0, 255, 255, 'cyan'],
      [0, 0, 255, 'blue'],
      [128, 0, 255, 'purple'],
      [255, 0, 255, 'pink'],
      [0, 0, 0, 'black'],
      [255, 255, 255, 'white'],
      [128, 128, 128, 'gray'],
    ];
    for (const [red, green, blue, color] of colors) {
      const { nativeImage, resize } = solidNative(red, green, blue);
      expect(analyzeImage(Buffer.from('fake'), nativeImage).color).toBe(color);
      expect(resize).toHaveBeenCalledWith({ width: 96, height: 72 });
    }
  });

  it('宽高返回原图尺寸，缩略图是 PNG data URL', () => {
    const { nativeImage } = solidNative(0, 0, 0);
    const analysis = analyzeImage(Buffer.from('fake'), nativeImage);
    expect(analysis.width).toBe(640);
    expect(analysis.height).toBe(480);
    expect(analysis.thumbnail.startsWith('data:image/png;base64,')).toBe(true);
  });

  it('按饱和度与明度返回五种风格', () => {
    const styles: [number, number, number, string][] = [
      [255, 0, 0, '鲜艳'],
      [150, 130, 150, '柔和'],
      [255, 255, 180, '明亮'],
      [70, 0, 0, '暗色'],
      [128, 128, 128, '黑白'],
    ];
    for (const [red, green, blue, style] of styles) {
      expect(analyzeImage(Buffer.alloc(0), solidNative(red, green, blue).nativeImage).style).toBe(
        style,
      );
    }
  });

  it('忽略全透明像素，无效位图报错', () => {
    expect(() => analyzeImage(Buffer.alloc(0), solidNative(255, 0, 0, 0).nativeImage)).toThrow();
    const nativeImage = {
      createFromBuffer: () => ({
        getSize: () => ({ width: 32, height: 32 }),
        resize: () => ({
          toBitmap: () => ({ width: 0, height: 0, data: Buffer.alloc(0) }),
          toPNG: () => Buffer.from('png'),
        }),
      }),
    };
    expect(() => analyzeImage(Buffer.alloc(0), nativeImage)).toThrow('位图');
  });

  it('读不出原图尺寸就报错', () => {
    const nativeImage = {
      createFromBuffer: () => ({
        getSize: () => ({ width: 0, height: 0 }),
        resize: () => ({
          toBitmap: () => ({ width: 24, height: 24, data: Buffer.alloc(24 * 24 * 4) }),
        }),
      }),
    };
    expect(() => analyzeImage(Buffer.alloc(0), nativeImage)).toThrow('尺寸');
  });
});
