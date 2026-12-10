import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { redact } from '@feng/redact';
import {
  EMBEDDING_BATCH_SIZE,
  embeddingFailure,
  embeddingRequest,
  embeddingsFrom,
} from '@feng/contracts';

/**
 * 「资料库」插件的按意思找：算向量、挑最接近的段落。
 * 向量文件放在基座经 ctx.fs 下发的目录里，本模块不直接碰 fs：
 * 读、写、���目录这些动作都由 deps 里注入的能力代做。
 */
/**
 * 没注入文件读写能力时的替身：一调用就报错说清缺哪一样能力。
 * 做成替身而不是当场抛错，是为了让「还没接上能力」和「能力报错」是两回事。
 */
function missingFs(name) {
  return () => {
    throw new Error(`资料库还没接上文件读写能力（${name}）：要读写的部分留到下一轮经 ctx.fs 走。`);
  };
}
function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
/** 带密钥的服务（记了服务编号）插件拿不到明文，请求要请外壳代发。 */
function keyedServiceId(target) {
  return typeof target?.serviceId === 'string' ? target.serviceId : '';
}
export function passageKey(text) {
  return createHash('sha1').update(text).digest('hex');
}
/** 换了服务地址或模型，向量就不通用了：按这两样分文件存。 */
function identityOf(target) {
  return createHash('sha1').update(`${target.baseUrl}\n${target.model}`).digest('hex').slice(0, 12);
}
function normalize(vector) {
  let sum = 0;
  for (const value of vector) sum += value * value;
  const length = Math.sqrt(sum) || 1;
  return Float32Array.from(vector, (value) => value / length);
}
/**
 * 一批段落算向量；失败给人话原因，不回显服务商原文。
 * 免密服务由插件自己发；带密钥的服务插件拿不到明文，改经 hostCall 请外壳补鉴权头代发。
 */
