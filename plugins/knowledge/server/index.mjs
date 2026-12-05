/**
 * 「资料库」插件入口：第 2 轮接上插件服务适配层。
 * 搜索、向量、MCP 答复组装的实现在同目录 .mjs 里；这里从 ctx 取设置、密钥、
 * 模型服务，文件读写一律接 ctx.fs()，把第 1 轮搬进来的纯逻辑接成外壳可调用的 service。
 * 卸载时释放扫描缓存、索引定时器与在途请求。
 */
import { Buffer } from 'node:buffer';
import { join, resolve, isAbsolute } from 'node:path';
import { TextDecoder, TextEncoder } from 'node:util';
import {
  askHost,
  BUTLER_SECRET_SERVICE,
  KNOWLEDGE_EMBEDDING_SETTING_KEY,
  MODEL_SERVICES_SETTING_KEY,
  parseModelServices,
  resolveModelChoice,
} from '@feng/contracts';
import {
  scanKnowledgeGraph,
  recommendRelatedNotes,
  knowledgePassages,
  searchPassages,
  searchImages,
  createKnowledgeFileValidator,
} from './knowledge-search.mjs';
import { passageKey, createKnowledgeIndexer, mergeByRank } from './knowledge-embeddings.mjs';
import { handleKnowledgeMcp } from './knowledge-mcp.mjs';
import { KNOWLEDGE_COMMAND_EVENT, handleKnowledgeCommand } from './commands.mjs';

/** 扫描图留 30 秒：笔记改了，最多半分钟后资料库和各家 AI 就查得到新的。 */
const KNOWLEDGE_GRAPH_TTL_MS = 30_000;
/** 缓存清理定时器的间隔，和扫描图 TTL 对齐。 */
const KNOWLEDGE_CACHE_SWEEP_MS = 30_000;
const SEARCH_DEFAULT = 5;

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function textOf(values, key) {
  const value = values?.[key];
  return typeof value === 'string' ? value : '';
}

/**
 * 看图片交给外壳代办：插件进程碰不到 Electron 的原生图片解码，
 * 走 askHost 把文件字节以 base64 送给本体，回宽高、主色、风格和缩略图。
 * 单测经 resources.askHost 注入假代办；真实运行用契约里的 askHost 走 host/request。
 * 读不到分析就按「没分析出来」降级，图片照样列出，不报整批失败。
 */
function hostImageAnalyzer(ctx, resources) {
  const hostAsk =
    isRecord(resources) && typeof resources.askHost === 'function'
      ? resources.askHost
      : (op, args) => askHost(ctx, op, args);
  return async (bytes) => {
    try {
      const base64 = Buffer.from(bytes).toString('base64');
      const result = await hostAsk('analyzeImage', { data: base64 });
      return isRecord(result) ? result : null;
    } catch {
      return null;
    }
  };
}

/**
 * 把 ctx.fs() 下发的受限 ScopedFs 适配成第 1 轮纯逻辑需要的 fs/promises 风格接口。
 * ScopedFs 只给 list / readText / size / modifiedAt / mkdir / rename / realpath，
 * 没有 readdir / readFile / stat，所以目录类型用 size 试探，文本用 readText 读回字节。
 */
function adaptFs(scopedFs) {
  const encoder = new TextEncoder();
  return {
    async readdir(directory) {
      const names = await scopedFs.list(directory);
      const entries = [];
      for (const name of names) {
        const full = join(directory, name);
        // ScopedFs.size 对目录、链接抛错，对普通文件返回字节数：用它区分目录和文件。
        let isDirectory = false;
        try {
          await scopedFs.size(full);
        } catch {
          isDirectory = true;
        }
        entries.push({
          name,
          isDirectory: () => isDirectory,
          isFile: () => !isDirectory,
          // ScopedFs 不暴露链接信息；链接在 size 试探时按目录处理，realpath 越界后会被跳过。
          isSymbolicLink: () => false,
        });
      }
      return entries;
    },
    async readFile(path) {
      return encoder.encode(await scopedFs.readText(path));
    },
    realpath: (path) => scopedFs.realpath(path),
    async stat(path) {
      const size = await scopedFs.size(path);
      const mtimeMs = await scopedFs.modifiedAt(path).catch(() => 0);
      return { size, mtimeMs };
    },
    writeFile: (path, data) => scopedFs.writeText(path, new TextDecoder().decode(data)),
    mkdir: (path) => scopedFs.mkdir(path),
    rename: (from, to) => scopedFs.rename(from, to),
  };
}

