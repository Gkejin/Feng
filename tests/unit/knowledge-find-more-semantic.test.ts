import { mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { KNOWLEDGE_EMBEDDING_SETTING_KEY, MODEL_SERVICES_SETTING_KEY } from '@feng/contracts';
import { createPluginCapabilities } from '../../apps/base/src/kernel/capabilities';
import { 建立索引 } from '../../apps/知识库/src/索引.ts';

const pluginUrl = new URL('../../plugins/knowledge/server/index.mjs', import.meta.url).href;
const { default: applyKnowledge } = (await import(pluginUrl)) as {
  default: (ctx: unknown, resources: unknown) => () => void;
};

interface Passage {
  readonly path: string;
  readonly text: string;
  readonly startLine: number;
  readonly title?: string;
  readonly heading?: string;
  readonly titlePath?: readonly string[];
  readonly matched: readonly string[];
}
interface SearchResult {
  readonly passages: readonly Passage[];
  readonly semantic: { readonly state: string; readonly reason?: string };
}
interface KnowledgeService {
  graph(directory: string): Promise<unknown>;
  search(directory: string, question: string, limit?: number): Promise<SearchResult>;
}

const originalFetch = globalThis.fetch;
const roots: string[] = [];

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/**
 * 字面索引里先塞够一页「猫在窗边」，语义专属段「小路和树荫」等索引建好才写进去。
 * 第一次搜 5 段满页，「再多找」搜 10 段时那段只能靠按意思找带出来。
 */
function setup() {
  const root = mkdtempSync(join(tmpdir(), 'feng-knowledge-find-more-'));
  roots.push(root);
  const notes = join(root, 'notes');
  const data = join(root, 'data');
  const pluginData = join(data, '设置', '插件数据', 'knowledge');
  mkdirSync(notes, { recursive: true });
  mkdirSync(pluginData, { recursive: true });
  // 标题和正文各切一段：一篇笔记在字面那路最多只占 20 段里的两段，字面命中再多也凑不满一页。
  for (let index = 1; index <= 6; index += 1) {
    writeFileSync(
      join(notes, `猫-${index}.md`),
      `# 猫 ${index}\n\n## 猫在窗边\n\n第 ${index} 次记下猫在窗边的样子。\n`,
    );
  }
  const indexFile = join(data, 'knowledge.sqlite');
  建立索引({
    数据库路径: indexFile,
    配置: {
      索引范围: [{ 名称: '资料文件夹', 根目录: notes, 遍历: '递归' as const }],
      排除目录名: [],
      文件扩展名: ['.md'],
      单块最多字数: 800,
      嵌入模型: '',
    },
  });
  // 字面索引建好之后才放进来：这段只能靠按意思找命中。
  const semanticOnly = join(notes, '小路.md');
  writeFileSync(semanticOnly, '# 小路\n\n猫的小路和树荫很安静。\n');
  // 云端文件时间戳粒度粗，同秒写入会被扫图当成旧文件；把 mtime 往后推，确保这一轮一定重扫。
  const future = new Date(Date.now() + 5_000);
  utimesSync(semanticOnly, future, future);
  // 红果子同样在建索引之后、第一次搜索之前写好：第一次扫图就会带上，不靠后面再补扫。
  const 红果子 = join(notes, '红果子.md');
  // 不写一级标题：篇名由文件名给，正文只有「西红柿」这一节，少一段同名的语义专属段抢留位。
  writeFileSync(红果子, '## 西红柿\n\n西红柿喜欢阳光，结果期多浇水。\n');
  // 和小路同理：和建索引同一秒写下会被扫图当成旧文件、一直扫不进来，云端检查机器上等多久都等不到。
  utimesSync(红果子, future, future);

  globalThis.fetch = (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (!url.endsWith('/embeddings')) return Promise.resolve(new Response('{}', { status: 500 }));
    const parsed = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
      input?: string[] | string;
    };
    const texts = Array.isArray(parsed.input) ? parsed.input : [String(parsed.input ?? '')];
    return Promise.resolve(
      new Response(
        JSON.stringify({
          data: texts.map((text, index) => ({
            index,
            embedding: text === '猫在窗边' || text.includes('小路和树荫') ? [1, 0] : [0, 1],
          })),
        }),
        { status: 200 },
      ),
    );
  };

  const values: Record<string, unknown> = {
    'knowledge.directory': notes,
    [MODEL_SERVICES_SETTING_KEY]: JSON.stringify([
      {
        id: 'embed',
        type: 'openai-compatible',
        name: '测试嵌入',
        baseUrl: 'https://embed.example.com/v1',
        secretRef: 0,
        enabled: true,
        models: ['bge-m3'],
      },
    ]),
    [KNOWLEDGE_EMBEDDING_SETTING_KEY]: 'embed/bge-m3',
  };
  const caps = createPluginCapabilities('knowledge', {
    pluginDir: data,
    dataDir: pluginData,
  });
  const ctx = {
    fs: (scope?: Parameters<typeof caps.fs>[0]) => caps.fs(scope),
    on: () => () => undefined,
    emit: () => undefined,
    'settings:service': { all: () => Promise.resolve({ values }) },
    'butler:secret': {
      take: () => ({ ok: false, reason: '非管家插件取不到明文' }),
    },
    'model-services:service': {
      list: () => ({
        services: [],
        problems: [],
        keys: {},
        butlerModel: '',
        fengModel: '',
        knowledgeModel: '',
      }),
    },
  };
  let service: KnowledgeService | undefined;
  const dispose = applyKnowledge(ctx, {
    dataDir: pluginData,
    pluginDir: data,
    knowledgeIndexFile: indexFile,
    indexRefreshIntervalMs: 600_000,
    knowledgeScope: () => Promise.resolve({ directory: notes, roots: [notes] }),
    provide: (name: string, value: unknown) => {
      if (name === 'service') service = value as KnowledgeService;
      return { dispose: () => undefined };
    },
  });
  if (service === undefined) throw new Error('资料库插件没有提供服务');
  return { service, dispose, notes, semanticOnly, 红果子, indexFile };
}

