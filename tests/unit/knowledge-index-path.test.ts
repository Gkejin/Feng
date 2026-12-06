import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPluginCapabilities } from '../../apps/base/src/kernel/capabilities';
import { 建立索引 } from '../../apps/知识库/src/索引.ts';

interface Passage {
  path: string;
  text: string;
}
interface SearchResult {
  passages: Passage[];
}
interface KnowledgeService {
  search(directory: string, question: string, limit?: number): Promise<SearchResult>;
}
type ApplyFn = (ctx: unknown, resources: unknown) => () => void;

let 临时目录 = '';
let 记忆目录 = '';
let 索引库 = '';
let 服务: KnowledgeService | undefined;
let 停止: () => void = () => undefined;
let 原数据目录: string | undefined;
let 读取参数: (参数: string[]) => { 数据库路径: string };

beforeAll(async () => {
  原数据目录 = process.env['FENG_DATA_DIR'];
  临时目录 = mkdtempSync(join(tmpdir(), 'pa-knowledge-index-path-'));
  const 数据文件夹 = 临时目录;
  记忆目录 = join(数据文件夹, '数据', '我的');
  mkdirSync(记忆目录, { recursive: true });
  索引库 = join(数据文件夹, '缓存', '知识库', 'knowledge.sqlite');
  writeFileSync(join(记忆目录, '仅索引.md'), '# 仅索引\n\n索引路径星标甲。\n');
  writeFileSync(join(记忆目录, '待删.md'), '# 待删\n\n删除命中星标乙。\n');
  const 配置 = {
    索引范围: [{ 名称: '记忆仓库', 根目录: 记忆目录, 遍历: '递归' as const }],
    排除目录名: ['交接', '.git', '参考源码', 'node_modules'],
    文件扩展名: ['.md'],
    单块最多字数: 800,
    嵌入模型: '',
  };
  建立索引({ 数据库路径: 索引库, 配置, 全量: true });
  // 文件正文改掉后，星标甲只在索引里：插件读对索引才找得到它。
  writeFileSync(join(记忆目录, '仅索引.md'), '# 已改\n\n正文里没有星标甲了。\n');

  process.env['FENG_DATA_DIR'] = 数据文件夹;
  const cliUrl = new URL('../../apps/知识库/src/cli.ts', import.meta.url).href;
  ({ 读取参数 } = (await import(cliUrl)) as { 读取参数: typeof 读取参数 });
  const pluginUrl = new URL('../../plugins/knowledge/server/index.mjs', import.meta.url).href;
  const { default: apply } = (await import(pluginUrl)) as { default: ApplyFn };
  const caps = createPluginCapabilities('knowledge', {
    pluginDir: 数据文件夹,
    dataDir: join(数据文件夹, '设置', '插件数据', 'knowledge'),
  });
  const ctx = {
    fs: (scope?: Parameters<typeof caps.fs>[0]) => caps.fs(scope),
    'settings:service': {
      all: () => Promise.resolve({ values: { 'knowledge.directory': 记忆目录 } }),
    },
  };
  停止 = apply(ctx, {
    dataDir: join(数据文件夹, '设置', '插件数据', 'knowledge'),
    pluginDir: 数据文件夹,
    provide: (name: string, value: unknown) => {
      if (name === 'service') 服务 = value as KnowledgeService;
      return { dispose: () => undefined };
    },
    knowledgeScope: () => Promise.resolve({ directory: 记忆目录, roots: [记忆目录] }),
  });
  if (服务 === undefined) throw new Error('资料库插件没有提供服务');
});

afterAll(() => {
  停止();
  if (原数据目录 === undefined) delete process.env['FENG_DATA_DIR'];
  else process.env['FENG_DATA_DIR'] = 原数据目录;
  if (临时目录 !== '') rmSync(临时目录, { recursive: true, force: true });
});

describe('知识库索引库路径与失效命中', () => {
  it('命令行默认索引库落在数据文件夹的 缓存/知识库', () => {
    expect(读取参数(['建索引']).数据库路径).toBe(索引库);
  });

  it('插件按数据文件夹读到同一份索引', async () => {
    const 结果 = await 服务?.search(记忆目录, '索引路径星标甲', 5);
    expect(结果?.passages.map((命中) => resolve(命中.path))).toContain(
      resolve(join(记忆目录, '仅索引.md')),
    );
  });

  it('命中的文件已删就不返回这条', async () => {
    const 删除路径 = join(记忆目录, '待删.md');
    unlinkSync(删除路径);
    const 结果 = await 服务?.search(记忆目录, '删除命中星标乙', 5);
    expect(结果?.passages.map((命中) => resolve(命中.path))).not.toContain(resolve(删除路径));
    const 仍在 = await 服务?.search(记忆目录, '索引路径星标甲', 5);
    expect(仍在?.passages.map((命中) => resolve(命中.path))).toContain(
      resolve(join(记忆目录, '仅索引.md')),
    );
  });
});
