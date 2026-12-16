/**
 * 「资料库」插件入口：第 2 轮接上插件服务适配层。
 * 搜索、向量、MCP 答复组装的实现在同目录 .mjs 里；这里从 ctx 取设置、模型服务，
 * 文件读写一律接 ctx.fs()，把第 1 轮搬进来的纯逻辑接成外壳可调用的 service。
 * 带密钥的模型服务插件拿不到明文，请求一律请外壳代发（host:modelServicesCall）。
 * 卸载时释放扫描缓存、索引定时器与在途请求。
 */
import { Buffer } from 'node:buffer';
import { join, dirname, relative, resolve, isAbsolute, basename, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  askHost,
  FENG_MODEL_SETTING_KEY,
  KNOWLEDGE_CHAT_REUSE_FENG,
  KNOWLEDGE_CHAT_SETTING_KEY,
  knowledgeChatChoiceOf,
  KNOWLEDGE_EMBEDDING_SETTING_KEY,
  MODEL_SERVICES_SETTING_KEY,
  normalizeBaseUrl,
  parseModelServices,
  resolveModelChoice,
} from '@feng/contracts';
import { redact } from '@feng/redact';
import {
  scanKnowledgeGraph,
  refreshKnowledgeGraph,
  knowledgeDirAnchorsOf,
  userDirOf,
  knowledgeFilterFields,
  recommendRelatedNotes,
  knowledgePassages,
  passageMatchedTerms,
  searchPassages,
  searchImages,
  createKnowledgeFileValidator,
} from './knowledge-search.mjs';
import { passageKey, createKnowledgeIndexer, mergeByRank } from './knowledge-embeddings.mjs';
import { handleKnowledgeMcp } from './knowledge-mcp.mjs';
import { KNOWLEDGE_COMMAND_EVENT, handleKnowledgeCommand } from './commands.mjs';
import {
  LITERAL_HIT_THRESHOLD,
  MODE_CHAT,
  MODE_CHAT_VECTOR,
  MODE_LITERAL,
  MODE_VECTOR,
  answerQuestion,
  expandQuery,
  rerankPassages,
  resolveChatTarget,
} from './knowledge-chat.mjs';

/** 扫描图留 30 秒：笔记改了，最多半分钟后资料库和各家 AI 就查得到新的。 */
const KNOWLEDGE_GRAPH_TTL_MS = 30_000;
/** 缓存清理定时器的间隔，和扫描图 TTL 对齐。 */
const KNOWLEDGE_CACHE_SWEEP_MS = 30_000;
/** 搜索前按需建字面索引的最短间隔：笔记新加、改过、删掉，最多一分钟就反映到索引搜索结果里。 */
const KNOWLEDGE_INDEX_REFRESH_MS = 60_000;
const SEARCH_DEFAULT = 5;
/**
 * 合并后给「只有按意思找到、字面没命中」的段留几个名额：每 5 段至少留 1 段（10 段就留 2 段）。
 * 倒数排名合并时两路都中的段会把名额占满，字面命中一多，只写「西红柿」的那段就永远挤不进来。
 */
const SEMANTIC_ONLY_QUOTA = 5;
/**
 * 按意思找一路的候选数（按词那路照旧 20）：字面命中多时两路都中的段会占满按意思的前 20，
 * 只靠按意思找到的段（如只写「西红柿」的那篇）排在 20 名开外，留位也轮不到它，放宽到 50。
 */
const SEMANTIC_CANDIDATES = 50;
/** 搜索日志单文件上限：超过就轮转成 调用.1.jsonl，只留一份旧的。 */
const KNOWLEDGE_LOG_MAX_BYTES = 5 * 1024 * 1024;
/** 日志写失败时发一条提醒，经事件送给界面；不拖累搜索结果。 */
const KNOWLEDGE_LOG_ERROR_EVENT = 'knowledge/log-error';
/** 知识库主力对话模型一次请求最多等这么久；超时就退回字面结果。 */
const KNOWLEDGE_CHAT_TIMEOUT_MS = 30_000;
/** 搜索等在途建库的上限：等不到照读老库，在途那次继续在后台跑，不拖住搜索。 */
const KNOWLEDGE_INDEX_WAIT_MS = 10_000;
/** 在途建库的最长寿命：超过这么久还没落地就放掉，下次搜索重新建。 */
const KNOWLEDGE_INDEX_STALE_MS = 5 * 60_000;
/** 字面检索（SQLite 索引库）一步最多等这么久。 */
const KNOWLEDGE_LITERAL_WAIT_MS = 15_000;
/** 取对话模型一步最多等这么久。 */
const KNOWLEDGE_CHAT_TARGET_WAIT_MS = 5_000;
/** 一轮仓库位置推断的总时限：任务视图、逐个候选目录、写日志全算在里面，到点就当这轮推不出来。 */
const KNOWLEDGE_REPO_INFER_TIMEOUT_MS = 5_000;
/** 整次搜索的封顶时长：每一步的时限按剩余预算收紧，预算用完就不再等。 */
const KNOWLEDGE_SEARCH_BUDGET_MS = 60_000;
/** 扩词后送去挑段的最大候选段数。 */
const KNOWLEDGE_RERANK_CANDIDATES = 12;
/** apps/知识库 的仓库根：优先读 FENG_REPO_ROOT，未设时回落到源码位置（仅开发期找默认范围配置用）。 */
const KNOWLEDGE_BASE_ROOT =
  process.env['FENG_REPO_ROOT'] ?? fileURLToPath(new URL('../../../', import.meta.url));
/** 风的源码仓库位置：有值且目录在时，docs/代码结构、docs/机制、docs/测试状态 按它收进索引。 */
const KNOWLEDGE_REPO_ROOT_SETTING_KEY = 'knowledge.repoRoot';
/** 任务中心服务名：和派活读的是同一个全名，借基座 reflect 取，清单里声明为可选。 */
const CENTER_SERVICE = 'task-board:center';
/** 文档目录的名字：判「这个仓库是不是风的仓库」就认这三份里的第一份。 */
const CODE_DOCS_SUBDIR = join('docs', '代码结构');
/**
 * 索引库放在数据文件夹的「缓存/知识库」，和命令行按 FENG_DATA_DIR 算同一处。
 * 打包后没设 FENG_DATA_DIR 时按插件数据目录往上三层（设置/插件数据/knowledge）倒推数据文件夹；
 * 都没给才退回开发时仓库里的「运行数据」，不再把索引写进安装目录。
 */