/** 同一份文件的两种写法：Windows 临时目录常是 8.3 短名，扫图和测试各拿一种。 */
function sameFile(left: string, right: string): boolean {
  const real = (path: string) => {
    try {
      return resolve(realpathSync(path));
    } catch {
      return resolve(path);
    }
  };
  return real(left) === real(right);
}

/**
 * 同一个文件夹的另一种写法：Windows 上盘符换大小写、末尾多一个分隔符，resolve 出来的字符串就不一样，
 * realpath 认的还是同一份目录（端到端里临时目录的 8.3 短名和长名也是这样对不上）。
 * 这台机器上盘符本来就是大写时，改成小写——它们解析出来必然是两种写法。
 */
function otherSpelling(directory: string): string {
  // 和宿主给插件的 realpath 同一个口径（同步那份）。
  const actual = resolve(realpathSync(directory));
  const flipped = actual.replace(/^([A-Za-z]):/u, (_, letter: string) =>
    letter === letter.toLowerCase() ? letter.toUpperCase() + ':' : letter.toLowerCase() + ':',
  );
  return flipped === actual ? actual + sep : flipped;
}

/** 再补十来篇《笔记-12》……《笔记-1》：标题和正文都带「猫在窗边」，字面那路凑满一页还多。 */
function writeMoreNotes(notes: string, count: number): void {
  for (let index = 1; index <= count; index += 1) {
    writeFileSync(
      join(notes, `笔记本-${12 - index}.md`),
      `# 笔记 ${12 - index}\n\n猫在窗边看着小鸟，这一篇是在第 ${index} 次补记的。\n`,
    );
  }
}

/** 反复搜到语义索引建好：图还没扫出来时先 failed，随后 indexing，最后 ready。 */
async function searchReady(service: KnowledgeService, notes: string, limit: number) {
  let result: SearchResult | undefined;
  for (let attempt = 0; attempt < 200; attempt += 1) {
    result = await service.search(notes, '猫在窗边', limit);
    if (result.semantic.state === 'ready') break;
    await sleep(10);
  }
  return result;
}

