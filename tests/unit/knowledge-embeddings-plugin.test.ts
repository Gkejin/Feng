import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { afterEach, describe, expect, it } from 'vitest';
interface EmbeddingTarget {
  baseUrl: string;
  model: string;
  apiKey: string;
}
const embeddingsUrl = new URL(
  '../../plugins/knowledge/server/knowledge-embeddings.mjs',
  import.meta.url,
).href;
const { createKnowledgeIndexer, embedTexts, mergeByRank, passageKey } = (await import(
  embeddingsUrl
)) as unknown as {
  passageKey: (text: string) => string;
  embedTexts: (
    target: EmbeddingTarget,
    texts: string[],
    fetchImpl: typeof fetch,
  ) => Promise<{ ok: true; vectors: Float32Array[] } | { ok: false; reason: string }>;
  createKnowledgeIndexer: (deps: Record<string, unknown>) => {
    ensure: (
      passages: { key: string; text: string }[],
      target: EmbeddingTarget,
    ) => Promise<Record<string, unknown>>;
    idle: () => Promise<void>;
    search: (
      question: string,
      target: EmbeddingTarget,
      limit: number,
    ) => Promise<{ ok: true; hits: { key: string }[] } | { ok: false; reason: string }>;
  };
  mergeByRank: <T>(lists: T[][], keyOf: (item: T) => string, k?: number) => T[];
};

const roots: string[] = [];
afterEach(() => {
  // 测试自己建的临时目录当场永久删。
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'feng-embeddings-'));
  roots.push(dir);
  return dir;
}

const TARGET: EmbeddingTarget = {
  baseUrl: 'https://embed.example.com/v1/',
  model: 'bge-m3',
  apiKey: 'test-key',
};

const TEST_FS = { mkdir, readFile, rename, writeFile };
type WidthOption = number | ((call: number) => number);
/** 假服务：按「猫」「狗」两个字出现的次数给三维向量，意思近的段落向量就近。 */
function fakeEmbeddingService(options: { failOnCall?: number; width?: WidthOption } = {}) {
  const sent: string[][] = [];
  let calls = 0;
  const widthOf = (call: number) =>
    typeof options.width === 'function' ? options.width(call) : (options.width ?? 3);
  const fetchImpl = ((url: string, init: RequestInit) => {
    calls += 1;
    expect(url).toBe('https://embed.example.com/v1/embeddings');
    const body = JSON.parse(typeof init.body === 'string' ? init.body : '{}') as {
      model: string;
      input: string[];
    };
    sent.push(body.input);
    if (options.failOnCall === calls) return Promise.resolve(new Response('{}', { status: 401 }));
    const width = widthOf(calls);
    const data = body.input.map((text, index) => {
      const 猫 = [...text].filter((c) => c === '猫').length;
      const 狗 = [...text].filter((c) => c === '狗').length;
      return {
        index,
        embedding: Array.from({ length: width }, (_, position) =>
          position === 0 ? 猫 : position === 1 ? 狗 : 1,
        ),
      };
    });
    return Promise.resolve(new Response(JSON.stringify({ data: data.reverse() }), { status: 200 }));
  }) as unknown as typeof fetch;
  return { fetchImpl, sent, calls: () => calls };
}

function passages(count: number, word: string) {
  return Array.from({ length: count }, (_, index) => {
    const text = `第 ${index} 段：${word.repeat((index % 3) + 1)}`;
    return { key: passageKey(text), text };
  });
}