function knowledgeIndexFileOf(resources) {
  const fromEnv =
    typeof process.env['FENG_DATA_DIR'] === 'string' ? process.env['FENG_DATA_DIR'].trim() : '';
  if (fromEnv !== '') return join(resolve(fromEnv), '缓存', '知识库', 'knowledge.sqlite');
  const pluginDataDir = typeof resources?.dataDir === 'string' ? resources.dataDir.trim() : '';
  if (pluginDataDir !== '') {
    return join(resolve(pluginDataDir, '..', '..', '..'), '缓存', '知识库', 'knowledge.sqlite');
  }
  return join(KNOWLEDGE_BASE_ROOT, '运行数据', '缓存', '知识库', 'knowledge.sqlite');
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * 把数据文件夹第一层「知识日志」并进插件数据目录的同一份，并完删旧文件、空目录。
 * 只动调用.jsonl 和仓库推断.jsonl 两份；旧目录里还有别的东西就留着，不删。
 * 读旧写新都失败时保留旧文件，宁可多留一份也不丢日志。
 */
export async function migrateKnowledgeLogs(fs, oldDir, newDir) {
  if (oldDir === '' || newDir === '' || oldDir === newDir) return;
  let names;
  try {
    names = await fs.list(oldDir);
  } catch {
    return;
  }
  let 动过 = false;
  for (const name of ['调用.jsonl', '仓库推断.jsonl']) {
    if (!names.includes(name)) continue;
    const oldFile = join(oldDir, name);
    const newFile = join(newDir, name);
    let oldText;
    try {
      oldText = await fs.readText(oldFile);
    } catch {
      continue;
    }
    let newText = '';
    try {
      newText = await fs.readText(newFile);
    } catch {
      // 新位置还没这份文件，照旧只并旧的那些行。
    }
    const lines = [];
    for (const [source, text] of [
      [0, oldText],
      [1, newText],
    ]) {
      for (const raw of text.split('\n')) {
        const line = raw.trim();
        if (line === '') continue;
        let at = '';
        try {
          const parsed = JSON.parse(line);
          if (isRecord(parsed) && typeof parsed['at'] === 'string') at = parsed['at'];
        } catch {
          // 坏行照原样留着，时间排到最后，排查时还能看到。
        }
        lines.push({ line, at, source });
      }
    }
    lines.sort((left, right) => {
      if (left.at === right.at) return left.source - right.source;
      if (left.at === '') return 1;
      if (right.at === '') return -1;
      return left.at.localeCompare(right.at);
    });
    try {
      await fs.mkdir(newDir);
      await fs.writeText(newFile, `${lines.map((item) => item.line).join('\n')}\n`);
    } catch {
      continue;
    }
    try {
      await fs.remove(oldFile, { recursive: false, force: true });
      动过 = true;
    } catch {
      // 删不掉就留着，下次启动再并一次；新文件已经写全。
    }
  }
  if (!动过) return;
  try {
    // 先确认空了再删：还有别的文件就原样留着，不碰别的。
    const rest = await fs.list(oldDir);
    if (rest.length === 0) await fs.remove(oldDir, { recursive: true, force: true });
  } catch {
    // 目录里还有别的东西或删不掉：留着，别动别的文件。
  }
}

/**
 * 给一步等待加时限：Promise 和定时器赛跑，到时回超时标记、不抛错，
 * 被等的那步留在后台自己落地，不会拖住调用方。超时之后原 Promise 才落地的
 * 拒绝由空 catch 兜底，不会变成未处理拒绝；先落地的拒绝照常传给调用方。
 */
async function withDeadline(label, promise, ms) {
  const raced = Promise.resolve(promise);
  raced.catch(() => undefined);
  if (!(ms > 0)) return { timedOut: true, step: label, waitedMs: 0 };
  let timer;
  try {
    return await Promise.race([
      raced,
      new Promise((resolve) => {
        timer = globalThis.setTimeout(
          () => resolve({ timedOut: true, step: label, waitedMs: ms }),
          ms,
        );
      }),
    ]);
  } finally {
    globalThis.clearTimeout(timer);
  }
}

/** 是不是 withDeadline 到时回的超时标记。 */
function isDeadline(value) {
  return isRecord(value) && value.timedOut === true;
}

/**
 * 仓库位置推断这一轮到点没等到（读视图超时、探目录到点、整体时限到点）：
 * 回超时标记而不是空串，外层才分得清「超时」和「候选目录都不存在」，超时一律交后台补推。
 */
function 推断超时标记(时限) {
  return { timedOut: true, step: '仓库位置推断', waitedMs: 时限 };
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
 * 带密钥的模型服务由外壳代发：插件拿不到明文，只交设置里那项服务的编号、接口路径和请求体，
 * 地址和鉴权头由外壳补，回包里只有状态码和回包内容。
 * 单测经 resources.askHost 注入假代办；真实运行用契约里的 askHost 走 host/request。
 */
function hostModelCaller(ctx, resources) {
  const hostAsk =
    isRecord(resources) && typeof resources.askHost === 'function'
      ? resources.askHost
      : (op, args) => askHost(ctx, op, args);
  return async (serviceId, path, body) => {
    try {
      const result = await hostAsk('modelServicesCall', {
        serviceId,
        path,
        body,
      });
      return isRecord(result) ? result : { ok: false, reason: '没有收到回应' };
    } catch (error) {
      return {
        ok: false,
        reason: error instanceof Error ? error.message : String(error),
      };
    }
  };
}

/**
 * 把 ctx.fs() 下发的受限 ScopedFs 适配成第 1 轮纯逻辑需要的 fs/promises 风格接口。
 * ScopedFs 只给 list / readText / readBytes / writeText / writeBytes / size / modifiedAt /
 * mkdir / rename / realpath，没有 readdir / readFile / stat，所以目录类型用 size 试探，
 * 字节文件直接走 readBytes / writeBytes，不做 UTF-8 往返。
 */
function adaptFs(scopedFs) {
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
      // 老作用域只给 readText：补上字节回退，免得扫描图读不到笔记。
      if (typeof scopedFs.readBytes === 'function') return scopedFs.readBytes(path);
      return Buffer.from(await scopedFs.readText(path), 'utf8');
    },
    realpath: (path) => scopedFs.realpath(path),
    async stat(path) {
      const size = await scopedFs.size(path);
      const mtimeMs = await scopedFs.modifiedAt(path).catch(() => 0);
      return { size, mtimeMs };
    },
    writeFile: (path, data) =>
      typeof data === 'string' ? scopedFs.writeText(path, data) : scopedFs.writeBytes(path, data),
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

  /** 从 ctx 取模型服务；按意思找要先接上它，缺了就只按词找。 */
  function resolveModelService() {
    return isRecord(ctx?.['model-services:service']) ? ctx['model-services:service'] : null;
  }

  const modelService = resolveModelService();
  /** 带密钥的模型服务一律请外壳代发；免密服务仍由插件自己直发。 */
  const hostModelCall = hostModelCaller(ctx, resources);

  /** 这次设置里选的按意思找模型：没选、选的不能用都当只按字面找。 */
  function semanticChoice(values) {
    if (knowledgeIndexer === null || modelService === null) return null;
    const { services } = parseModelServices(values[MODEL_SERVICES_SETTING_KEY]);
    const chosen = resolveModelChoice(services, values[KNOWLEDGE_EMBEDDING_SETTING_KEY]);
    return chosen?.service.type === 'openai-compatible' ? chosen : null;
  }

  async function getSettings() {
    const service = resolveSettingsService();
    if (!isRecord(service) || typeof service.all !== 'function') {
      throw new Error('设置服务不可用');
    }
    const view = await service.all();
    return {
      values: isRecord(view) && isRecord(view.values) ? view.values : {},
    };
  }

  /** 注入或默认的 fetch：单测用它挡掉真实网络。 */
  function chatFetch() {
    const injected = resources?.chatFetch;
    return typeof injected === 'function' ? injected : globalThis.fetch;
  }

  /**
   * 模型回话真正没有正文时，在回包的 note 上写明原因（上游只回思考块或空回），
   * 搜索仍照字面结果来。完整错因（状态码、块类型、原文前 300 字）另走 modelError 进日志。
   */
  function emptyReplyNote(reason) {
    if (/回话里没有文字/u.test(reason)) {
      return '上游模型只回了思考或空内容，按字面结果';
    }
    return '';
  }

  /** 注入或默认的模型请求超时。 */
  function chatTimeoutMs() {
    const injected = resources?.chatTimeoutMs;
    return typeof injected === 'number' && Number.isFinite(injected) && injected > 0
      ? injected
      : KNOWLEDGE_CHAT_TIMEOUT_MS;
  }

  /** 注入或默认的等在途建库上限；0 表示不等，直接照读老库。 */
  function indexWaitMs() {
    const injected = resources?.indexWaitMs;
    return typeof injected === 'number' && Number.isFinite(injected) && injected >= 0
      ? injected
      : KNOWLEDGE_INDEX_WAIT_MS;
  }

  /** 注入或默认的字面检索等待上限；0 表示跳过这一步。 */
  function literalWaitMs() {
    const injected = resources?.literalWaitMs;
    return typeof injected === 'number' && Number.isFinite(injected) && injected >= 0
      ? injected
      : KNOWLEDGE_LITERAL_WAIT_MS;
  }

  /** 注入或默认的取对话模型等待上限；0 表示跳过这一步。 */
  function chatTargetWaitMs() {
    const injected = resources?.chatTargetWaitMs;
    return typeof injected === 'number' && Number.isFinite(injected) && injected >= 0
      ? injected
      : KNOWLEDGE_CHAT_TARGET_WAIT_MS;
  }

  /** 注入或默认的整次搜索封顶时长。 */
  function searchBudgetMs() {
    const injected = resources?.searchBudgetMs;
    return typeof injected === 'number' && Number.isFinite(injected) && injected >= 0
      ? injected
      : KNOWLEDGE_SEARCH_BUDGET_MS;
  }

  /**
   * 复用风当前模型：先照 model-services 的 fengLaunch 口径读「feng.model」找服务和模型，
   * 密钥由管家密钥服务解出（不新挂基座服务）；没选就退回读数据文件夹「设置/风/设置.json」。
   */
  async function fengChatConfig(values) {
    const { services } = parseModelServices(values[MODEL_SERVICES_SETTING_KEY]);
    const chosen = resolveModelChoice(services, values[FENG_MODEL_SETTING_KEY]);
    if (chosen !== null) {
      const type = chosen.service.type;
      const target = {
        api: type === 'anthropic' ? 'anthropic-messages' : 'openai-completions',
        baseUrl: normalizeBaseUrl(type, chosen.service.baseUrl),
        model: chosen.model,
        apiKey: '',
        secretRef: chosen.service.secretRef,
      };
      // 带密钥的服务插件拿不到明文：只记服务编号，请求请外壳代发。
      if (target.secretRef > 0) target.serviceId = chosen.service.id;
      return target;
    }
    const dataDir = typeof resources?.dataDir === 'string' ? resources.dataDir.trim() : '';
    if (dataDir === '') return null;
    try {
      const file = join(resolve(dataDir, '..', '..', '..'), '设置', '风', '设置.json');
      const raw = await openFs({ readonlyAllow: [file] }).readText(file);
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }

  /**
   * 这次搜索要用的主力对话模型。空串不启用；'feng' 复用风当前模型；
   * 服务编号/模型名走模型服务清单，密钥由管家密钥服务解出明文。
   * 任何一步配不上都回 null，搜索照旧走字面与标题索引。
   */
  async function chatTargetOf(values) {
    const raw = knowledgeChatChoiceOf(values?.[KNOWLEDGE_CHAT_SETTING_KEY]);
    if (raw === '') return null;
    const { services } = parseModelServices(values[MODEL_SERVICES_SETTING_KEY]);
    const fengConfig = raw === KNOWLEDGE_CHAT_REUSE_FENG ? await fengChatConfig(values) : null;
    const target = resolveChatTarget(raw, { services, fengConfig });
    if (target === null) return null;
    // 带密钥的服务只记服务编号（resolveChatTarget 已填好），请求请外壳代发。
    return target;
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
          // 每次调用时再取 globalThis.fetch，不在装载时存死：装好后换过的 fetch（单测挡网络那份）
          // 照样生效。存死过一次：单测换的向量从没用上，名次只剩同分时按文件名排，随系统语言变（CI 英文机上挂）。
          fetch: (url, init) => globalThis.fetch(url, init),
          hostCall: hostModelCall,
          readFile: vectorFs.readFile,
          writeFile: vectorFs.writeFile,
          mkdir: vectorFs.mkdir,
          rename: vectorFs.rename,
        });

  /** 扫描图缓存：同一份目录 30 秒内只扫一次；只给浏览和相关笔记用，搜索一律不等它。 */
  let graphCache = null;
  /**
   * 这份缓存对应哪一份真实目录：写入后按 realpath 补上，null 表示还没认出来。
   * 同一个文件夹在 Windows 上写法会变：临时目录的 8.3 短名（ADMINI~1）和长名、盘符大小写、
   * 末尾斜杠，resolve 都不统一。只按 resolve 出来的字面比分，换个写法就当成从没扫过，
   * 按意思找整条路退化成只按字面（2026-12-11「再多找」回归）。真实目录只认一次，放这里比。
   */
  let graphCacheReal = null;
  let graphCacheRealPending = null;
  /** 在途的后台扫图：同一份目录只跑一份，搜索拿现成图，不排队。 */
  let graphRefreshInFlight = null;
  /** MCP 那张跨范围扫描图缓存：以前每搜一次都全量扫一遍所有范围，连着搜就白扫几十秒。 */
  let mcpGraphCache = null;
  /** 同一张扫描图只算一次段落摘要，供按意思找建索引用。 */
  let passageKeysCache = new WeakMap();
  /** 在途搜索请求：卸载后不再写缓存。 */
  const inFlight = new Set();

  function knowledgeFsFor(directory) {
    return adaptFs(openFs({ readonlyAllow: [directory] }));
  }

  /**
   * 目录比对用的归一写法：末尾分隔符不看；Windows 上再压成小写（盘符、临时目录的写法常大小写不一）。
   * 别的平台不压：Linux 上两个只差大小写的文件夹就是两份目录，压平了会把它们当成同一份。
   */
  function realpathKey(path) {
    let key = resolve(String(path ?? '')).replace(/[\\/]+$/u, '');
    if (process.platform === 'win32') key = key.toLowerCase();
    return key;
  }

  /** 记下这份缓存是哪份真实目录：写法不同（短名、长名、大小写、末尾斜杠）也算同一份。 */
  function rememberGraphCache(directory, normalized, graph) {
    graphCache = { directory: normalized, graph, at: Date.now() };
    graphCacheReal = null;
    graphCacheRealPending = null;
    graphCacheRealPending = realpathOf(directory, normalized)
      .then((actual) => {
        if (actual !== null) graphCacheReal = realpathKey(actual);
      })
      .finally(() => {
        graphCacheRealPending = null;
      });
  }

  /** 缓存里的这份图和这次要的目录是不是同一份：先比字面，再比真实目录（短名、长名、大小写都算同一份）。 */
  async function graphCacheMatches(directory, normalized) {
    if (graphCache === null) return false;
    // 先按归一写法直接比（去尾斜杠、Windows 压小写）：同一种目录的大小写、末尾斜杠差异
    // 在这里就认出来，不必依赖宿主的 realpath——宿主 realpath 只放行登记过的写法，
    // 「再多找」换一种写法问同一个文件夹时会越界返回 null，按意思找就整条路退化成只按字面。
    if (realpathKey(graphCache.directory) === realpathKey(normalized)) return true;
    if (graphCacheRealPending !== null) await graphCacheRealPending;
    if (graphCacheReal === null) return false;
    // 短名和长名 resolve 之后仍不一样（8.3 短名）：拿真实目录再比一次。
    const actual = await realpathOf(directory, normalized);
    return actual !== null && graphCacheReal === realpathKey(actual);
  }

  /** 一份目录的真实路径：宿主 realpath 不放行（越界、不存在）时回 null，不往外抛。 */
  async function realpathOf(directory, normalized) {
    try {
      const actual = await adaptFs(openFs({ readonlyAllow: [directory, normalized] })).realpath(
        normalized,
      );
      return typeof actual === 'string' && actual !== '' ? actual : null;
    } catch {
      return null;
    }
  }

  /**
   * 拿扫描图：TTL 内直接给；过期或首次就启动后台增量刷新，调用方不等。
   * wait=true 只给浏览、相关笔记这些真需要图的入口用；搜索一律走默认（不等）。
   */
  async function getKnowledgeGraph(directory, wait = false) {
    const normalized = resolve(directory);
    const matched = await graphCacheMatches(directory, normalized);
    const fresh = !disposed && matched && Date.now() - graphCache.at < KNOWLEDGE_GRAPH_TTL_MS;
    if (fresh) return graphCache.graph;
    const previous = matched ? graphCache.graph : null;
    if (!disposed && previous !== null && graphRefreshInFlight === null) {
      const running = refreshKnowledgeGraph(directory, previous, knowledgeFsFor(directory))
        .then((graph) => {
          if (!disposed) rememberGraphCache(directory, normalized, graph);
          return graph;
        })
        .catch(() => previous)
        .finally(() => {
          graphRefreshInFlight = null;
        });
      graphRefreshInFlight = running;
    } else if (!disposed && previous === null && graphRefreshInFlight === null) {
      const running = scanKnowledgeGraph(directory, knowledgeFsFor(directory))
        .then((graph) => {
          if (!disposed) rememberGraphCache(directory, normalized, graph);
          return graph;
        })
        .catch(() => ({
          nodes: [],
          links: [],
          skipped: { count: 0, reasons: [] },
        }))
        .finally(() => {
          graphRefreshInFlight = null;
        });
      graphRefreshInFlight = running;
    }
    if (wait && graphRefreshInFlight !== null) {
      const graph = await graphRefreshInFlight;
      return graph;
    }
    // 搜索不等待：有旧图先用旧图，没有就返回空图，后台扫完下次自然有。
    return previous ?? { nodes: [], links: [], skipped: { count: 0, reasons: [] } };
  }

  /**
   * 搜索专用取图：同一目录扫过就照用旧图，哪怕已经过了 TTL；过期时顺手启动一次后台
   * 增量刷新，刷完下次搜索自然拿到新图。只有从没扫过或目录换了才回 null，交给调用方
   * 按老办法回落并预热——别让「隔一阵再搜的第一次」丢掉整条按意思找的路。
   */
  async function graphIfReady(directory) {
    const normalized = resolve(directory);
    if (disposed) return null;
    if (!(await graphCacheMatches(directory, normalized))) return null;
    const graph = graphCache.graph;
    if (Date.now() - graphCache.at >= KNOWLEDGE_GRAPH_TTL_MS) {
      // 不等刷新：本次用旧图，后台补一份；在途去重交给 getKnowledgeGraph。
      // 过期时别清掉整份缓存：清理定时器见到过期就整份丢掉，下一次搜索会误当从没扫过，
      // 连着按意思找的那条路也没了（2026-12-11「再多找」回归）。后台刷新成功自然换上新图。
      void getKnowledgeGraph(directory);
    }
    return graph;
  }

  /** 搜索碰到需要图的场景：后台预热一份，本次只用现成图（没有就空），立即返回。 */
  function primeGraphInBackground(directory) {
    void getKnowledgeGraph(directory);
  }

  /** 当前在途的向量索引任务；只查状态时不触发构建，直接看它。 */
  let activeIndexing = null;
  let indexingToken = 0;

  /**
   * 只回「现在按什么方式找」，不读资料、不调模型：没选或选的服务不兼容是 off，
   * 索引正在建是 indexing，否则 ready。字段跟真搜的 semantic 一路。
   */
  function passagesStatus(values) {
    if (semanticChoice(values) === null) return { state: 'off' };
    return activeIndexing !== null ? { ...activeIndexing } : { state: 'ready', total: 0 };
  }

  /** 用户在模型服务里选的嵌入模型：只认 OpenAI 兼容服务；没选、选的不能用都当只按词找。 */
  async function semanticPassages(question, graph, values) {
    const chosen = semanticChoice(values);
    if (chosen === null) {
      return { passages: [], status: { state: 'off' } };
    }
    // 免密服务（密钥编号 0）直接空密钥发；要密钥的插件拿不到明文，只记服务编号请外壳代发。
    const target = {
      baseUrl: chosen.service.baseUrl,
      model: chosen.model,
      apiKey: '',
      serviceId: chosen.service.secretRef > 0 ? chosen.service.id : '',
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
    if (status.state === 'indexing') {
      activeIndexing = {
        state: 'indexing',
        done: status.done,
        total: status.total,
      };
      const token = ++indexingToken;
      void knowledgeIndexer
        .idle()
        .catch(() => undefined)
        .then(() => {
          if (token === indexingToken) activeIndexing = null;
        });
    } else {
      indexingToken += 1;
      activeIndexing = null;
    }
    // 按意思找这条路多留候选：字面命中一多，两路都中的段会把按意思找的前 20 全占满，
    // 只靠按意思找到的段（如只写「西红柿」的那篇）排在 20 名开外，留位也拿不到它。
    // 按词那路照旧 20：那是索引本身的上限，这里放宽的只是向量召回。
    const found = await knowledgeIndexer.search(question, target, SEMANTIC_CANDIDATES);
    if (!found.ok)
      return {
        passages: [],
        status: { state: 'failed', reason: found.reason },
      };
    // 向量索引的 key 只存正文；同一段在扫图里带路径行号、在字面索引里带另一套路径写法。
    // 按正文找回扫图里那一段的完整出处，交回的段落才能和字面那路对上、界面显示得到出处。
    // 同一段正文可能出现在不同篇里：先按「路径+正文」对，路径对不上才退回按正文取第一条。
    const byText = new Map();
    const byTextAny = new Map();
    for (const item of knowledgePassages(graph)) {
      byText.set(`${item.path}\u0000${item.text}`, item);
      if (!byTextAny.has(item.text)) byTextAny.set(item.text, item);
    }
    const passages = found.hits.flatMap((hit) => {
      const passage = keyed.byKey.get(hit.key);
      if (passage === undefined) return [];
      const full =
        byText.get(`${passage.path}\u0000${passage.text}`) ??
        byTextAny.get(passage.text) ??
        passage;
      return [{ ...passage, ...full, score: hit.score, matched: [] }];
    });
    return { passages, status };
  }

  /** 索引库可由单测换掉，默认跟 apps/知识库 的命令行同一份。 */
  const knowledgeIndexFile =
    typeof resources?.knowledgeIndexFile === 'string' && resources.knowledgeIndexFile !== ''
      ? resources.knowledgeIndexFile
      : knowledgeIndexFileOf(resources);

  /** 建字面索引的最短间隔；单测可经 resources.indexRefreshIntervalMs 注入。 */
  const indexRefreshIntervalMs =
    typeof resources?.indexRefreshIntervalMs === 'number' &&
    Number.isFinite(resources.indexRefreshIntervalMs) &&
    resources.indexRefreshIntervalMs >= 0
      ? resources.indexRefreshIntervalMs
      : KNOWLEDGE_INDEX_REFRESH_MS;
  /**
   * 上次建库的时刻：从插件启动起算，启动后头 60 秒不抢着重建（命令行刚建过的库直接读），
   * 到间隔才补建，索引滞后最多仍是 60 秒。建失败也记，免得每次搜索都去撞一遍坏库。
   */
  let indexRefreshedAt = Date.now();
  /** 在途的那次建库：这段时间里的搜索共用它，不重复建。 */
  let indexRefreshInFlight = null;
  /** 在途建库的起跑时刻：用来认领超期放掉。 */
  let indexRefreshStartedAt = 0;

  /**
   * 库里已经写着的范围配置优先：和命令行建的那份对得上，增量比对才认得「没改动的文件」，
   * 不会因为配置差一个字段就整库重切。库还没有或读不了才退回默认范围。
   */
  async function storedRangeConfig(默认) {
    let opened;
    try {
      const sqlite = await import('../../../apps/知识库/src/sqlite.ts');
      opened = sqlite.打开索引数据库(knowledgeIndexFile);
      const 标记 = sqlite.读取索引状态(opened.db, '范围配置');
      const 配置 = typeof 标记 === 'string' && 标记 !== '' ? JSON.parse(标记) : null;
      if (isRecord(配置) && Array.isArray(配置['索引范围'])) return 配置;
    } catch {
      // 库还没建或读不了：按默认范围来。
    } finally {
      if (opened !== undefined) opened.db.close();
    }
    return 默认;
  }

  /**
   * 建一次字面索引：范围照可搜范围（资料文件夹加默认各根目录），配置能沿用库里那份就沿用。
   * 只跑「建立索引（字面）」，不跑建立向量索引、不加载嵌入模型。
   */
  async function buildKnowledgeIndex() {
    const [{ 创建默认范围配置 }, { 建立索引 }] = await Promise.all([
      import('../../../apps/知识库/src/范围默认值.ts'),
      import('../../../apps/知识库/src/索引.ts'),
    ]);
    const 文档根目录 = await repoRootOf(await valuesOrEmpty());
    const 默认 = 创建默认范围配置(KNOWLEDGE_BASE_ROOT, 文档根目录);
    const 配置 = await storedRangeConfig(默认);
    // 打包后默认范围按 app.asar 里的程序根目录拼，拼出来的目录不存在；早先已写进库里的这类范围一并去掉。
    const 索引范围 = 配置.索引范围
      .filter((项) => !insideAppArchive(String(项.根目录 ?? '')))
      .map((项) => ({ ...项 }));
    const { roots } = await knowledgeScope();
    // 默认范围里的文档目录（代码结构、机制、测试状态）按它们自己的名字收进索引，不笼统记成
    // 「资料文件夹」：库里写着的范围是旧的那份时不带新加的文档目录，这里补进来时也要认得出是哪份。
    const 默认名称 = new Map(
      默认.索引范围
        .filter((项) => typeof 项.根目录 === 'string' && 项.根目录 !== '')
        .map((项) => [resolve(项.根目录), 项.名称]),
    );
    for (const 根目录 of roots) {
      if (insideAppArchive(根目录)) continue;
      const 绝对 = resolve(根目录);
      if (索引范围.some((项) => within(resolve(String(项.根目录 ?? '')), 绝对))) continue;
      索引范围.push({
        名称: 默认名称.get(绝对) ?? '资料文件夹',
        根目录: 绝对,
        遍历: '递归',
      });
    }
    建立索引({
      数据库路径: knowledgeIndexFile,
      配置: {
        索引范围,
        排除目录名: 配置.排除目录名 ?? 默认.排除目录名,
        文件扩展名: 配置.文件扩展名 ?? 默认.文件扩展名,
        单块最多字数: 配置.单块最多字数 ?? 默认.单块最多字数,
        嵌入模型: 配置.嵌入模型 ?? 默认.嵌入模型,
      },
    });
  }

  /**
   * 搜索前按需刷新索引库：按修改时间加大小增量，没改动时很快就回来；
   * 间隔内不重复建，在途的那次大家共用。建不成（含打包后没有 apps/知识库 源码）
   * 由调用方接住，照旧读老库，不影响搜索。
   */
  async function refreshKnowledgeIndex() {
    if (disposed) return;
    if (indexRefreshInFlight !== null) {
      // 在途的那次超过 5 分钟还没落地：放掉，下次搜索重新建，
      // 别让一次卡住的建库永久占住，把之后所有搜索一起拖住。
      if (Date.now() - indexRefreshStartedAt >= KNOWLEDGE_INDEX_STALE_MS) {
        indexRefreshInFlight = null;
      } else {
        return indexRefreshInFlight;
      }
    }
    if (Date.now() - indexRefreshedAt < indexRefreshIntervalMs) return;
    indexRefreshedAt = Date.now();
    indexRefreshStartedAt = Date.now();
    const 本次 = Promise.resolve()
      .then(() =>
        typeof resources?.buildKnowledgeIndex === 'function'
          ? resources.buildKnowledgeIndex({ 数据库路径: knowledgeIndexFile })
          : buildKnowledgeIndex(),
      )
      .catch(() => undefined)
      .finally(() => {
        indexRefreshInFlight = null;
      });
    indexRefreshInFlight = 本次;
    return 本次;
  }

  /** 取这次要用的设置值；设置服务不可用时当全空，不拖住建库和搜索。 */
  async function valuesOrEmpty() {
    try {
      return (await getSettings()).values;
    } catch {
      return {};
    }
  }

  /**
   * 风的源码仓库位置：设置项 knowledge.repoRoot 有值、目录也在，就按它收 docs/代码结构、docs/机制、
   * docs/测试状态 三份文档；打包后程序根目录在 app.asar 里，拼出来的文档目录不存在，这三份就搜不到
   * （2026-12-09 实测：搜 watchAlert 只回记忆仓库的参考包）。
   * 没设时自动补一次：问任务中心要派活用过的 repoPath，挑出现最多、又真有 docs/代码结构 的那个写进设置，
   * 设置页里看得见、改得了；一个都对不上就留空，照旧只收记忆仓库和资料文件夹。
   */
  async function repoRootOf(values) {
    const configured = textOf(values, KNOWLEDGE_REPO_ROOT_SETTING_KEY).trim();
    if (configured !== '' && (await hasCodeDocs(configured))) return configured;
    // 单测可经 resources.repoRoot 直接指定，不走设置也不问任务中心。
    if (typeof resources?.repoRoot === 'string' && resources.repoRoot !== '') {
      return resources.repoRoot;
    }
    const inferred = await inferRepoRoot();
    if (inferred === '') return configured;
    if (configured !== inferred) await rememberRepoRoot(inferred);
    return inferred;
  }

  /**
   * 目录里有 docs/代码结构：用它认这个仓库确实是风的仓库。
   * 插件不直接碰 fs：按 ctx.fs 的 size 试探，目录会抛错、普通文件才有字节数。
   */
  async function hasCodeDocs(directory) {
    const target = join(directory, CODE_DOCS_SUBDIR);
    try {
      const fs = typeof ctx?.fs === 'function' ? ctx.fs({ readonlyAllow: [target] }) : null;
      if (fs === null || typeof fs.list !== 'function') return false;
      await fs.list(target);
      return true;
    } catch {
      return false;
    }
  }

  // 推断成功才记死：任务中心往往比资料库晚装载，开机那次搜索推不出来不能永久放弃，
  // 过一阵子下次搜索照旧再推；补出来一次就一直用，不再反复扫任务中心。
  let repoRootInferSettled = false;
  let repoRootInferred = '';
  // 一轮搜索里推不出来就别重复探目录（一次搜索会多处调 repoRootOf）；下一轮 findPassages 重置后再推。
  let repoRootInferFailedThisSearch = false;
  // 超时那轮后台接着推完照样记下；同时只跑一份推断。
  let repoRootInferBackground = null;

  /**
   * 推断每一步的成败写进插件数据目录的 知识日志/仓库推断.jsonl，和在线调用日志同一层。
   * 数据文件夹第一层不再放日志：AGENTS.md 定了第一层只放四个固定文件夹。
   * 读设置、建索引都不等它；日志写失败照旧完成推断，不拖累搜索。
   */
  let 仓库推断日志队列 = Promise.resolve();
  const 仓库推断日志目录 =
    typeof resources?.dataDir === 'string' && resources.dataDir !== ''
      ? join(resolve(resources.dataDir), '知识日志')
      : '';

  const 仓库推断日志文件 = join(仓库推断日志目录, '仓库推断.jsonl');
  // 数据文件夹第一层还留着旧「知识日志」的，起插件时并进上面这份新位置。
  // 后台做，不拖住插件装载；并完删旧文件与空目录，别的文件不动。
  if (仓库推断日志目录 !== '') {
    const 旧知识日志目录 = join(resolve(resources.dataDir, '..', '..', '..'), '知识日志');
    try {
      const fs = ctx.fs({ allow: [旧知识日志目录, 仓库推断日志目录] });
      void migrateKnowledgeLogs(fs, 旧知识日志目录, 仓库推断日志目录).catch(() => undefined);
    } catch {
      // 没有文件能力就不并，日志照旧写新位置。
    }
  }
  function 记仓库推断(步骤, 成功, 细节) {
    try {
      if (仓库推断日志目录 === '') return;
      const line = JSON.stringify({
        at: new Date().toISOString(),
        步骤,
        成功: 成功 === true,
        细节: typeof 细节 === 'string' ? 细节.slice(0, 500) : '',
      });
      const fs = ctx.fs({ allow: [仓库推断日志目录] });
      // appendText 只往末尾写一行：原来 readText + writeText 整份追加，慢且几行并发会互相覆盖。
      // 串行排队保证同一轮的多行按步骤顺序落盘；排队写在后台，搜索不等它。
      const 本次 = 仓库推断日志队列.then(async () => {
        await fs.mkdir(仓库推断日志目录);
        await fs.appendText(仓库推断日志文件, line + '\n');
      });
      // 排队写失败也要让后面的行接着写，不让一次失败把整条日志链断掉。
      仓库推断日志队列 = 本次.catch(() => undefined);
    } catch {
      // 记日志失败不影响推断。
    }
  }

  /** 从任务中心现成的服务读派活记录，挑出现过最多、又有 docs/代码结构 的仓库位置；都不成回空串。 */
  function inferRepoRoot() {
    if (repoRootInferSettled) return Promise.resolve(repoRootInferred);
    if (repoRootInferFailedThisSearch) return Promise.resolve('');
    // 整体带时限：取任务中心服务、center.view()、逐个候选目录探文档、写推断日志排队，
    // 全在这一段里。任何一步慢住都只有这轮推不出来，绝不让一次搜索等到管道超时。
    const 时限 =
      typeof resources?.repoInferTimeoutMs === 'number' &&
      Number.isFinite(resources.repoInferTimeoutMs) &&
      resources.repoInferTimeoutMs > 0
        ? resources.repoInferTimeoutMs
        : KNOWLEDGE_REPO_INFER_TIMEOUT_MS;
    const 本轮 = (async () => {
      const deadline = Date.now() + 时限;
      const 还有时间 = () => Date.now() < deadline;
      let center;
      try {
        // 和 worktrees 一样：先借基座 reflect 按「插件:能力」全名取，取不到再用直挂的 ctx 全名。
        const reflect = ctx?.['reflect'];
        center =
          isRecord(reflect) && typeof reflect['get'] === 'function'
            ? reflect['get'](CENTER_SERVICE)
            : ctx?.[CENTER_SERVICE];
      } catch (error) {
        center = null;
        记仓库推断('取任务中心服务', false, String(error));
      }
      记仓库推断(
        '取任务中心服务',
        center != null,
        center == null ? '任务中心服务不可用' : '已取到',
      );
      await withDeadline('推断日志收尾', 仓库推断日志队列, Math.max(1, deadline - Date.now()));
      // 到点回超时标记（不是 null）：null 是「真读到视图、候选目录都不存在」，超时那轮得交后台补推。
      if (!还有时间()) return 推断超时标记(时限);
      const view =
        isRecord(center) && typeof center.view === 'function'
          ? await withDeadline(
              '读任务视图',
              Promise.resolve(center.view()),
              Math.max(1, deadline - Date.now()),
            )
          : null;
      if (isDeadline(view)) {
        记仓库推断('读任务视图', false, `超时 ${view.waitedMs}ms，本轮不推`);
        // 读视图超时和整体超时同一种处理：交回超时标记，外层照「超时」走后台补推。
        return view;
      }
      if (view === null && center != null) 记仓库推断('读任务视图', false, 'view 不可用');
      const tasks = isRecord(view) && Array.isArray(view['tasks']) ? view['tasks'] : [];
      记仓库推断('读任务视图', view !== null, `任务数 ${tasks.length}`);
      await withDeadline('推断日志收尾', 仓库推断日志队列, Math.max(1, deadline - Date.now()));
      if (!还有时间()) return 推断超时标记(时限);
      // 先把 repoPath 去重记次数：任务中心约 2000 件，一样的路径只探一次目录。
      const counts = new Map();
      for (const task of tasks) {
        const repoPath =
          isRecord(task) && typeof task['repoPath'] === 'string' ? task['repoPath'].trim() : '';
        if (repoPath === '') continue;
        counts.set(repoPath, (counts.get(repoPath) ?? 0) + 1);
      }
      // 出现多的先探，撞到有 docs/代码结构 的就是要补的那个。
      const ordered = [...counts.entries()].sort((a, b) => b[1] - a[1]);
      记仓库推断('去重仓库路径', ordered.length > 0, `候选数 ${ordered.length}`);
      let best = '';
      for (const [repoPath] of ordered) {
        if (!还有时间()) break;
        const ok = await hasCodeDocs(repoPath);
        记仓库推断('探目录 docs/代码结构', ok, `${repoPath} → ${ok ? '命中' : '无文档'}`);
        if (ok) {
          best = repoPath;
          break;
        }
      }
      await withDeadline('推断日志收尾', 仓库推断日志队列, Math.max(1, deadline - Date.now()));
      // 到点跳出循环不是「候选目录都不存在」：外层总时限还没到时内层先到点，这里得回超时标记，
      // 外层才照「超时」起后台补推；只有真探完所有候选才回 null。
      if (best === '') return 还有时间() ? null : 推断超时标记(时限);
      return best;
    })();
    return withDeadline('仓库位置推断', 本轮, 时限).then(async (result) => {
      // 超时（读视图超时、探目录到点、整体时限到点）和「候选目录确实都不存在」分开：
      // 超时只说明这轮没等到，不能当成任务中心里没有仓库根，一律交后台补推。
      const 超时 = isDeadline(result);
      if (超时 || result === null || result === '') {
        if (超时) {
          const 超时步骤 = typeof result.step === 'string' ? result.step : '仓库位置推断';
          const 等了多久 = typeof result.waitedMs === 'number' ? result.waitedMs : 时限;
          // 外层总时限抢先到时，内层「读任务视图」那行可能还没落盘，这里补一笔。
          if (超时步骤 !== '读任务视图') {
            记仓库推断('读任务视图', false, `超时 ${等了多久}ms，本轮不推`);
          }
          // 超时那轮不丢：后台用宽裕时限接着推完，推出就写盘；同时只跑一份。
          记仓库推断('推断结束', false, `超时 ${超时步骤} ${等了多久}ms，后台接着推`);
          if (repoRootInferBackground === null) {
            repoRootInferBackground = (async () => {
              const found = await inferRepoRootUnbounded();
              if (found === '') {
                记仓库推断('后台补推', false, '后台也没推出，下次搜索再推');
                return '';
              }
              // 补推不限时：这期间插件可能已被热卸载，卸载后不再写设置。
              if (disposed) {
                记仓库推断('后台补推', false, `插件已卸载，不写 ${found}`);
                return '';
              }
              // 这期间用户也可能在设置页手设了有效的仓库根：已有就不覆盖，照用户设的用。
              const 现值 = textOf(await valuesOrEmpty(), KNOWLEDGE_REPO_ROOT_SETTING_KEY).trim();
              if (现值 !== '' && (await hasCodeDocs(现值))) {
                记仓库推断('后台补推', false, `设置里已有 ${现值}，不覆盖 ${found}`);
                return 现值;
              }
              repoRootInferred = found;
              repoRootInferSettled = true;
              await rememberRepoRoot(found);
              记仓库推断('后台补推', true, `推出 ${found}`);
              return found;
            })()
              .catch(() => '')
              .finally(() => {
                repoRootInferBackground = null;
              });
          }
        } else {
          // 真读到视图、候选目录确实都不存在（没超时）：不后台重探，照旧下一轮搜索再推。
          记仓库推断('推断结束', false, '本轮没推出仓库位置，下次搜索再推');
        }
        repoRootInferFailedThisSearch = true;
        return '';
      }
      repoRootInferred = result;
      repoRootInferSettled = true;
      记仓库推断('推断结束', true, `推出 ${result}`);
      return result;
    });
  }

  /**
   * 后台补推：超时那轮丢掉的结果在这里重来，不限 5 秒；取任务中心视图、探目录都等到底。
   * 只跑一份（repoRootInferBackground 守住），推出就写设置，下次启动核对目录和 docs/代码结构 直接用。
   */
  async function inferRepoRootUnbounded() {
    let center;
    try {
      const reflect = ctx?.['reflect'];
      center =
        isRecord(reflect) && typeof reflect['get'] === 'function'
          ? reflect['get'](CENTER_SERVICE)
          : ctx?.[CENTER_SERVICE];
    } catch {
      center = null;
    }
    const view = isRecord(center) && typeof center.view === 'function' ? await center.view() : null;
    const tasks = isRecord(view) && Array.isArray(view['tasks']) ? view['tasks'] : [];
    const counts = new Map();
    for (const task of tasks) {
      const repoPath =
        isRecord(task) && typeof task['repoPath'] === 'string' ? task['repoPath'].trim() : '';
      if (repoPath === '') continue;
      counts.set(repoPath, (counts.get(repoPath) ?? 0) + 1);
    }
    for (const [repoPath] of [...counts.entries()].sort((a, b) => b[1] - a[1])) {
      if (await hasCodeDocs(repoPath)) return repoPath;
    }
    return '';
  }

  /** 把补出来的仓库位置写进设置，设置页里看得见、改得了；写不进去不影响这次收索引。 */
  async function rememberRepoRoot(directory) {
    try {
      const service = resolveSettingsService();
      if (!isRecord(service) || typeof service.set !== 'function') return;
      service.set(KNOWLEDGE_REPO_ROOT_SETTING_KEY, directory);
    } catch {
      // 设置写不进去也照这次补出来的位置用，下次再补。
    }
  }

  /** 可搜范围：资料文件夹加上知识库默认配置里的各根目录；单测可注入隔离仓库路径。 */
  async function knowledgeScope() {
    if (typeof resources?.knowledgeScope === 'function') return resources.knowledgeScope();
    const { values } = await getSettings();
    const directory = textOf(values, 'knowledge.directory');
    const roots = directory === '' ? [] : [directory];
    try {
      const mod = await import('../../../apps/知识库/src/范围默认值.ts');
      const 文档根目录 = await repoRootOf(values);
      for (const item of mod.创建默认范围配置(KNOWLEDGE_BASE_ROOT, 文档根目录)['索引范围']) {
        const root = item['根目录'];
        if (
          typeof root === 'string' &&
          root !== '' &&
          !insideAppArchive(root) &&
          !roots.includes(root)
        )
          roots.push(root);
      }
    } catch {
      // 打包后没有 apps/知识库 源码，退回只按资料文件夹搜。
    }
    // 索引库里写着的范围也算可搜：打包后程序根目录在 app.asar 里，默认范围拼不出 Feng 的
    // docs/代码结构、docs/机制，可库里明明建了这几份；只按默认范围筛，它们被整批筛掉，
    // 搜 watchAlert 这类代码里的名字一条都回不来（2026-12-08 实测）。
    const stored = await storedRangeConfig(null);
    for (const item of Array.isArray(stored?.['索引范围']) ? stored['索引范围'] : []) {
      const root = item?.['根目录'];
      if (typeof root === 'string' && root !== '' && !roots.includes(root)) roots.push(root);
    }
    return { directory, roots };
  }

  /** 路径落在打包后的 app.asar 里：那是程序自己的只读包，不是用户的资料。 */
  function insideAppArchive(path) {
    return /[\\/]app\.asar(?:[\\/]|$)/iu.test(path);
  }

  function within(root, path) {
    const rel = relative(root, path);
    return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
  }
  /**
   * 一段命中所在的目录，和扫文件那侧算 dir 的算法一样：相对所在范围根目录，
   * '.' 记空、去掉开头 './'、路径分隔符统一成 /。带目录筛选时要靠它认位置。
   */
  function dirOfPath(root, path) {
    const id = relative(root, path).split(sep).join('/');
    const parent = dirname(id);
    return parent === '.' ? '' : parent.replace(/^\.\//u, '');
  }

  function titlePathOf(row) {
    try {
      const value = JSON.parse(String(row['标题路径'] ?? ''));
      if (Array.isArray(value) && value.length > 0) return value.map((item) => String(item));
    } catch {
      // 老库没写 JSON 列，退回文本列。
    }
    const text = String(row['标题路径文本'] ?? '');
    return text === '' ? [String(row['标题'] ?? '')] : text.split(' > ');
  }

  /** 索引段的笔记名：一级标题优先，没有就用文件名，和扫图那路的 noteTitle 一个口径。 */
  function noteTitleFromHit(hit, path) {
    const pathParts = titlePathOf(hit);
    for (const part of pathParts) {
      if (part !== '') return part;
    }
    const heading = String(hit['标题'] ?? '');
    if (heading !== '' && Number(hit['标题层级'] ?? 0) === 1) return heading;
    const name = basename(path);
    const extension = extname(name);
    return extension === '' ? name : name.slice(0, -extension.length);
  }

  /**
   * 把 MCP 的筛选字段换成 sqlite 索引的筛选条件。
   * dir 不交给 SQLite：库里的「相对目录」相对每个索引范围根（docs/代码结构 范围下只记「插件」），
   * 而用户给的 dir 相对顶层锚点（docs/代码结构、记忆仓库根），交给库里筛会整批落空；
   * 目录筛选在 indexedPassages 里按绝对路径前缀做，这里只送标题路径和标签。
   */
  function sqlFiltersOf(filters) {
    const fields =
      filters !== null && typeof filters === 'object' && !Array.isArray(filters) ? filters : {};
    const sql = {};
    if (typeof fields.heading === 'string' && fields.heading !== '')
      sql.标题关键词 = fields.heading;
    if (Array.isArray(fields.tags) && typeof fields.tags[0] === 'string' && fields.tags[0] !== '')
      sql.标签名 = fields.tags[0];
    return Object.keys(sql).length === 0 ? {} : { 筛选: sql };
  }

  /**
   * 查 apps/知识库 的 sqlite 索引：字面加文件名标题融合；索引不在或读不了就交回 null。
   * skipRefresh 为真时跳过建索引：调用方（findPassages）已经带时限地刷新过，
   * 这里再无条件刷新会把一次搜索建两次索引，间隔为 0 时尤其明显。
   */
  async function indexedPassages(question, limit, filters, skipRefresh = false) {
    // 先按需建一次增量索引：新加、改过、删掉的笔记这次搜索就看得到；
    // 等在途的那次最多 10 秒，等不到照读老库，建库继续在后台跑。
    if (skipRefresh !== true) {
      await withDeadline('刷新索引', refreshKnowledgeIndex(), indexWaitMs());
    }
    try {
      // 插件不直接碰 fs：用 ctx.fs 的 size 试探索引库在不在。
      await openFs({ readonlyAllow: [knowledgeIndexFile] }).size(knowledgeIndexFile);
    } catch {
      return null;
    }
    let opened;
    try {
      const [sqlite, embedded] = await Promise.all([
        import('../../../apps/知识库/src/sqlite.ts'),
        import('../../../apps/知识库/src/嵌入.ts'),
      ]);
      opened = sqlite.打开索引数据库(knowledgeIndexFile);
      // 带 dir 时不把前缀下推给 SQLite（口径不同会全空），改取足候选，在插件侧按绝对路径筛。
      const hasDir = typeof filters?.dir === 'string' && filters.dir !== '';
      const hits = await embedded.搜索混合(opened.db, {
        查询词: question,
        嵌入函数: undefined,
        上限: hasDir ? Math.max(limit, 500) : limit,
        ...sqlFiltersOf(filters),
      });
      const { directory, roots } = await knowledgeScope();
      const 范围根 = [
        ...new Set([directory, ...roots].filter((root) => typeof root === 'string' && root !== '')),
      ];
      const 锚点 = knowledgeDirAnchorsOf(范围根);
      const 候选 = [];
      for (const hit of hits) {
        const path = String(hit['文件路径'] ?? '');
        // 和扫文件那侧一样先按资料文件夹再按各范围根目录找，先命中的那个就是算 dir 的基准。
        const root = 范围根.find((item) => within(item, path));
        if (root === undefined) continue;
        候选.push({ hit, path, root });
      }
      // 索引可能还没刷到最新（间隔内不重建），文件可能已被删：按路径批量查一遍，没了的丢掉。
      const scoped = openFs({
        readonlyAllow: [...new Set(候选.map((item) => item.path))],
      });
      const 还在 = await Promise.all(
        候选.map(async (item) => {
          try {
            await scoped.size(item.path);
            return true;
          } catch {
            return false;
          }
        }),
      );
      const passages = [];
      候选.forEach((item, index) => {
        if (!还在[index]) return;
        const hit = item.hit;
        passages.push({
          path: item.path,
          // 出处要「笔记名 · 小标题 · 行号」，不能再让两处都填最深层标题。
          title: noteTitleFromHit(hit, item.path),
          heading: String(hit['标题'] ?? ''),
          dir: hasDir
            ? userDirOf(锚点, item.path, String(filters?.dir ?? ''))
            : dirOfPath(item.root, item.path),
          titlePath: titlePathOf(hit),
          tags: Array.isArray(hit['标签列表']) ? hit['标签列表'] : [],
          startLine: Number(hit['起始行'] ?? 0),
          endLine: Number(hit['结束行'] ?? 0),
          text: String(hit['内容'] ?? ''),
          deprecated: sqlite.是否降权(hit),
          // 按词兜底召回的命中带弱标记；决定要不要扩词补搜时只数强命中。
          弱命中: hit['弱命中'] === true,
          score: Number(hit['分值'] ?? 0),
          // 命中词下面只给最终交回的几段补；先占位成数组，界面读 matched.length 不会崩。
          matched: [],
        });
      });
      // 标题路径、标签在 SQL 里筛过；dir 用用户口径在这里筛，标签多值时逐项验。
      const kept = filterKnowledgePassagesFromSearch(passages, filters);
      // 命中词只在最终交回的这几段上算（limit 以内），不在全量候选上算，免得拖慢搜索。
      // 字面索引那路原先一律给空数组，界面就把靠关键词搜到的段落都标成「按意思找到的」。
      return kept.slice(0, limit).map((passage) => ({
        ...passage,
        matched: passageMatchedTerms(question, `${passage.title}\n${passage.text}`),
      }));
    } catch {
      return null;
    } finally {
      if (opened !== undefined) opened.db.close();
    }
  }

  /**
   * 扩词后的词逐个检索再合并：合成一句查会按「这些词都在同一段里」去找，
   * 只要有一个词库里没有就一条都命不中（2026-12-12 实测：带目录筛选问「测过的东西怎么记账」，
   * 字面一条没有，模型给的词也因为合成一句查而补不上）。
   * 预算到了就把已经查到的先交回，不白跑；索引这次搜索开头已经刷过，这几路不再各刷一遍。
   */
  async function 逐词检索(词表, limit, filters, 截止毫秒) {
    const 合并 = [];
    const 见过 = new Set();
    let 截断 = false;
    for (const 词 of 词表) {
      if (Date.now() > 截止毫秒) {
        截断 = true;
        break;
      }
      const hits = await indexedPassages(词, limit, filters, true);
      if (hits === null) continue;
      for (const item of hits) {
        const key = `${item.path}:${item.startLine}`;
        if (见过.has(key)) continue;
        见过.add(key);
        合并.push(item);
      }
    }
    return { passages: 合并, 截断 };
  }

  /** 索引命中走和扫图同一套筛选口径：dir/heading/tags 都在插件侧做，和 SQL 兜底互为补充。 */
  function filterKnowledgePassagesFromSearch(passages, filters) {
    const fields = knowledgeFilterFields(filters);
    if (Object.keys(fields).length === 0) return passages;
    return passages.filter((passage) => {
      if (fields.dir !== undefined) {
        const dir = String(passage.dir ?? '')
          .split('\\')
          .join('/')
          .replace(/^\.\//u, '');
        if (dir !== fields.dir && !dir.startsWith(fields.dir + '/')) return false;
      }
      if (fields.heading !== undefined) {
        const titlePath = Array.isArray(passage.titlePath)
          ? passage.titlePath.join(' > ')
          : String(passage.heading ?? '');
        if (!titlePath.includes(fields.heading)) return false;
      }
      if (fields.tags !== undefined) {
        const tags = Array.isArray(passage.tags) ? passage.tags : [];
        if (!fields.tags.every((tag) => tags.includes(tag))) return false;
      }
      return true;
    });
  }

  /** 读原文要在所有配置范围里找节点：把各范围的扫描图并起来，同一路径只留一份。 */
  let mcpGraphRefreshInFlight = null;
  async function mcpGraph(directory) {
    if (
      !disposed &&
      mcpGraphCache !== null &&
      mcpGraphCache.directory === directory &&
      Date.now() - mcpGraphCache.at < KNOWLEDGE_GRAPH_TTL_MS
    ) {
      return mcpGraphCache.graph;
    }
    if (mcpGraphRefreshInFlight !== null) return mcpGraphRefreshInFlight;
    const running = (async () => {
      const { roots } = await knowledgeScope();
      const scanRoots = [
        ...new Set([directory, ...roots].filter((root) => typeof root === 'string' && root !== '')),
      ];
      const scoped = adaptFs(openFs({ readonlyAllow: scanRoots }));
      const graphs = await Promise.all(scanRoots.map((root) => scanKnowledgeGraph(root, scoped)));
      const nodes = [];
      const seen = new Set();
      graphs.forEach((graph, index) => {
        for (const node of graph.nodes) {
          if (seen.has(node.path)) continue;
          seen.add(node.path);
          nodes.push({ ...node, id: index + ':' + node.id });
        }
      });
      const graph = { nodes, links: [] };
      if (!disposed) mcpGraphCache = { directory, at: Date.now(), graph };
      return graph;
    })()
      .catch(() => mcpGraphCache?.graph ?? { nodes: [], links: [] })
      .finally(() => {
        mcpGraphRefreshInFlight = null;
      });
    mcpGraphRefreshInFlight = running;
    return running;
  }

  /** 只想给回包补一句「有几篇没进搜索」时用：有现成缓存就拿，绝不为了一句话现扫整张图。 */
  async function mcpGraphIfCached(directory) {
    if (
      !disposed &&
      mcpGraphCache !== null &&
      mcpGraphCache.directory === directory &&
      Date.now() - mcpGraphCache.at < KNOWLEDGE_GRAPH_TTL_MS
    ) {
      return mcpGraphCache.graph;
    }
    return null;
  }

  /**
   * 段落统一整形：字面索引、按词扫图、按意思找三路回来的段落口径不一样
   * （字面索引那路原先连 matched 都没有，界面读 passage.matched.length 直接抛错）。
   * 出口这里把必有字段补齐、matched 一律是字符串数组；多出来的字段（弱命中这类）原样留着。
   */
  function shapedPassages(list) {
    if (!Array.isArray(list)) return [];
    const 文字 = (value) => (typeof value === 'string' ? value : '');
    const 行号 = (value) => (Number.isInteger(value) && value >= 0 ? value : 0);
    return list.map((item) => {
      const passage = isRecord(item) ? item : {};
      const titlePath = Array.isArray(passage.titlePath)
        ? passage.titlePath.map(文字).filter((part) => part !== '')
        : [];
      // 出处统一：篇名取标题路径第一级，小标题取最后一级。字面索引那路只记了最深层标题
      // （「番茄第 1 茬」），扫图那路带完整路径（「菜园笔记 1 > 番茄第 1 茬」）；两路合并去重时
      // 保留的是字面索引那份，界面拼【序号】时篇名就丢了。出口按标题路径补齐，同一段不管
      // 从哪路来出处都一样（2026-12-12「再多找」后【1】丢篇名）。
      const 篇名 =
        titlePath[0] ??
        (文字(passage.title) !== ''
          ? 文字(passage.title)
          : basename(文字(passage.path)).replace(/\.[^.]+$/u, ''));
      const 小标题 = titlePath.length > 1 ? titlePath[titlePath.length - 1] : 文字(passage.heading);
      return {
        ...passage,
        path: 文字(passage.path),
        title: 篇名,
        heading: 小标题,
        dir: 文字(passage.dir),
        titlePath,
        tags: Array.isArray(passage.tags)
          ? passage.tags.filter((tag) => typeof tag === 'string')
          : [],
        startLine: 行号(passage.startLine),
        endLine: 行号(passage.endLine),
        text: 文字(passage.text),
        deprecated: passage.deprecated === true,
        score: Number.isFinite(passage.score) ? passage.score : 0,
        matched: Array.isArray(passage.matched)
          ? passage.matched.filter((term) => typeof term === 'string')
          : [],
      };
    });
  }

  /** 一次搜索先走毫秒级 SQLite 字面加标题索引；命中太少或带 smart 时按需扩词重排，向量仍是选填。 */
  async function findPassages(directory, question, values, limit, filters, options = {}) {
    // 新一轮搜索：上一轮推不出来记的失败标记清掉，允许再推一次。
    repoRootInferFailedThisSearch = false;
    const wanted = limit ?? SEARCH_DEFAULT;
    const candidateLimit = Math.max(wanted, LITERAL_HIT_THRESHOLD);
    // 各步耗时（毫秒）：增量索引、字面检索、模型，随回包一起交回；超时步记在 timedOut 里。
    const timings = { indexMs: 0, literalMs: 0, modelMs: 0, timedOut: [] };
    let modelNote = '';
    // 模型那半失败的具体原因：HTTP 几、请求怎么失败、回话哪里不对，写进说明和调用日志。
    let modelFailure = '';
    const 记模型失败 = (reason) => {
      if (modelFailure !== '') return;
      const 文字 = typeof reason === 'string' ? reason.trim() : '';
      if (文字 !== '') modelFailure = 文字;
    };
    const timeoutNotes = [];
    // 整次搜索封顶：每一步的时限按剩余预算收紧，预算用完就不再等这步。
    // 成员会话经 MCP 搜时传更短的预算（3.5 秒），到点按字面结果交；界面里的搜索仍用全局预算。
    const wantedBudget =
      Number.isFinite(options.budgetMs) && options.budgetMs > 0
        ? Math.min(options.budgetMs, searchBudgetMs())
        : searchBudgetMs();
    const budgetEnd = Date.now() + wantedBudget;
    const budgetOf = (cap) => Math.max(0, Math.min(cap, budgetEnd - Date.now()));
    /** 记一步超时：步骤名和等了多久写进 timings，说明里同一步只记一句。 */
    const noteTimeout = (step, waitedMs) => {
      timings.timedOut.push({ step, waitedMs });
      if (!timeoutNotes.some((note) => note.startsWith(`${step}超时`))) {
        timeoutNotes.push(`${step}超时，按字面结果`);
      }
    };
    /** 回包上的说明：模型那半用原有两句，其余超时步逐句拼上。 */
    const noteOf = () => [modelNote, ...timeoutNotes].filter((item) => item !== '').join('；');

    // 增量索引：按需刷新字面索引库，按修改时间加大小只补变了的；最多等 10 秒，等不到照读老库。
    const indexStart = Date.now();
    const refreshed = await withDeadline(
      '刷新索引',
      refreshKnowledgeIndex(),
      budgetOf(indexWaitMs()),
    );
    timings.indexMs = Date.now() - indexStart;
    if (isDeadline(refreshed)) noteTimeout('刷新索引', refreshed.waitedMs);

    // 字面检索：SQLite 全文加标题索引。
    const literalStart = Date.now();
    const indexedWait = await withDeadline(
      '字面检索',
      indexedPassages(question, candidateLimit, filters, true),
      budgetOf(literalWaitMs()),
    );
    timings.literalMs = Date.now() - literalStart;
    const indexed = isDeadline(indexedWait) ? null : indexedWait;
    if (isDeadline(indexedWait)) noteTimeout('字面检索', indexedWait.waitedMs);

    // 取对话模型：配不上或这一步超时都只按字面找。
    const targetWait = await withDeadline(
      '取对话模型',
      chatTargetOf(values),
      budgetOf(chatTargetWaitMs()),
    );
    const chatTarget = isDeadline(targetWait) ? null : targetWait;
    if (isDeadline(targetWait)) noteTimeout('取对话模型', targetWait.waitedMs);

    const semanticOn = semanticChoice(values) !== null;
    // 兜底召回只沾零星字窗的弱命中不算数：口语问句照样要走扩词补搜和重排。
    const 强命中数 = indexed === null ? 0 : indexed.filter((item) => item.弱命中 !== true).length;
    const needChat =
      chatTarget !== null &&
      indexed !== null &&
      (options.smart === true || 强命中数 < LITERAL_HIT_THRESHOLD);
    let passages = [];
    let usedChat = false;
    let modelTimedOut = false;
    if (needChat) {
      // 扩词加挑段共用一段模型预算：预算一到整个中断，超时或出错退回字面结果。
      // 模型调用也走带时限的小函数：就算请求不响应中断，也不会把搜索拖住。
      const controller = new globalThis.AbortController();
      const modelStart = Date.now();
      // 这两句只给说明用：模型扩没扩出词、是不是因为没候选段才没让模型排序。
      let 有扩词 = false;
      let 没候选 = false;
      const budgetTimer = globalThis.setTimeout(() => {
        modelTimedOut = true;
        controller.abort();
      }, chatTimeoutMs());
      try {
        const termsWait = await withDeadline(
          '模型调用',
          expandQuery(question, chatTarget, {
            fetch: chatFetch(),
            hostCall: hostModelCall,
            timeoutMs: chatTimeoutMs(),
            signal: controller.signal,
            onFailure: 记模型失败,
          }),
          budgetOf(chatTimeoutMs()),
        );
        let terms = null;
        if (isDeadline(termsWait)) {
          modelTimedOut = true;
          timings.timedOut.push({
            step: '模型调用',
            waitedMs: termsWait.waitedMs,
          });
        } else if (Array.isArray(termsWait)) {
          terms = termsWait;
        }
        const pool = [...indexed];
        if (Array.isArray(terms) && terms.length > 0) {
          有扩词 = true;
          const 扩词开始 = Date.now();
          const extraWait = await withDeadline(
            '字面检索',
            逐词检索(terms, candidateLimit, filters, Date.now() + budgetOf(literalWaitMs())),
            budgetOf(literalWaitMs()),
          );
          if (isDeadline(extraWait)) {
            noteTimeout('字面检索', extraWait.waitedMs);
          } else {
            if (extraWait.截断 === true) noteTimeout('字面检索', Date.now() - 扩词开始);
            const seen = new Set(pool.map((item) => `${item.path}:${item.startLine}`));
            for (const item of extraWait.passages) {
              const key = `${item.path}:${item.startLine}`;
              if (!seen.has(key)) {
                seen.add(key);
                pool.push(item);
              }
            }
          }
        }
        // 没有候选段就别让模型排序：没东西可排它不会失败，写成「模型出错」会把人引到错的地方。
        if (pool.length === 0) {
          没候选 = true;
        } else {
          const rankedWait = await withDeadline(
            '模型调用',
            rerankPassages(pool.slice(0, KNOWLEDGE_RERANK_CANDIDATES), question, chatTarget, {
              fetch: chatFetch(),
              hostCall: hostModelCall,
              timeoutMs: chatTimeoutMs(),
              topN: wanted,
              signal: controller.signal,
              onFailure: 记模型失败,
            }),
            budgetOf(chatTimeoutMs()),
          );
          if (isDeadline(rankedWait)) {
            modelTimedOut = true;
            timings.timedOut.push({
              step: '模型调用',
              waitedMs: rankedWait.waitedMs,
            });
          } else if (rankedWait?.ok === true) {
            passages = rankedWait.passages;
            usedChat = true;
          } else if (typeof rankedWait?.reason === 'string') {
            记模型失败(rankedWait.reason);
          }
        }
      } catch (error) {
        // 模型那半绝不往外抛；这里兜底，命中照字面结果来。
        // 抛出来的异常也要留下原因：只写「模型出错」查不出是哪一步、为什么
        //（2026-12-12 实测：这一路的日志里 modelError 是空的）。
        记模型失败(
          `模型调用抛出异常：${redact(error instanceof Error ? error.message : String(error))}`,
        );
      } finally {
        globalThis.clearTimeout(budgetTimer);
        timings.modelMs = Date.now() - modelStart;
      }
      // 界面说明保持原来的短句；具体原因走 modelError 字段写进日志，查错时能看清是哪一步失败。
      if (!usedChat) {
        if (没候选 && modelFailure === '' && !modelTimedOut) {
          // 模型没出错，只是没东西可排：说明照实写，别让人去查模型。
          modelNote = 有扩词
            ? '扩词后仍没检索到候选段，模型没参与排序'
            : '没检索到候选段，模型没参与排序';
        } else {
          modelNote = modelTimedOut ? '模型超时，按字面结果' : '模型出错，按字面结果';
        }
        const emptyNote = emptyReplyNote(modelFailure);
        if (emptyNote !== '') modelNote = emptyNote;
      }
    }
    if (passages.length === 0) passages = (indexed ?? []).slice(0, wanted);
    if (!semanticOn) {
      if (passages.length === 0) {
        // 索引一条都没命中时才退回扫图找一次（无筛选的普通搜索）；带 dir/heading/tags 的搜索
        // 全在索引里筛，不靠这里兜底，也就不会等整张扫描图。有现成旧图就直接用（过期时后台刷新）。
        const hasFilters =
          filters !== null && typeof filters === 'object' && Object.keys(filters).length > 0;
        const ready = hasFilters
          ? await graphIfReady(directory)
          : await getKnowledgeGraph(directory, true);
        if (ready !== null) {
          passages = searchPassages(question, {
            graph: ready,
            limit: 20,
            ...(filters ?? {}),
          }).slice(0, wanted);
        } else if (hasFilters) {
          primeGraphInBackground(directory);
        }
      }
      return {
        passages: shapedPassages(passages),
        semantic: { state: 'off' },
        mode: usedChat ? MODE_CHAT : MODE_LITERAL,
        timings,
        ...(modelFailure === '' ? {} : { modelError: modelFailure }),
        ...(noteOf() === '' ? {} : { note: noteOf() }),
      };
    }
    // 选了向量模型：字面（或扩词后的）和语义两路按倒数排名合并。
    // 扫过的目录过期也照用旧图、后台补刷新，本次不等；从没扫过才让语义记 failed，字面照回。
    const graph = await graphIfReady(directory);
    if (graph === null) primeGraphInBackground(directory);
    const keyword =
      graph === null ? [] : searchPassages(question, { graph, limit: 20, ...(filters ?? {}) });
    const base =
      passages.length > 0 ? passages : indexed !== null && indexed.length > 0 ? indexed : keyword;
    const semantic =
      graph === null
        ? {
            passages: [],
            status: {
              state: 'failed',
              reason: '资料还在后台整理，这次先按字面找了，等几秒再问就能按意思找',
            },
          }
        : await semanticPassages(question, graph, values);
    // 取段的键：字面索引那路路径用正斜杠、扫图那路用反斜杠，正文也可能一边带标题一边只有标题
    // （按意思找的段从字面索引取 key、按扫图取文本）。只按字面拼串比，同一段会被当成两段各占一个名额，
    // 一页名额被占光，只写「西红柿」的那段就挤不进来（2026-12-11「再多找」回归）。
    // 只按「同一篇的同一行」认：路径归一斜杠、Windows 压小写（短名长名两种写法也算同一篇）。
    const 段键 = (passage) => {
      let path = typeof passage?.path === 'string' ? passage.path.replace(/\\/gu, '/') : '';
      if (process.platform === 'win32') path = path.toLowerCase();
      const 行号 = Number.isInteger(passage?.startLine) ? passage.startLine : 0;
      return `${path}:${行号}`;
    };
    const deduped = [];
    const 已收 = new Set();
    for (const item of mergeByRank([base, semantic.passages], 段键)) {
      const key = 段键(item);
      if (已收.has(key)) continue;
      已收.add(key);
      deduped.push(item);
    }
    let merged = deduped.slice(0, wanted);
    // 倒数排名合并时两路都中的段分数翻倍，字面命中一多，只有按意思找得到的那段（只写「西红柿」
    // 的笔记）就挤不进前几段——「再多找」看到的全是「包含关键词」，「按意思找」等于白跑。
    // 按这次要的段数给它留位（每 5 段留 1 段），拿名次最低的那几段去换；没有这样的段就照旧。
    // 「只靠按意思找到」还要看正文有没有命中问句的词：字面索引的正文段和扫图的正文段起始行
    // 不同，按「路径:行号」比会把扫图的番茄正文段当成专属段，占满留位，只写「西红柿」的那篇
    // 反而进不来（端到端第 4 步回归）。正文命中问句词的段照旧算字面那路的，不占留位。
    const baseKeys = new Set(base.map(段键));
    const semanticOnly = semantic.passages.filter(
      (item) =>
        !baseKeys.has(段键(item)) &&
        passageMatchedTerms(question, `${item.title ?? ''}\n${item.text ?? ''}`).length === 0,
    );
    // 按意思找按分数排序，取靠前的几段留位；按语义名次先补，名次一样才看合并名次。
    const semanticRanks = new Map(semantic.passages.map((item, rank) => [段键(item), rank]));
    // 同一段正文可能在向量命中里重复出现（按正文回填时都落到第一段），先按段键去重再排名。
    const 补候选 = new Map();
    for (const item of semanticOnly) {
      const key = 段键(item);
      if (!补候选.has(key)) 补候选.set(key, item);
    }
    const 补进来 = [...补候选.values()]
      .sort(
        (left, right) =>
          (semanticRanks.get(段键(left)) ?? 0) - (semanticRanks.get(段键(right)) ?? 0),
      )
      .slice(0, Math.floor(wanted / SEMANTIC_ONLY_QUOTA));
    if (补进来.length > 0) {
      const 已有 = new Set(merged.map(段键));
      const 要插 = 补进来.filter((item) => !已有.has(段键(item)));
      // 从末尾换：只动名次最低、且不属于「只靠按意思找到」专属段的位；已带问句词的双向命中仍让位给留位，
      // 不把 semantic.passages 里全部向量结果都锁死，免得英语等排序把双向段挤满前几名时留位换不进去、反被 slice 截丢。
      const 语义键 = new Set(semanticOnly.map(段键));
      const 可换 = [];
      for (let index = merged.length - 1; index >= 0 && 可换.length < 要插.length; index -= 1) {
        if (!语义键.has(段键(merged[index]))) 可换.push(index);
      }
      if (要插.length > 0 && 可换.length > 0) {
        const 换位 = 可换.sort((left, right) => left - right);
        const 起点 = 换位[0];
        const 保留 = merged.filter((_item, index) => !换位.includes(index));
        merged.splice(
          0,
          merged.length,
          ...保留.slice(0, 起点),
          ...要插.slice(0, 换位.length),
          ...保留.slice(起点),
        );
      }
    }
    return {
      passages: shapedPassages(merged),
      semantic: semantic.status,
      mode: usedChat ? MODE_CHAT_VECTOR : MODE_VECTOR,
      timings,
      ...(modelFailure === '' ? {} : { modelError: modelFailure }),
      ...(noteOf() === '' ? {} : { note: noteOf() }),
    };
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

  async function search(directory, question, limit = SEARCH_DEFAULT, options = {}) {
    return tracked(async () => {
      const { values } = await getSettings();
      return findPassages(directory, question, values, limit, undefined, options);
    });
  }

  async function passages(directory, question, limit = SEARCH_DEFAULT, options = {}) {
    return tracked(async () => {
      const { values } = await getSettings();
      if (options.statusOnly === true) {
        return { passages: [], semantic: passagesStatus(values) };
      }
      return findPassages(directory, question, values, limit, undefined, options);
    });
  }

  async function recommend(path, options = {}) {
    return tracked(async () => {
      const { values } = await getSettings();
      const directory =
        typeof options.directory === 'string' && options.directory !== ''
          ? options.directory
          : textOf(values, 'knowledge.directory');
      const graph = await getKnowledgeGraph(directory, true);
      return recommendRelatedNotes(path, {
        directory,
        graph,
        realpath: knowledgeFsFor(directory).realpath,
        ...(options.limit === undefined ? {} : { limit: options.limit }),
      });
    });
  }

  async function graph(directory) {
    return tracked(() => getKnowledgeGraph(directory, true));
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

  /**
   * 记一次知识搜索：时间、谁调的、问题、筛选、limit、命中段数、模式、命中的文件。
   * 在线和离线写同一份格式，落在插件数据目录 知识日志/调用.jsonl；写日志出错不动搜索结果。
   */
  /** 日志写不进去不能拖累搜索，但要发一条提醒，别让没记上悄悄过去。 */
  function warnKnowledgeLog(error) {
    const reason = error instanceof Error ? error.message : String(error);
    const message = `资料库搜索日志没写成，这次搜索没记进日志：${reason}`;
    if (typeof ctx?.emit === 'function') {
      ctx.emit(KNOWLEDGE_LOG_ERROR_EVENT, {
        type: KNOWLEDGE_LOG_ERROR_EVENT,
        pluginId: 'knowledge',
        message,
      });
    }
  }

  async function appendKnowledgeLog(line) {
    if (typeof resources?.dataDir !== 'string' || resources.dataDir === '') return;
    const logDir = join(resources.dataDir, '知识日志');
    const logFile = join(logDir, '调用.jsonl');
    const rotatedFile = join(logDir, '调用.1.jsonl');
    try {
      const scoped = openFs();
      await scoped.mkdir(logDir);
      // 写前看大小：超限先把当前日志轮转掉，再追加这一行，新文件从这行开始。
      let size = 0;
      try {
        size = await scoped.size(logFile);
      } catch {
        // 文件还不存在（或读不到大小）按 0 算，直接追加。
      }
      if (size > KNOWLEDGE_LOG_MAX_BYTES) {
        await scoped.remove(rotatedFile, { force: true }); // 旧的先删，只留一份。
        await scoped.rename(logFile, rotatedFile);
      }
      await scoped.appendText(logFile, line);
    } catch (error) {
      warnKnowledgeLog(error);
    }
  }

  /**
   * 资料库调用用量：搜索、读原文各记一行，落在风数据文件夹 缓存/日志/资料库调用-<日期>.jsonl，
   * 和离线直查那份同一份格式（apps/知识库/src/用量.ts 汇总）。
   * 数据文件夹的算法和索引库一致：FENG_DATA_DIR 优先，其次插件数据目录往上三层。
   * 调用方只能记「在线」：成员编号只在各家会话的 MCP 进程里，插件这一侧拿不到。
   * 写不进去不拖累搜索，也不发提醒（用量是旁路，不是用户要看的结果）。
   */
  async function appendUsageLog({ fileName, line }) {
    const fromEnv =
      typeof process.env['FENG_DATA_DIR'] === 'string' ? process.env['FENG_DATA_DIR'].trim() : '';
    const pluginDataDir = typeof resources?.dataDir === 'string' ? resources.dataDir.trim() : '';
    const root =
      fromEnv !== ''
        ? resolve(fromEnv)
        : pluginDataDir !== ''
          ? resolve(pluginDataDir, '..', '..', '..')
          : join(KNOWLEDGE_BASE_ROOT, '运行数据');
    const logDir = join(root, '缓存', '日志');
    const scoped = openFs({ allow: [logDir] });
    await scoped.mkdir(logDir);
    await scoped.appendText(join(logDir, fileName), line);
  }

  /** 从命令里取筛选条件，只记有值的；日志照原样记，不在这里校验。 */
  function knowledgeLogFilters(command) {
    const filters = {};
    if (typeof command.dir === 'string' && command.dir !== '') filters.dir = command.dir;
    if (typeof command.heading === 'string' && command.heading !== '')
      filters.heading = command.heading;
    if (Array.isArray(command.tags))
      filters.tags = command.tags.filter((tag) => typeof tag === 'string');
    return filters;
  }

  /** 各家 AI 经任务那条线查知识库：搜索笔记、读原文，只读设置里的知识目录。 */
  function mcp(command) {
    // 命令进插件的时刻：到搜索真正开始时这段是排队（设置、目录），整次时长到写日志为止。
    const receivedAt = Date.now();
    let queueMs = 0;
    let graphMs = 0;
    // 搜索原始回包里的 timings（含超时步）留给日志用；MCP 回包只透出毫秒字段。
    let rawTimings = null;
    // 模型那半失败的具体原因也留给日志。
    let rawModelError = '';
    const handled = handleKnowledgeMcp(command, {
      directory: async () => {
        const { values } = await getSettings();
        const value = values['knowledge.directory'];
        return typeof value === 'string' && isAbsolute(value) ? value : null;
      },
      graph: async (directory) => {
        const started = Date.now();
        // 读原文必须落在真的扫描节点上，可以等后台那次；搜索一律只拿现成图。
        if (command.op !== 'search') {
          const graph = await mcpGraph(directory);
          graphMs += Date.now() - started;
          return graph;
        }
        const ready = mcpGraphIfCached(directory);
        graphMs += Date.now() - started;
        if (ready !== null) return ready;
        primeGraphInBackground(directory);
        return null;
      },
      graphIfCached: mcpGraphIfCached,
      search: async (directory, question, limit, filters, options) => {
        queueMs = Date.now() - receivedAt;
        const found = await findPassages(
          directory,
          question,
          (await getSettings()).values,
          limit,
          filters,
          options,
        );
        rawTimings = isRecord(found?.timings) ? found.timings : null;
        rawModelError = typeof found?.modelError === 'string' ? found.modelError : '';
        return found;
      },
      validate: async (directory, node) => {
        const { roots } = await knowledgeScope();
        const scoped = adaptFs(openFs({ readonlyAllow: roots }));
        return createKnowledgeFileValidator(
          {
            directory: () => directory,
            roots: () => roots,
            indexed: () => new Set([node]),
          },
          {
            realpath: scoped.realpath,
            // ScopedFs 不暴露链接信息；扫描阶段已跳过符号链接，read 落到的都是普通文件。
            lstat: async () => ({ isSymbolicLink: () => false }),
          },
        )(node);
      },
      readFile: async (path) => {
        const { roots } = await knowledgeScope();
        return openFs({ readonlyAllow: roots }).readText(path);
      },
      // 调用方只能记「在线」：成员编号只在各家会话的 MCP 进程里，插件这一侧拿不到。
      usageCaller: '在线',
      recordUsage: appendUsageLog,
      platform: process.platform,
    });
    // 只有搜索记日志；读原文是顺带的读文件，不算一次知识搜索。
    if (command.op !== 'search') return handled;
    return handled.then(
      async (result) => {
        const passages = Array.isArray(result?.passages) ? result.passages : [];
        await appendKnowledgeLog(
          `${JSON.stringify({
            time: new Date().toISOString(),
            caller: '在线',
            question: redact(String(command.question ?? '')),
            filters: knowledgeLogFilters(command),
            limit: command.limit ?? SEARCH_DEFAULT,
            hits: passages.length,
            mode: String(result?.mode ?? ''),
            files: passages
              .map((passage) => String(passage.file ?? ''))
              .filter((file) => file !== ''),
            // 各步耗时和超时步（步骤名、等了多久）随日志一起记下。
            // queuedMs=收到命令到开始搜索（含前面的排队），graphMs=扫图，totalMs=整次。
            timings: {
              ...(isRecord(rawTimings)
                ? rawTimings
                : isRecord(result?.timings)
                  ? result.timings
                  : {}),
              queuedMs: queueMs,
              graphMs,
              totalMs: Date.now() - receivedAt,
            },
            ...(typeof result?.note === 'string' && result.note !== ''
              ? { note: result.note }
              : {}),
            ...(rawModelError === '' ? {} : { modelError: rawModelError }),
          })}\n`,
        );
        return result;
      },
      async (error) => {
        // 搜索报错或超时也记一行，别让失败的搜索在日志里凭空消失。
        await appendKnowledgeLog(
          `${JSON.stringify({
            time: new Date().toISOString(),
            caller: '在线',
            question: redact(String(command.question ?? '')),
            filters: knowledgeLogFilters(command),
            limit: command.limit ?? SEARCH_DEFAULT,
            hits: 0,
            mode: '',
            files: [],
            error: redact(error instanceof Error ? error.message : String(error)),
          })}\n`,
        );
        throw error;
      },
    );
  }

  /** 问答与扩词、挑段共用同一位主力对话模型；原文先经 @feng/redact 打码再发。 */
  async function ask(question, passages) {
    return tracked(async () => {
      const { values } = await getSettings();
      const target = await chatTargetOf(values);
      if (target === null) {
        return {
          ok: false,
          answer: '',
          reason: '还没配知识库问答用的主力对话模型',
        };
      }
      const clean = Array.isArray(passages)
        ? passages.map((item) => ({ text: redact(String(item?.text ?? '')) }))
        : [];
      return answerQuestion(question, clean, target, {
        fetch: chatFetch(),
        hostCall: hostModelCall,
        timeoutMs: chatTimeoutMs(),
      });
    });
  }

  const service = { search, passages, recommend, graph, images, mcp, ask };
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

  // 定期清掉过期的 MCP 扫描图；资料库搜索用的 graphCache 保留旧图给按意思找，卸载时一并清掉。
  const cacheTimer = globalThis.setInterval(() => {
    if (disposed) return;
    // 不再按 TTL 清 graphCache：搜索按意思找认「这个目录扫过」，清掉后即使后台在重扫，
    // 下一次搜索也会误当从没扫过而整条路退化成只按字面找（2026-12-11「再多找」回归）。
    // 图只在刷新成功时换新、卸载时清空，过期状态由 graphIfReady 记在后台刷新里。
    if (mcpGraphCache !== null && Date.now() - mcpGraphCache.at >= KNOWLEDGE_GRAPH_TTL_MS) {
      mcpGraphCache = null;
    }
  }, KNOWLEDGE_CACHE_SWEEP_MS);

  return () => {
    if (disposed) return;
    disposed = true;
    globalThis.clearInterval(cacheTimer);
    graphCache = null;
    graphCacheReal = null;
    graphCacheRealPending = null;
    mcpGraphCache = null;
    passageKeysCache = new WeakMap();
    // 卸载后不再建库：清掉节流时间和在途记录，之后进到搜索也直接返回。
    indexRefreshedAt = 0;
    indexRefreshInFlight = null;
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