export default function apply(ctx, resources) {
  let disposed = false;

  /** 开一个作用域文件能力；ctx.fs 缺失时当场说清，不偷偷读本机文件。 */
  function openFs(scope) {
    if (typeof ctx?.fs !== 'function') {
      throw new Error('ctx.fs 不可用，资料库读不了文件');
    }
    return ctx.fs(scope);
  }

  /** 从 ctx 取设置服务；单元测试可经 resources.settingsService 注入假服务。 */
  function resolveSettingsService() {
    const fromCtx = ctx?.['settings:service'];
    const injected = resources?.settingsService;
    return isRecord(injected) ? injected : isRecord(fromCtx) ? fromCtx : null;
  }

  /** 从 ctx 取管家密钥服务。 */
  function resolveSecretService() {
    const fromCtx = ctx?.[BUTLER_SECRET_SERVICE];
    const injected = resources?.secretService ?? resources?.butlerSecretService;
    return isRecord(injected) ? injected : isRecord(fromCtx) ? fromCtx : null;
  }

  /** 从 ctx 取模型服务；按意思找要先接上它，缺了就只按词找。 */
  function resolveModelService() {
    return isRecord(ctx?.['model-services:service']) ? ctx['model-services:service'] : null;
  }

  const modelService = resolveModelService();

  async function getSettings() {
    const service = resolveSettingsService();
    if (!isRecord(service) || typeof service.all !== 'function') {
      throw new Error('设置服务不可用');
    }
    const view = await service.all();
    return { values: isRecord(view) && isRecord(view.values) ? view.values : {} };
  }

  async function revealSecret(secretRef) {
    const service = resolveSecretService();
    if (!isRecord(service) || typeof service.reveal !== 'function') {
      throw new Error('管家密钥服务不可用');
    }
    return service.reveal({ secretRef });
  }

  // 向量文件落在插件数据目录：经 ctx.fs() 默认可写作用域，不直接碰 fs。
  const vectorDir =
    typeof resources?.dataDir === 'string' && resources.dataDir !== ''
      ? join(resources.dataDir, '知识索引')
      : '';
  const vectorFs = vectorDir === '' ? null : adaptFs(openFs());
  const knowledgeIndexer =
    vectorFs === null
      ? null
      : createKnowledgeIndexer({
          dir: vectorDir,
          fetch: globalThis.fetch,
          readFile: vectorFs.readFile,
          writeFile: vectorFs.writeFile,
          mkdir: vectorFs.mkdir,
          rename: vectorFs.rename,
        });

  /** 扫描图缓存：同一份目录 30 秒内只扫一次。 */
  let graphCache = null;
  /** 同一张扫描图只算一次段落摘要，供按意思找建索引用。 */
  let passageKeysCache = new WeakMap();
  /** 在途搜索请求：卸载后不再写缓存。 */
  const inFlight = new Set();

  function knowledgeFsFor(directory) {
    return adaptFs(openFs({ readonlyAllow: [directory] }));
  }

  async function getKnowledgeGraph(directory) {
    const normalized = resolve(directory);
    if (
      !disposed &&
      graphCache !== null &&
      graphCache.directory === normalized &&
      Date.now() - graphCache.at < KNOWLEDGE_GRAPH_TTL_MS
    ) {
      return graphCache.graph;
    }
    const graph = await scanKnowledgeGraph(directory, knowledgeFsFor(directory));
    if (!disposed) {
      graphCache = { directory: normalized, graph, at: Date.now() };
    }
    return graph;
  }

  /** 用户在模型服务里选的嵌入模型：只认 OpenAI 兼容服务；没选、选的不能用都当只按词找。 */
  async function semanticPassages(question, graph, values) {
    if (knowledgeIndexer === null || modelService === null) {
      return { passages: [], status: { state: 'off' } };
    }
    const { services } = parseModelServices(values[MODEL_SERVICES_SETTING_KEY]);
    const chosen = resolveModelChoice(services, values[KNOWLEDGE_EMBEDDING_SETTING_KEY]);
    if (chosen?.service.type !== 'openai-compatible') {
      return { passages: [], status: { state: 'off' } };
    }
    const revealed = await revealSecret(chosen.service.secretRef);
    if (!revealed.ok) {
      return {
        passages: [],
        status: {
          state: 'failed',
          reason: '这个服务的密钥没保存好，到设置的「模型服务」里重新保存一次',
        },
      };
    }
    const target = {
      baseUrl: chosen.service.baseUrl,
      model: chosen.model,
      apiKey: revealed.plaintext,
    };
    let keyed = passageKeysCache.get(graph);
    if (keyed === undefined) {
      const byKey = new Map();
      const items = knowledgePassages(graph).map((passage) => {
        const key = passageKey(passage.text);
        if (!byKey.has(key)) byKey.set(key, passage);
        return { key, text: passage.text };
      });
      keyed = { items, byKey };
      passageKeysCache.set(graph, keyed);
    }
    const status = await knowledgeIndexer.ensure(keyed.items, target);
    const found = await knowledgeIndexer.search(question, target, 20);
    if (!found.ok) return { passages: [], status: { state: 'failed', reason: found.reason } };
    const passages = found.hits.flatMap((hit) => {
      const passage = keyed.byKey.get(hit.key);
      return passage === undefined ? [] : [{ ...passage, score: hit.score, matched: [] }];
    });
    return { passages, status };
  }

  /** 按词找和按意思找各取 20 条，合成一份排名再截到要的条数；按意思找没接或出错就只剩按词找。 */
  async function findPassages(directory, question, values, limit) {
    const graph = await getKnowledgeGraph(directory);
    const keyword = searchPassages(question, { graph, limit: 20 });
    const semantic = await semanticPassages(question, graph, values);
    const passages = mergeByRank(
      [keyword, semantic.passages],
      (passage) => `${passage.path}:${passage.startLine}`,
    ).slice(0, limit);
    return { passages, semantic: semantic.status };
  }

  /** 记一笔在途请求：卸载后只标记，不再写缓存。 */
  async function tracked(run) {
    const token = {};
    inFlight.add(token);
    try {
      return await run();
    } finally {
      inFlight.delete(token);
    }
  }

  async function search(directory, question, limit = SEARCH_DEFAULT) {
    return tracked(async () => {
      const { values } = await getSettings();
      return findPassages(directory, question, values, limit);
    });
  }

  async function passages(directory, question, limit = SEARCH_DEFAULT) {
    return tracked(async () => {
      const { values } = await getSettings();
      return findPassages(directory, question, values, limit);
    });
  }

  async function recommend(path, options = {}) {
    return tracked(async () => {
      const { values } = await getSettings();
      const directory =
        typeof options.directory === 'string' && options.directory !== ''
          ? options.directory
          : textOf(values, 'knowledge.directory');
      const graph = await getKnowledgeGraph(directory);
      return recommendRelatedNotes(path, {
        directory,
        graph,
        realpath: knowledgeFsFor(directory).realpath,
        ...(options.limit === undefined ? {} : { limit: options.limit }),
      });
    });
  }

  async function graph(directory) {
    return tracked(() => getKnowledgeGraph(directory));
  }

  /** 搜图与设计稿：分析器由调用方注入，插件不碰 Electron 原生图片能力。 */
  async function images(directory, query, color, style, options = {}) {
    return tracked(async () => {
      const analyze = options.analyze;
      if (typeof analyze !== 'function') {
        throw new Error('searchImages 需要注入 analyze');
      }
      return searchImages(directory, query, color, style, {
        ...knowledgeFsFor(directory),
        analyze,
        ...(options.index === undefined ? {} : { index: options.index }),
      });
    });
  }

  /** 各家 AI 经任务那条线查知识库：搜索笔记、读原文，只读设置里的知识目录。 */
  function mcp(command) {
    return handleKnowledgeMcp(command, {
      directory: async () => {
        const { values } = await getSettings();
        const value = values['knowledge.directory'];
        return typeof value === 'string' && isAbsolute(value) ? value : null;
      },
      graph: getKnowledgeGraph,
      search: async (directory, question, limit) =>
        findPassages(directory, question, (await getSettings()).values, limit),
      validate: (directory, node) =>
        createKnowledgeFileValidator({
          directory: () => directory,
          indexed: () => new Set([node]),
        })(node),
      readFile: async (path) => {
        const { values } = await getSettings();
        return openFs({ readonlyAllow: [textOf(values, 'knowledge.directory')] }).readText(path);
      },
      platform: process.platform,
    });
  }

  const service = { search, passages, recommend, graph, images, mcp };
  const analyzeImage = hostImageAnalyzer(ctx, resources);

  const stopProvide =
    isRecord(resources) && typeof resources.provide === 'function'
      ? resources.provide('service', service)
      : null;

  // 命令事件只做校验和转交，数据仍走上面的 service。
  const stopCommand =
    typeof ctx?.on === 'function'
      ? ctx.on(KNOWLEDGE_COMMAND_EVENT, (payload) =>
          handleKnowledgeCommand(ctx, service, payload, {
            getSettings,
            platform: process.platform,
            analyze: analyzeImage,
          }),
        )
      : null;

  // 定期清理过期的扫描图缓存，卸载时一并清掉。
  const cacheTimer = globalThis.setInterval(() => {
    if (disposed) return;
    if (graphCache !== null && Date.now() - graphCache.at >= KNOWLEDGE_GRAPH_TTL_MS) {
      graphCache = null;
    }
  }, KNOWLEDGE_CACHE_SWEEP_MS);

  return () => {
    if (disposed) return;
    disposed = true;
    globalThis.clearInterval(cacheTimer);
    graphCache = null;
    passageKeysCache = new WeakMap();
    for (const token of inFlight) {
      // 在途请求只标记不再写缓存，不强行中断，免得半途丢下未完成的向量请求。
      void token;
    }
    inFlight.clear();
    if (typeof stopCommand === 'function') stopCommand();
    if (isRecord(stopProvide) && typeof stopProvide.dispose === 'function') {
      stopProvide.dispose();
    }
  };
}
