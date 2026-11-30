import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { redact } from '@feng/redact';
import {
  EMBEDDING_BATCH_SIZE,
  embeddingFailure,
  embeddingRequest,
  embeddingsFrom,
} from '@feng/contracts';

/**
 * 知识问答的按意思找：每段笔记交给用户自己接的嵌入模型算一串数字（向量），存在本机缓存；
 * 问的时候把问题也算一串，挑最接近的几段。笔记原件不动，向量文件删了能重算。
 * 发出去之前先打码，笔记里写着的密钥、令牌不会跟着段落发给服务商。
 */

export interface EmbeddingTarget {
  readonly baseUrl: string;
  readonly model: string;
  readonly apiKey: string;
}

export interface IndexPassage {
  /** 段落正文的摘要，正文不变向量就不重算。 */
  readonly key: string;
  readonly text: string;
}

export type SemanticStatus =
  | { readonly state: 'off' }
  | { readonly state: 'ready'; readonly total: number }
  | { readonly state: 'indexing'; readonly done: number; readonly total: number }
  | { readonly state: 'failed'; readonly reason: string };

export function passageKey(text: string): string {
  return createHash('sha1').update(text).digest('hex');
}

/** 换了服务地址或模型，向量就不通用了：按这两样分文件存。 */
function identityOf(target: EmbeddingTarget): string {
  return createHash('sha1').update(`${target.baseUrl}\n${target.model}`).digest('hex').slice(0, 12);
}

function normalize(vector: readonly number[]): Float32Array {
  let sum = 0;
  for (const value of vector) sum += value * value;
  const length = Math.sqrt(sum) || 1;
  return Float32Array.from(vector, (value) => value / length);
}

/** 一批段落算向量；失败给人话原因，不回显服务商原文。 */
export async function embedTexts(
  target: EmbeddingTarget,
  texts: readonly string[],
  fetchImpl: typeof fetch,
  timeoutMs = 30_000,
): Promise<
  | { readonly ok: true; readonly vectors: Float32Array[] }
  | { readonly ok: false; readonly reason: string }