export async function embedTexts(target, texts, fetchImpl, timeoutMs = 30_000, hostCall = null) {
  const inputs = texts.map((text) => redact(text));
  const serviceId = keyedServiceId(target);
  if (serviceId !== '') {
    if (typeof hostCall !== 'function') {
      return { ok: false, reason: '按意思找要用带密钥的服务，外壳没接上代为请求' };
    }
    const outcome = await hostCall(serviceId, '/embeddings', {
      model: target.model,
      input: inputs,
      encoding_format: 'float',
    });
    if (!isRecord(outcome) || outcome.ok !== true) {
      return {
        ok: false,
        reason:
          '带密钥的服务要外壳代为请求，这次没成：' +
          (isRecord(outcome) && typeof outcome.reason === 'string' ? outcome.reason : '没回话'),
      };
    }
    const rows = embeddingsFrom(outcome.body, texts.length);
    if (rows === null) {
      return {
        ok: false,
        reason: '服务商返回的结果不对，到设置的「模型服务」换一个「资料库按意思找用的模型」试试',
      };
    }
    return { ok: true, vectors: rows.map(normalize) };
  }
  const request = embeddingRequest(target.baseUrl, target.apiKey, target.model, inputs);
  try {
    const response = await fetchImpl(request.url, {
      method: 'POST',
      headers: request.headers,
      body: request.body,
      signal: globalThis.AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return { ok: false, reason: embeddingFailure(response.status) };
    const rows = embeddingsFrom(await response.json(), texts.length);
    if (rows === null)
      return {
        ok: false,
        reason: '服务商返回的结果不对，到设置的「模型服务」换一个「资料库按意思找用的模型」试试',
      };
    return { ok: true, vectors: rows.map(normalize) };
  } catch {
    return { ok: false, reason: '连不上这个服务，检查网络或服务地址' };
  }
}
async function loadIndex(fs, dir, identity) {
  try {
    const meta = JSON.parse(await fs.readFile(join(dir, `按意思找-${identity}.json`), 'utf8'));
    const dims = typeof meta.dims === 'number' ? meta.dims : 0;
    const keys = Array.isArray(meta.keys) ? meta.keys.filter((key) => typeof key === 'string') : [];
    const raw = await fs.readFile(join(dir, `按意思找-${identity}.bin`));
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
async function saveIndex(fs, dir, identity, index) {
  await fs.mkdir(dir, { recursive: true });
  const all = new Float32Array(index.keys.length * index.dims);
  index.vectors.forEach((vector, row) => all.set(vector, row * index.dims));
  const bin = join(dir, `按意思找-${identity}.bin`);
  const meta = join(dir, `按意思找-${identity}.json`);
  await fs.writeFile(`${bin}.tmp`, Buffer.from(all.buffer));
  await fs.writeFile(`${meta}.tmp`, JSON.stringify({ dims: index.dims, keys: index.keys }));
  await fs.rename(`${bin}.tmp`, bin);
  await fs.rename(`${meta}.tmp`, meta);
}
export function createKnowledgeIndexer(deps) {
  const saveEvery = deps.saveEvery ?? 10;
  // 读写向量文件的能力由基座经 ctx.fs 下发；没给就用替身，一调用就报错说清缺哪一样。
  const fs = {
    readFile: deps.readFile ?? missingFs('readFile'),
    writeFile: deps.writeFile ?? missingFs('writeFile'),
    mkdir: deps.mkdir ?? missingFs('mkdir'),
    rename: deps.rename ?? missingFs('rename'),
  };
  const loaded = new Map();
  let running = null;
  let lastFailure = null;
  async function indexFor(identity) {
    const cached = loaded.get(identity);
    if (cached !== undefined) return cached;
    const index = await loadIndex(fs, deps.dir, identity);
    loaded.set(identity, index);
    return index;
  }
  async function run(job, identity, index, missing, passages, target) {
    let batches = 0;
    let queue = missing;
    let cursor = 0;
    let dropped = false;
    let failed = false;
    while (cursor < queue.length) {
      const batch = queue.slice(cursor, cursor + EMBEDDING_BATCH_SIZE);
      const result = await embedTexts(
        target,
        batch.map((item) => item.text),
        deps.fetch,
        undefined,
        deps.hostCall,
      );
      if (!result.ok) {
        lastFailure = { identity, reason: result.reason };
        // 一批都没算成就不落盘：目录可能已经没了，也没新向量可存。
        failed = true;
        break;
      }
      const dims = result.vectors[0]?.length ?? 0;
      if (index.dims !== 0 && dims !== index.dims) {
        // 换过模型，旧的对不上：自己丢掉从头算，不让人去资料文件夹里找文件删。
        // 丢掉重算后长度还对不上，说明这个模型每次给的结果长短不一样：此时已经停下、
        // 不会再自己整理好，不能说「正在重新整理」，要说清实情和下一步。
        if (dropped) {
          lastFailure = {
            identity,
            reason:
              '这个模型每次给的结果长短不一样，到设置的「模型服务」换一个「资料库按意思找用的模型」试试',
          };
          break;
        }
        dropped = true;
        index.dims = 0;
        index.keys = [];
        index.vectors = [];
        await saveIndex(fs, deps.dir, identity, index);
        queue = passages;
        cursor = 0;
        job.done = 0;
        job.total = passages.length;
        continue;
      }
      index.dims = dims;
      batch.forEach((item, offset) => {
        index.keys.push(item.key);
        index.vectors.push(result.vectors[offset]);
      });
      job.done += batch.length;
      batches += 1;
      if (batches % saveEvery === 0) await saveIndex(fs, deps.dir, identity, index);
      cursor += EMBEDDING_BATCH_SIZE;
    }
    if (!failed) await saveIndex(fs, deps.dir, identity, index);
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
      const missing = [];
      for (const item of passages) {
        if (have.has(item.key)) continue;
        have.add(item.key);
        missing.push(item);
      }
      if (missing.length === 0) {
        if (keep.includes(false)) await saveIndex(fs, deps.dir, identity, index);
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
      job.promise = run(job, identity, index, missing, passages, target).finally(() => {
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
      const result = await embedTexts(target, [question], deps.fetch, undefined, deps.hostCall);
      if (!result.ok) return result;
      const query = result.vectors[0];
      if (query.length !== index.dims)
        return { ok: false, reason: '笔记还没按现在这个模型整理完，等整理完再问' };
      const hits = index.vectors.map((vector, row) => {
        let score = 0;
        for (let i = 0; i < query.length; i += 1) score += query[i] * vector[i];
        return { key: index.keys[row], score };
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
export function mergeByRank(lists, keyOf, k = 60) {
  const scores = new Map();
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
