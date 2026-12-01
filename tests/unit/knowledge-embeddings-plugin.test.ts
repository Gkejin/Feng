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
    ) => Promise<{ ok: boolean; hits: { key: string }[] }>;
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
/** 假服务：按「猫」「狗」两个字出现的次数给三维向量，意思近的段落向量就近。 */
function fakeEmbeddingService(options: { failOnCall?: number } = {}) {
  const sent: string[][] = [];
  let calls = 0;
  const fetchImpl = ((url: string, init: RequestInit) => {
    calls += 1;
    expect(url).toBe('https://embed.example.com/v1/embeddings');
    const body = JSON.parse(typeof init.body === 'string' ? init.body : '{}') as {
      model: string;
      input: string[];
    };
    sent.push(body.input);
    if (options.failOnCall === calls) return Promise.resolve(new Response('{}', { status: 401 }));
    const data = body.input.map((text, index) => ({
      index,
      embedding: [
        [...text].filter((c) => c === '猫').length,
        [...text].filter((c) => c === '狗').length,
        1,
      ],
    }));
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
