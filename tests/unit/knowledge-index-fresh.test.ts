import { existsSync, mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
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

interface 插件实例 {
  服务: KnowledgeService;
  停止: () => void;
  建索引次数: () => number;
  设建索引失败: (失败: boolean) => void;
  索引库: string;
}

/** 和 apps/知识库 那份范围配置同形，范围只有临时资料文件夹。 */
function 范围配置(目录: string) {
  return {
    索引范围: [{ 名称: '记忆仓库', 根目录: 目录, 遍历: '递归' as const }],
    排除目录名: ['交接', '.git', '参考源码', 'node_modules'],
    文件扩展名: ['.md'],
    单块最多字数: 800,
    嵌入模型: '',
  };
}

let 临时根 = '';
let 原用户目录: string | undefined;
let apply: ApplyFn;
let 甲: 插件实例 | undefined;
let 乙: 插件实例 | undefined;
let 甲资料目录 = '';
let 乙资料目录 = '';

function 起插件(
  数据文件夹: string,
  资料目录: string,
  选项: { 间隔毫秒: number; 注入建索引: boolean },
): 插件实例 {
  const 插件数据目录 = join(数据文件夹, '设置', '插件数据', 'knowledge');
  mkdirSync(插件数据目录, { recursive: true });
  const 索引库 = join(数据文件夹, '缓存', '知识库', 'knowledge.sqlite');
  const caps = createPluginCapabilities('knowledge', {
    pluginDir: 数据文件夹,
    dataDir: 插件数据目录,
  });
  let 服务: KnowledgeService | undefined;
  let 次数 = 0;
  let 失败 = false;
  const ctx = {
    fs: (scope?: Parameters<typeof caps.fs>[0]) => caps.fs(scope),
    'settings:service': {
      all: () => Promise.resolve({ values: { 'knowledge.directory': 资料目录 } }),
    },
  };
  const resources: Record<string, unknown> = {
    dataDir: 插件数据目录,
    pluginDir: 数据文件夹,
    provide: (name: string, value: unknown) => {
      if (name === 'service') 服务 = value as KnowledgeService;
      return { dispose: () => undefined };
    },
    knowledgeScope: () => Promise.resolve({ directory: 资料目录, roots: [资料目录] }),
    knowledgeIndexFile: 索引库,
    indexRefreshIntervalMs: 选项.间隔毫秒,
  };
  if (选项.注入建索引) {
    resources['buildKnowledgeIndex'] = ({ 数据库路径 }: { 数据库路径: string }) => {
      次数 += 1;
      if (失败) throw new Error('建库失败');
      建立索引({ 数据库路径, 配置: 范围配置(资料目录) });
    };
  }
  const 停止 = apply(ctx, resources);
  if (服务 === undefined) throw new Error('资料库插件没有提供服务');
  return {
    服务,
    停止,
    建索引次数: () => 次数,
    设建索引失败: (值) => {
      失败 = 值;
    },
    索引库,
  };
}

beforeAll(async () => {
  原用户目录 = process.env['FENG_USER_DATA_DIR'];
  // 默认范围配置会读这个变量：单测里清掉，免得把用户真实资料扫进临时索引库。
  delete process.env['FENG_USER_DATA_DIR'];
  const pluginUrl = new URL('../../plugins/knowledge/server/index.mjs', import.meta.url).href;
  ({ default: apply } = (await import(pluginUrl)) as { default: ApplyFn });
  临时根 = mkdtempSync(join(tmpdir(), 'pa-knowledge-index-fresh-'));
  甲资料目录 = join(临时根, '甲', '数据', '我的');
  mkdirSync(甲资料目录, { recursive: true });
  // 甲不注入建索引函数：走插件自己那条真建库路径。
  甲 = 起插件(join(临时根, '甲'), 甲资料目录, { 间隔毫秒: 0, 注入建索引: false });
  乙资料目录 = join(临时根, '乙', '数据', '我的');
  mkdirSync(乙资料目录, { recursive: true });
  // 间隔给 50 毫秒：够两次连搜落在同一次节流里，也不用等一分钟。
  乙 = 起插件(join(临时根, '乙'), 乙资料目录, { 间隔毫秒: 50, 注入建索引: true });
});

afterAll(() => {
  甲?.停止();
  乙?.停止();
  if (原用户目录 === undefined) delete process.env['FENG_USER_DATA_DIR'];
  else process.env['FENG_USER_DATA_DIR'] = 原用户目录;
  if (临时根 !== '') rmSync(临时根, { recursive: true, force: true });
});

describe('知识库搜索前按需增量建字面索引', () => {
  it('新加的笔记不用跑命令行就搜得到，改过的也跟着更新', async () => {
    writeFileSync(join(甲资料目录, '甲.md'), '# 甲\n\n甲笔记星标甲。\n');
    const 甲命中 = await 甲?.服务.search(甲资料目录, '甲笔记星标甲', 5);
    expect(甲命中?.passages.map((命中) => resolve(命中.path))).toContain(
      resolve(join(甲资料目录, '甲.md')),
    );
    // 间隔注入 0：再写一篇，下一次搜索就该建一次并命中。
    writeFileSync(join(甲资料目录, '乙.md'), '# 乙\n\n乙笔记星标乙。\n');
    const 乙命中 = await 甲?.服务.search(甲资料目录, '乙笔记星标乙', 5);
    expect(乙命中?.passages.map((命中) => resolve(命中.path))).toContain(
      resolve(join(甲资料目录, '乙.md')),
    );
  });

  it('索引库文件被删掉后，搜索会把它建出来并命中', async () => {
    if (甲 === undefined) throw new Error('插件没起来');
    expect(existsSync(甲.索引库)).toBe(true);
    unlinkSync(甲.索引库);
    const 命中 = await 甲.服务.search(甲资料目录, '甲笔记星标甲', 5);
    expect(命中.passages.map((条目) => resolve(条目.path))).toContain(
      resolve(join(甲资料目录, '甲.md')),
    );
    expect(existsSync(甲.索引库)).toBe(true);
  });

  it('间隔内连搜两次只建一次索引', async () => {
    if (乙 === undefined) throw new Error('插件没起来');
    writeFileSync(join(乙资料目录, '丙.md'), '# 丙\n\n丙笔记星标丙。\n');
    const 第一次 = await 乙.服务.search(乙资料目录, '丙笔记星标丙', 5);
    const 第二次 = await 乙.服务.search(乙资料目录, '丙笔记星标丙', 5);
    expect(第一次.passages.map((条目) => resolve(条目.path))).toContain(
      resolve(join(乙资料目录, '丙.md')),
    );
    expect(第二次.passages.map((条目) => resolve(条目.path))).toContain(
      resolve(join(乙资料目录, '丙.md')),
    );
    expect(乙.建索引次数()).toBe(1);
  });

  it('建索引抛错时搜索照样读老库、不抛', async () => {
    if (乙 === undefined) throw new Error('插件没起来');
    乙.设建索引失败(true);
    const 命中 = await 乙.服务.search(乙资料目录, '丙笔记星标丙', 5);
    expect(命中.passages.map((条目) => resolve(条目.path))).toContain(
      resolve(join(乙资料目录, '丙.md')),
    );
    乙.设建索引失败(false);
  });

  it('卸载后改文件再搜，不再建索引', async () => {
    if (乙 === undefined) throw new Error('插件没起来');
    const 卸载前次数 = 乙.建索引次数();
    乙.停止();
    writeFileSync(join(乙资料目录, '丁.md'), '# 丁\n\n丁笔记星标丁。\n');
    await 乙.服务.search(乙资料目录, '丁笔记星标丁', 5);
    expect(乙.建索引次数()).toBe(卸载前次数);
  });
});