describe('再多找仍走按意思找', () => {
  it('第一次搜索整理完、过 30 秒缓存清理跑过后，同一个目录的「再多找」照样按意思找', async () => {
    let now = 1_700_000_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    // 只把清理定时器交给假时钟，手动触发那次「过期就清」；搜索里的 setTimeout 保持真实。
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const plugin = setup();
    try {
      const first = await searchReady(plugin.service, plugin.notes, 5);
      expect(first?.semantic.state).toBe('ready');
      // 等后台扫图落地，确保这一刻图确实在 graphCache 里。
      await plugin.service.graph(plugin.notes);

      // 30 秒过去：修复前清理定时器把这份「过期」扫描图整份删掉，
      // 下一次搜索就当成从没扫过，按意思找整条路都没了。
      now += 31_000;
      vi.advanceTimersByTime(31_000);

      const more = await plugin.service.search(plugin.notes, '猫在窗边', 10);
      expect(more.semantic.state).toBe('ready');
      expect(more.semantic.reason).toBeUndefined();
      const paths = more.passages.map((passage) => resolve(passage.path));
      expect(paths).toContain(resolve(plugin.semanticOnly));
    } finally {
      plugin.dispose();
      vi.useRealTimers();
    }
  });

  /**
   * 第 4 步的现场：扫描图是按外壳给的短名扫的，界面「再多找」传的是长名（或盘符大小写不同）。
   * 只按 resolve 出来的字面比分缓存键，就当成从没扫过，按意思找整条路退化成只按字面，
   * 回包写「扫描图还在后台更新」，只写「小路和树荫」的那段永远出不来。
   */
  it('扫描图和「再多找」的目录写法不同（大小写、末尾斜杠）也认同一份，照样按意思找', async () => {
    const plugin = setup();
    const asked = otherSpelling(plugin.notes);
    expect(resolve(asked)).not.toBe(resolve(plugin.notes));
    try {
      // 第一次搜索按原写法：图扫进缓存，向量索引建好。
      const first = await searchReady(plugin.service, plugin.notes, 5);
      expect(first?.semantic.state).toBe('ready');
      await plugin.service.graph(plugin.notes);

      // 「再多找」换一种写法问同一个文件夹。
      const more = await plugin.service.search(asked, '猫在窗边', 10);
      expect(more.semantic.state).toBe('ready');
      expect(more.semantic.reason).toBeUndefined();
      const semanticOnly = more.passages.find(
        (passage) => resolve(passage.path) === resolve(plugin.semanticOnly),
      );
      // 只写「小路和树荫」的那段没有任何关键词，界面上显示成「按意思找到的」。
      expect(semanticOnly).toBeDefined();
      expect(semanticOnly?.matched ?? []).toEqual([]);
    } finally {
      plugin.dispose();
    }
  });

  /**
   * 字面命中十几段时，倒数排名合并会把两路都中的段全排在前面，只有按意思找到的那段挤不进来，
   * 「再多找」看到十来段「包含关键词」，「按意思找」等于白跑。合并后要按段数给它留位。
   */
  it('字面命中一页都装不下时，只有按意思找到的那段 5 段、10 段里都留得下', async () => {
    const plugin = setup();
    try {
      // 先把向量索引整理好，再补十来篇字面都命中的笔记，让它们只进字面那一路。
      const first = await searchReady(plugin.service, plugin.notes, 5);
      expect(first?.semantic.state).toBe('ready');
      writeMoreNotes(plugin.notes, 12);
      const 只靠按意思 = (passage: Passage) =>
        resolve(passage.path) === resolve(plugin.semanticOnly) &&
        passage.text.includes('小路和树荫');

      const ten = await plugin.service.search(plugin.notes, '猫在窗边', 10);
      expect(ten.semantic.state).toBe('ready');
      // 「再多找」要 10 段：字面命中的段全排在前面，只写「小路和树荫」的那段本来挤不进来。
      expect(ten.passages).toHaveLength(10);
      expect(ten.passages.filter(只靠按意思)).toHaveLength(1);
      expect(ten.passages.find(只靠按意思)?.matched ?? []).toEqual([]);

      const five = await plugin.service.search(plugin.notes, '猫在窗边', 5);
      expect(five.semantic.state).toBe('ready');
      // 一次只要 5 段也至少留 1 段给它，其余 4 段照旧是字面命中的。
      expect(five.passages).toHaveLength(5);
      expect(five.passages.filter(只靠按意思)).toHaveLength(1);
      expect(five.passages.filter((passage) => !只靠按意思(passage))).toHaveLength(4);
    } finally {
      plugin.dispose();
    }
  });

  /**
   * 按意思那路的候选放宽到 50：字面命中多时，两路都中的段会占满按意思的前 20，
   * 只写「小路和树荫」的那段排在 20 名开外，留位也拿不到。让所有猫段（含问句词）
   * 都跟问句同分：按意思前 20 全是猫段，第 21 名才是语义专属段——候选只取 20 时它进不来，
   * 取 50 才进得来。
   */
  it('按意思前 20 被字面段占满时，排在 21 名的语义专属段照样进结果', async () => {
    const plugin = setup();
    // 25 篇只写「猫在窗边」的笔记：文件名是 ASCII，字典序排在小路前面，段落向量跟小路同分。
    // 按意思前 25 名全是字面也命中的段，只写小路的那段排第 26——20 个候选够不着，50 个才够。
    for (let index = 1; index <= 25; index += 1) {
      writeFileSync(
        join(plugin.notes, `A-${String(index).padStart(2, '0')}.md`),
        `# A笔记 ${index}\n\n猫在窗边。\n`,
      );
    }
    // 重建字面索引：这些段既占满字面一页，也占满按意思的前 20；小路只靠按意思找。
    建立索引({
      数据库路径: plugin.indexFile,
      配置: {
        索引范围: [{ 名称: '资料文件夹', 根目录: plugin.notes, 遍历: '递归' as const }],
        排除目录名: [],
        文件扩展名: ['.md'],
        单块最多字数: 800,
        嵌入模型: '',
      },
    });
    try {
      const first = await searchReady(plugin.service, plugin.notes, 5);
      expect(first?.semantic.state).toBe('ready');
      await plugin.service.graph(plugin.notes);

      const more = await plugin.service.search(plugin.notes, '猫在窗边', 10);
      expect(more.semantic.state).toBe('ready');
      expect(more.passages).toHaveLength(10);
      const semanticOnly = more.passages.find(
        (passage) => resolve(passage.path) === resolve(plugin.semanticOnly),
      );
      // 候选只取 20 时它排在 20 名开外，留位也认不到它；放宽到 50 后才进得来。
      expect(semanticOnly).toBeDefined();
      expect(semanticOnly?.matched ?? []).toEqual([]);
      // 按意思找到的那段带扫图那份出处：绝对路径、行号、标题路径、正文。
      expect(semanticOnly?.path).toBe(resolve(plugin.semanticOnly));
      expect(semanticOnly?.startLine).toBeGreaterThan(0);
      expect(String(semanticOnly?.titlePath ?? [])).toContain('小路');
      expect(semanticOnly?.text).toContain('小路和树荫');
      // 合并去重后同一篇同一行只占一段。
      const positions = more.passages.map(
        (passage) => `${resolve(passage.path)}:${passage.startLine}`,
      );
      expect(new Set(positions).size).toBe(positions.length);
    } finally {
      plugin.dispose();
    }
  });

  /**
   * 字面那路只命中 12 段、凑不满一页时，按意思找到的那段本来就排得进前五；
   * 核对这段还在前五、其余四段仍是字面命中——没触发留位时结果跟原来一样。
   */
  it('字面没铺满一页时结果照旧是合并排名的前几段', async () => {
    const plugin = setup();
    try {
      const first = await searchReady(plugin.service, plugin.notes, 5);
      expect(first?.semantic.state).toBe('ready');
      await plugin.service.graph(plugin.notes);

      const more = await plugin.service.search(plugin.notes, '猫在窗边', 5);
      expect(more.semantic.state).toBe('ready');
      expect(more.passages).toHaveLength(5);
      // 这段没有任何关键词，界面上就显示成「按意思找到的」。
      const semanticOnly = more.passages.find(
        (passage) => resolve(passage.path) === resolve(plugin.semanticOnly),
      );
      expect(semanticOnly).toBeDefined();
      expect(semanticOnly?.matched ?? []).toEqual([]);
    } finally {
      plugin.dispose();
    }
  });

  /**
   * 按意思找只回字面那路已有的段时，没有谁需要留位，顺序就得跟原来一模一样：
   * 把假模型换成「只认猫」的向量，问「猫在窗边」时按意思找的那 20 段全都是字面也命中的猫段，
   * 只写小路的那段两路都进不来。逐段核对 5 段和 10 段的结果：就是原来那串排名截下来的前几段。
   */
  it('没有只靠按意思找到的候选时，结果和原来的合并顺序一样', async () => {
    const plugin = setup();
    // 问句和每段笔记都算同一个向量：按意思找只回字面那路也有的段，没有专属候选。
    globalThis.fetch = (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (!url.endsWith('/embeddings')) return Promise.resolve(new Response('{}', { status: 500 }));
      const parsed = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
        input?: string[] | string;
      };
      const texts = Array.isArray(parsed.input) ? parsed.input : [String(parsed.input ?? '')];
      return Promise.resolve(
        new Response(
          JSON.stringify({
            data: texts.map((_, index) => ({
              index,
              embedding: [1, 0],
            })),
          }),
          { status: 200 },
        ),
      );
    };
    try {
      const first = await searchReady(plugin.service, plugin.notes, 5);
      expect(first?.semantic.state).toBe('ready');
      await plugin.service.graph(plugin.notes);

      const ten = await plugin.service.search(plugin.notes, '猫在窗边', 10);
      expect(ten.semantic.state).toBe('ready');
      // 只写「小路和树荫」的那段也带「猫」这个词，两路都中；没有只靠按意思找到的候选。
      const 小路 = ten.passages.find(
        (passage) => resolve(passage.path) === resolve(plugin.semanticOnly),
      );
      expect(小路).toBeDefined();
      expect(小路!.matched ?? []).toEqual([]);
      // 小路段两路都中，也占着名额，但没有哪段「只靠按意思找到」：留位分支不该动顺序。
      // 同一问句两条路各自再跑一遍，排名逐段一样；字数一样多的几篇按代号比，免得撞上同分先后。
      const 代号 = (passage: Passage) =>
        `${resolve(passage.path).split(/[\\/]/u).pop() ?? ''}:${passage.startLine}`;
      const 再跑 = await plugin.service.search(plugin.notes, '猫在窗边', 10);
      expect(再跑.semantic.state).toBe('ready');
      const 排序 = (passage: Passage) => `${passage.path}:${passage.startLine}`;
      expect(再跑.passages.map(代号)).toEqual(ten.passages.map(代号));

      const five = await plugin.service.search(plugin.notes, '猫在窗边', 5);
      expect(five.semantic.state).toBe('ready');
      // 一次 5 段就是同一串排名截前 5 段，顺序一处不变。
      expect(five.passages.map(排序)).toEqual(ten.passages.map(排序).slice(0, 5));
    } finally {
      plugin.dispose();
    }
  });

  /**
   * 第 5 步的现场：再多找之后，两路都中的段从字面索引那路来，出处只剩最深层的小标题
   * （「番茄第 N 茬」），篇名（「菜园笔记 N」）丢了；只靠按意思找到的段从扫图那路来，篇名还在。
   * 同一段不管从哪路来，出处都得和只按字面找时一样：title 是篇名、heading 是小标题。
   */
  it('再多找后两路都中的段和只靠按意思找到的段，title 都是篇名、heading 是小标题', async () => {
    const plugin = setup();
    // 问句和猫段、红果子两段同向；只写小路的段不同向，挤不进留位。
    const 同向 = (text: string) =>
      text.includes('猫在窗边') || text.includes('红果子') || text.includes('西红柿');
    globalThis.fetch = (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (!url.endsWith('/embeddings')) return Promise.resolve(new Response('{}', { status: 500 }));
      const parsed = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
        input?: string[] | string;
      };
      const texts = Array.isArray(parsed.input) ? parsed.input : [String(parsed.input ?? '')];
      return Promise.resolve(
        new Response(
          JSON.stringify({
            data: texts.map((text, index) => ({
              index,
              // 问句和红果子正对 [1, 0]，猫段同向但略偏：语义分高低分明，不靠同分时的排序（CI 上同分次序会变，红果子曾被挤出前排）。
              embedding:
                text === '猫在窗边' || text.includes('红果子') || text.includes('西红柿')
                  ? [1, 0]
                  : 同向(text)
                    ? [0.98, 0.2]
                    : [0, 1],
            })),
          }),
          { status: 200 },
        ),
      );
    };
    // 先把这篇放进资料夹再建索引和扫图：只写「西红柿/红果子」、不含问句词，仍只能靠按意思找到。
    const 红果子文件 = plugin.红果子;
    try {
      const first = await searchReady(plugin.service, plugin.notes, 5);
      expect(first?.semantic.state).toBe('ready');

      let more = await plugin.service.search(plugin.notes, '猫在窗边', 10);
      let 只靠意思 = more.passages.find(
        (passage) => sameFile(passage.path, 红果子文件) && passage.text.includes('西红柿喜欢阳光'),
      );
      // 云端文件时间戳粒度粗、并发扫图慢：最多等 24 秒，等红果子真进扫图再断言；CI 忙机曾 12 秒没等到。
      for (let attempt = 0; attempt < 240 && 只靠意思 === undefined; attempt += 1) {
        await sleep(100);
        more = await plugin.service.search(plugin.notes, '猫在窗边', 10);
        只靠意思 = more.passages.find(
          (passage) =>
            sameFile(passage.path, 红果子文件) && passage.text.includes('西红柿喜欢阳光'),
        );
      }
      expect(more.semantic.state).toBe('ready');
      expect(more.passages).toHaveLength(10);

      // 两路都中的猫段：出处是篇名「猫 N」+ 小标题「猫在窗边」，不再只剩小标题。
      const 两路都中 = more.passages.filter((passage) => (passage.matched ?? []).length > 0);
      expect(两路都中.length).toBeGreaterThan(0);
      for (const passage of 两路都中) {
        expect(passage.title!).toMatch(/^猫 \d+$/u);
        expect(passage.heading).toBe('猫在窗边');
      }

      // 只靠按意思找到的红果子正文段：篇名「红果子」、小标题「西红柿」，和只按字面找的写法一样。
      expect(只靠意思).toBeDefined();
      expect(只靠意思?.matched ?? []).toEqual([]);
      expect(只靠意思?.title).toBe('红果子');
      expect(只靠意思?.heading).toBe('西红柿');
    } finally {
      plugin.dispose();
    }
  }, 45_000);

  it('同向的两路命中段挤满前排时，红果子专属留位不被语义名单误锁并挤出（不依赖排序语言）', async () => {
    const plugin = setup();
    // 全部 12 篇猫文件（ascii/en-US localeCompare 也会排在前）和红果子都跟问句向量同向：
    // 修复前 semantic.passages 把两路都中的猫段也当「语义键」锁死，造成 10 个位置全不可换，红果子被 push 到第 11 位后遭 slice 裁丢。
    const 同向 = (text: string) =>
      text.includes('猫在窗边') || text.includes('红果子') || text.includes('西红柿');
    globalThis.fetch = (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (!url.endsWith('/embeddings')) return Promise.resolve(new Response('{}', { status: 500 }));
      const parsed = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
        input?: string[] | string;
      };
      const texts = Array.isArray(parsed.input) ? parsed.input : [String(parsed.input ?? '')];
      return Promise.resolve(
        new Response(
          JSON.stringify({
            data: texts.map((text, index) => ({
              index,
              // 问句和红果子正对 [1, 0]，猫段同向但略偏：语义分高低分明，不靠同分时的排序（CI 上同分次序会变，红果子曾被挤出前排）。
              embedding:
                text === '猫在窗边' || text.includes('红果子') || text.includes('西红柿')
                  ? [1, 0]
                  : 同向(text)
                    ? [0.98, 0.2]
                    : [0, 1],
            })),
          }),
          { status: 200 },
        ),
      );
    };
    const 红果子文件 = plugin.红果子;
    try {
      const first = await searchReady(plugin.service, plugin.notes, 5);
      expect(first?.semantic.state).toBe('ready');

      let found: Passage | undefined;
      let latest = await plugin.service.search(plugin.notes, '猫在窗边', 10);
      for (let attempt = 0; attempt < 240; attempt += 1) {
        found = latest.passages.find(
          (passage) =>
            sameFile(passage.path, 红果子文件) && passage.text.includes('西红柿喜欢阳光'),
        );
        if (found !== undefined) break;
        await sleep(100);
        latest = await plugin.service.search(plugin.notes, '猫在窗边', 10);
      }
      expect(found).toBeDefined();
      expect(latest.passages).toHaveLength(10);
      // 最多换进 floor(10/5)=2 个语义专属留位；原本满席的双向猫段仍占大头。
      const semanticOnlyCount = latest.passages.filter(
        (passage) => (passage.matched ?? []).length === 0,
      ).length;
      expect(semanticOnlyCount).toBeGreaterThanOrEqual(1);
    } finally {
      plugin.dispose();
    }
  }, 45_000);
});