describe('算向量', () => {
  it('发出去前先打码；按 index 收回，条数对不上算失败；失败给人话', async () => {
    const secret = ['sk', 'ant', 'api03', 'z'.repeat(40)].join('-');
    const service = fakeEmbeddingService();
    const ok = await embedTexts(TARGET, [`钥匙是 ${secret}`, '狗狗'], service.fetchImpl);
    expect(ok.ok).toBe(true);
    expect(service.sent[0]?.join('\n')).not.toContain(secret);
    if (ok.ok)
      expect(Array.from(ok.vectors[1]!).map((v) => Math.round(v * 100))).toEqual([0, 89, 45]);

    const denied = await embedTexts(
      TARGET,
      ['猫'],
      fakeEmbeddingService({ failOnCall: 1 }).fetchImpl,
    );
    expect(denied).toEqual({ ok: false, reason: '密钥不对或没有权限，去服务商那边核对密钥' });

    // 条数对不上：说人话，指到设置里换模型，不露内部词。
    const wrongCount = (() =>
      Promise.resolve(
        new Response(JSON.stringify({ data: [{ index: 0, embedding: [1, 2, 3] }] }), {
          status: 200,
        }),
      )) as unknown as typeof fetch;
    const broken = await embedTexts(TARGET, ['猫', '狗'], wrongCount);
    expect(broken).toEqual({
      ok: false,
      reason: '服务商返回的结果不对，到设置的「模型服务」换一个「资料库按意思找用的模型」试试',
    });
    if (!broken.ok) expect(broken.reason).not.toMatch(/向量|嵌入|索引/);
  });
});