> {
  const request = embeddingRequest(
    target.baseUrl,
    target.apiKey,
    target.model,
    texts.map((text) => redact(text)),
  );
  try {
    const response = await fetchImpl(request.url, {
      method: 'POST',
      headers: request.headers,
      body: request.body,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return { ok: false, reason: embeddingFailure(response.status) };
    const rows = embeddingsFrom((await response.json()) as unknown, texts.length);
    if (rows === null)
      return { ok: false, reason: '服务商回来的向量条数或格式不对，换一个嵌入模型试试' };
    return { ok: true, vectors: rows.map(normalize) };
  } catch {
    return { ok: false, reason: '连不上这个服务，检查网络或服务地址' };
  }
}

interface StoredIndex {
  dims: number;
  keys: string[];
  vectors: Float32Array[];
}

async function loadIndex(dir: string, identity: string): Promise<StoredIndex> {
  try {
    const meta = JSON.parse(await readFile(join(dir, `按意思找-${identity}.json`), 'utf8')) as {
      dims?: unknown;
      keys?: unknown;
    };
    const dims = typeof meta.dims === 'number' ? meta.dims : 0;
    const keys = Array.isArray(meta.keys)
      ? meta.keys.filter((key): key is string => typeof key === 'string')
      : [];
    const raw = await readFile(join(dir, `按意思找-${identity}.bin`));
    const all = new Float32Array(raw.buffer, raw.byteOffset, Math.floor(raw.byteLength / 4));
    if (dims <= 0 || all.length !== keys.length * dims) return { dims: 0, keys: [], vectors: [] };
    return {
      dims,
      keys,
      vectors: keys.map((_, index) => all.slice(index * dims, (index + 1) * dims)),
    };
  } catch {
    return { dims: 0, keys: [], vectors: [] };
  }
}

/** 先写临时文件再改名，写到一半断电也不会留下半份索引。 */
async function saveIndex(dir: string, identity: string, index: StoredIndex): Promise<void> {
  await mkdir(dir, { recursive: true });
  const all = new Float32Array(index.keys.length * index.dims);
  index.vectors.forEach((vector, row) => all.set(vector, row * index.dims));
  const bin = join(dir, `按意思找-${identity}.bin`);
  const meta = join(dir, `按意思找-${identity}.json`);
  await writeFile(`${bin}.tmp`, Buffer.from(all.buffer));
  await writeFile(`${meta}.tmp`, JSON.stringify({ dims: index.dims, keys: index.keys }));
  await rename(`${bin}.tmp`, bin);
  await rename(`${meta}.tmp`, meta);
}

export interface KnowledgeIndexerDeps {
  /** 向量文件放哪：数据\缓存\知识索引。 */
  readonly dir: string;
  readonly fetch: typeof fetch;
  /** 每算完几批落一次盘，中途关掉下次接着算。 */
  readonly saveEvery?: number;
}

export interface KnowledgeIndexer {
  /** 段落有没算过的就在后台接着算；立刻返回现在的状态，不等它算完。 */
  ensure(passages: readonly IndexPassage[], target: EmbeddingTarget): Promise<SemanticStatus>;
  /** 用已经算好的那些向量挑最接近的几段；还在算的时候也能用上已经算完的部分。 */
  search(
    question: string,
    target: EmbeddingTarget,
    limit: number,
  ): Promise<
    | { readonly ok: true; readonly hits: { key: string; score: number }[] }
    | { readonly ok: false; readonly reason: string }
  >;
  /** 测试用：等后台那一轮算完。 */
  idle(): Promise<void>;
}

export function createKnowledgeIndexer(deps: KnowledgeIndexerDeps): KnowledgeIndexer {
  const saveEvery = deps.saveEvery ?? 10;
  const loaded = new Map<string, StoredIndex>();
  let running: { identity: string; done: number; total: number; promise: Promise<void> } | null =
    null;
  let lastFailure: { identity: string; reason: string } | null = null;

  async function indexFor(identity: string): Promise<StoredIndex> {
    const cached = loaded.get(identity);
    if (cached !== undefined) return cached;
    const index = await loadIndex(deps.dir, identity);
    loaded.set(identity, index);
    return index;
  }

  async function run(
    job: { done: number },
    identity: string,
    index: StoredIndex,
    missing: IndexPassage[],
    target: EmbeddingTarget,
  ) {
    let batches = 0;
    for (let start = 0; start < missing.length; start += EMBEDDING_BATCH_SIZE) {
      const batch = missing.slice(start, start + EMBEDDING_BATCH_SIZE);
      const result = await embedTexts(
        target,
        batch.map((item) => item.text),
        deps.fetch,
      );
      if (!result.ok) {
        lastFailure = { identity, reason: result.reason };
        break;
      }
      const dims = result.vectors[0]?.length ?? 0;
      if (index.dims !== 0 && dims !== index.dims) {
        lastFailure = {
          identity,
          reason: '这个模型给的向量长度变了，删掉知识索引里的按意思找文件后重算',
        };
        break;
      }
      index.dims = dims;
      batch.forEach((item, offset) => {
        index.keys.push(item.key);
        index.vectors.push(result.vectors[offset]!);
      });
      job.done += batch.length;
      batches += 1;
      if (batches % saveEvery === 0) await saveIndex(deps.dir, identity, index);
    }
    await saveIndex(deps.dir, identity, index);
  }

  return {
    async ensure(passages, target) {
      const identity = identityOf(target);
      if (running !== null && running.identity === identity) {
        return { state: 'indexing', done: running.done, total: running.total };
      }
      const index = await indexFor(identity);
      const wanted = new Set(passages.map((item) => item.key));
      // 笔记删了、改了的段落，旧向量就地丢掉，不留着占地方。
      const keep = index.keys.map((key) => wanted.has(key));
      if (keep.includes(false)) {
        index.vectors = index.vectors.filter((_, row) => keep[row]);
        index.keys = index.keys.filter((_, row) => keep[row]);
      }
      const have = new Set(index.keys);
      const missing: IndexPassage[] = [];
      for (const item of passages) {
        if (have.has(item.key)) continue;
        have.add(item.key);
        missing.push(item);
      }
      if (missing.length === 0) {
        if (keep.includes(false)) await saveIndex(deps.dir, identity, index);
        if (lastFailure?.identity === identity) lastFailure = null;
        return { state: 'ready', total: index.keys.length };
      }
      // 上一轮失败过：这次是用户又问了一句，再试一轮，失败原因照实报出去。
      const previous = lastFailure?.identity === identity ? lastFailure.reason : null;
      lastFailure = null;
      const job = {
        identity,
        done: index.keys.length,
        total: index.keys.length + missing.length,
        promise: Promise.resolve(),
      };
      running = job;
      job.promise = run(job, identity, index, missing, target).finally(() => {
        if (running === job) running = null;
      });
      return previous === null
        ? { state: 'indexing', done: job.done, total: job.total }
        : { state: 'failed', reason: previous };
    },
    async search(question, target, limit) {
      const identity = identityOf(target);
      const index = await indexFor(identity);
      if (index.keys.length === 0) return { ok: true, hits: [] };
      const result = await embedTexts(target, [question], deps.fetch);
      if (!result.ok) return result;
      const query = result.vectors[0]!;
      if (query.length !== index.dims)
        return { ok: false, reason: '问题和笔记用的不是同一个模型算的，等它重算完再问' };
      const hits = index.vectors.map((vector, row) => {
        let score = 0;
        for (let i = 0; i < query.length; i += 1) score += query[i]! * vector[i]!;
        return { key: index.keys[row]!, score };
      });
      return {
        ok: true,
        hits: hits.sort((left, right) => right.score - left.score).slice(0, limit),
      };
    },
    async idle() {
      await running?.promise;
    },
  };
}

/**
 * 按词找和按意思找各一份排名，合成一份：两边都排得靠前的放最前面（倒数排名相加，k 取 60）。
 * 同一段在两份里只留第一次出现的那个对象。
 */
export function mergeByRank<T>(
  lists: readonly (readonly T[])[],
  keyOf: (item: T) => string,
  k = 60,
): T[] {
  const scores = new Map<string, { item: T; score: number; first: number }>();
  let order = 0;
  for (const list of lists) {
    list.forEach((item, rank) => {
      const key = keyOf(item);
      const current = scores.get(key);
      const add = 1 / (k + rank + 1);
      if (current === undefined) scores.set(key, { item, score: add, first: order++ });
      else current.score += add;
    });
  }
  return [...scores.values()]
    .sort((left, right) => right.score - left.score || left.first - right.first)
    .map((entry) => entry.item);
}