describe('按意思找的索引', () => {
  it('第一次在后台分批算完并落盘；再问不重算；找得到意思最近的段', async () => {
    const dir = tempDir();
    const service = fakeEmbeddingService();
    const indexer = createKnowledgeIndexer({
      ...TEST_FS,
      dir,
      fetch: service.fetchImpl,
      saveEvery: 1,
    });
    const all = [...passages(40, '猫'), ...passages(30, '狗')];

    expect(await indexer.ensure(all, TARGET)).toEqual({ state: 'indexing', done: 0, total: 70 });
    await indexer.idle();
    expect(readdirSync(dir).sort()).toHaveLength(2);
    expect(await indexer.ensure(all, TARGET)).toEqual({ state: 'ready', total: 70 });

    const before = service.calls();
    const reopened = createKnowledgeIndexer({ ...TEST_FS, dir, fetch: service.fetchImpl });
    expect(await reopened.ensure(all, TARGET)).toEqual({ state: 'ready', total: 70 });
    expect(service.calls()).toBe(before);

    const found = await reopened.search('狗', TARGET, 3);
    expect(found.ok).toBe(true);
    if (found.ok) {
      const texts = found.hits.map((hit) => all.find((item) => item.key === hit.key)?.text ?? '');
      expect(texts.every((text) => text.includes('狗'))).toBe(true);
    }
  });

  it('笔记改了：旧段的向量丢掉，只算新段', async () => {
    const dir = tempDir();
    const service = fakeEmbeddingService();
    const indexer = createKnowledgeIndexer({ ...TEST_FS, dir, fetch: service.fetchImpl });
    const first = passages(5, '猫');
    await indexer.ensure(first, TARGET);
    await indexer.idle();
    const changed = [...first.slice(1), ...passages(1, '狗')];
    const sentBefore = service.sent.length;
    expect(await indexer.ensure(changed, TARGET)).toEqual({ state: 'indexing', done: 4, total: 5 });
    await indexer.idle();
    expect(service.sent.slice(sentBefore).flat()).toEqual([changed[4]!.text]);
    expect(await indexer.ensure(changed, TARGET)).toEqual({ state: 'ready', total: 5 });
  });

  it('中途失败：已算好的留着，下次问时报出原因并接着算', async () => {
    const dir = tempDir();
    const service = fakeEmbeddingService({ failOnCall: 2 });
    const indexer = createKnowledgeIndexer({ ...TEST_FS, dir, fetch: service.fetchImpl });
    const all = passages(40, '猫');
    await indexer.ensure(all, TARGET);
    await indexer.idle();
    const retry = await indexer.ensure(all, TARGET);
    expect(retry).toEqual({ state: 'failed', reason: '密钥不对或没有权限，去服务商那边核对密钥' });
    await indexer.idle();
    expect(await indexer.ensure(all, TARGET)).toEqual({ state: 'ready', total: 40 });
  });

  it('换了模型、算出来的长度对不上：旧的就地丢掉从头重算，不用人去翻文件夹删文件', async () => {
    const dir = tempDir();
    const all = passages(4, '猫');
    const first = createKnowledgeIndexer({
      ...TEST_FS,
      dir,
      fetch: fakeEmbeddingService({ width: 3 }).fetchImpl,
      saveEvery: 1,
    });
    await first.ensure(all, TARGET);
    await first.idle();

    const changed = [...all, ...passages(1, '狗')];
    const second = createKnowledgeIndexer({
      ...TEST_FS,
      dir,
      fetch: fakeEmbeddingService({ width: 5 }).fetchImpl,
      saveEvery: 1,
    });
    expect(await second.ensure(changed, TARGET)).toEqual({ state: 'indexing', done: 4, total: 5 });
    await second.idle();
    // 5 段全按新长度重算好了，没有留着不能用的旧数据
    expect(await second.ensure(changed, TARGET)).toEqual({ state: 'ready', total: 5 });
    expect(readdirSync(dir)).toHaveLength(2);
    const found = await second.search('狗', TARGET, 1);
    expect(found.ok).toBe(true);
    if (found.ok) expect(found.hits[0]?.key).toBe(changed[4]!.key);
  });

  it('服务商每次给的结果长度都不一样：说人话，说清模型不稳、换一个，不出现向量、嵌入、索引', async () => {
    const dir = tempDir();
    const seed = passages(40, '猫');
    const first = createKnowledgeIndexer({
      ...TEST_FS,
      dir,
      fetch: fakeEmbeddingService({ width: 3 }).fetchImpl,
      saveEvery: 1,
    });
    await first.ensure(seed, TARGET);
    await first.idle();

    const widths = [5, 3, 5];
    const changed = [...seed, ...passages(1, '狗')];
    const second = createKnowledgeIndexer({
      ...TEST_FS,
      dir,
      fetch: fakeEmbeddingService({ width: (call) => widths[call - 1] ?? 3 }).fetchImpl,
      saveEvery: 1,
    });
    expect(await second.ensure(changed, TARGET)).toEqual({
      state: 'indexing',
      done: 40,
      total: 41,
    });
    await second.idle();
    const retry = await second.ensure(changed, TARGET);
    // 丢掉重算后长度还对不上：已经停下了，说清这个模型结果不稳、换一个，不说「正在重新整理」。
    expect(retry).toEqual({
      state: 'failed',
      reason:
        '这个模型每次给的结果长短不一样，到设置的「模型服务」换一个「资料库按意思找用的模型」试试',
    });
    expect(String(retry['reason'])).not.toMatch(/向量|嵌入|索引/);
    expect(String(retry['reason'])).not.toContain('正在重新整理');
    await second.idle();
    expect(await second.ensure(changed, TARGET)).toEqual({ state: 'ready', total: 41 });
  });

  it('问的时候长度对不上：说清还在整理，不出现内部词', async () => {
    const dir = tempDir();
    const all = passages(3, '猫');
    const first = createKnowledgeIndexer({
      ...TEST_FS,
      dir,
      fetch: fakeEmbeddingService({ width: 3 }).fetchImpl,
    });
    await first.ensure(all, TARGET);
    await first.idle();

    const second = createKnowledgeIndexer({
      ...TEST_FS,
      dir,
      fetch: fakeEmbeddingService({ width: 5 }).fetchImpl,
    });
    const found = await second.search('猫', TARGET, 3);
    expect(found).toEqual({ ok: false, reason: '笔记还没按现在这个模型整理完，等整理完再问' });
    if (!found.ok) expect(found.reason).not.toMatch(/向量|嵌入|索引/);
  });
});

describe('两份排名合成一份', () => {
  it('两边都靠前的排最前，只在一边的按名次排后面', () => {
    const merged = mergeByRank(
      [
        ['甲', '乙', '丙'],
        ['乙', '丁', '甲'],
      ],
      (item) => item,
    );
    expect(merged.slice(0, 2)).toEqual(['乙', '甲']);
    expect(merged).toHaveLength(4);
  });
});
