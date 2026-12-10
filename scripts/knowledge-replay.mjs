#!/usr/bin/env node
/**
 * 资料库回放评测：把「调用.jsonl」里的真实问句，在本进程用资料库插件现成的搜索函数
 * （plugins/knowledge/server/knowledge-search.mjs 的 searchPassages/filterKnowledgePassages，
 * 加 apps/知识库 的 SQLite 字面检索）对本机现有索引和资料文件夹重放；
 * 筛选在索引里做，和插件一样不为带筛选的问句等扫描图。
 * 只读：不写任何数据、不连基座、不读用户凭据；模型那步默认跳过，加 --带模型 按 knowledge.chatModel
 * 真正走扩词重排，沿用插件的解析、超时和打码；本机模型地址密钥只从本机配置读进内存。
 * 用法：node scripts/knowledge-replay.mjs [--数据 目录] [--自 日期] [--带模型] [--句数 条数]
 *                                        [--字面超时 毫秒] [--扫描超时 毫秒]
 */
import { existsSync, readFileSync } from 'node:fs';
import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  KNOWLEDGE_CHAT_REUSE_FENG,
  KNOWLEDGE_CHAT_SETTING_KEY,
  MODEL_SERVICES_SETTING_KEY,
  normalizeBaseUrl,
  parseModelServices,
  resolveModelChoice,
} from '@feng/contracts';

const FENG_ROOT = fileURLToPath(new URL('..', import.meta.url));

/** 默认从 12-08 起：用户要评测的那批在线调用从这天开始。 */
export const REPLAY_SINCE = '2026-12-08';
/** 默认数据目录，用 FENG_DATA_DIR 指定；命令行 --数据 可覆盖。 */
export const DEFAULT_DATA_DIR = '';
/** 字面检索、扫描图的默认等待上限（毫秒）；扫描图沿用管道两分钟超时那档。 */
export const LITERAL_TIMEOUT_MS = 15_000;
export const GRAPH_TIMEOUT_MS = 120_000;
/** 搜索默认条数，和插件一致。 */
const SEARCH_DEFAULT = 5;

/** 两份调用日志：插件数据目录那份（在线）和数据目录根那份（离线）。 */
export function logPathsOf(dataDir) {
  return [
    join(dataDir, '设置', '插件数据', 'knowledge', '知识日志', '调用.jsonl'),
    join(dataDir, '知识日志', '调用.jsonl'),
  ];
}

/** 解析一行日志；空行、坏行、没问句的都跳过。 */
export function parseReplayLine(line) {
  if (typeof line !== 'string' || line.trim() === '') return null;
  let value;
  try {
    value = JSON.parse(line.trim());
  } catch {
    return null;
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  if (typeof value['question'] !== 'string' || value['question'].trim() === '') return null;
  return value;
}

/** 归一化筛选字段，去重时按它算键；顺序固定，多个标签也按写入顺序固定。 */
export function normalizeFilters(filters) {
  const src =
    filters !== null && typeof filters === 'object' && !Array.isArray(filters) ? filters : {};
  const out = {};
  if (typeof src['dir'] === 'string' && src['dir'].trim() !== '') {
    out.dir = portable(src['dir'].trim()).replace(/^\.\//u, '').replace(/\/+$/u, '');
  }
  if (typeof src['heading'] === 'string' && src['heading'].trim() !== '') {
    out.heading = src['heading'].trim();
  }
  if (Array.isArray(src['tags'])) {
    const tags = src['tags']
      .filter((tag) => typeof tag === 'string' && tag.trim() !== '')
      .map((tag) => tag.trim());
    if (tags.length > 0) out.tags = tags;
  }
  return out;
}

/** 同一问句加同一筛选算同一句；问句原样，筛选归一化后固定键序。 */
export function entryKeyOf(entry) {
  const question = String(entry?.['question'] ?? '');
  const filters = normalizeFilters(entry?.['filters']);
  const fixed = {
    ...(filters.dir !== undefined ? { dir: filters.dir } : {}),
    ...(filters.heading !== undefined ? { heading: filters.heading } : {}),
    ...(filters.tags !== undefined ? { tags: filters.tags } : {}),
  };
  return question + '\u0000' + JSON.stringify(fixed);
}

/** 问句是否带筛选：带筛选的只走索引，不等扫描图。 */
export function hasDirFilter(filters) {
  return typeof normalizeFilters(filters).dir === 'string';
}

/**
 * 读两份调用日志，按日期过滤后按「问句+筛选」去重，保留最早那条。
 * readFile/exists 可注入，方便单测用临时日志，不碰用户数据。
 */
export function collectReplayEntries(dataDir, options = {}) {
  const since = options.since ?? REPLAY_SINCE;
  const read = options.readFile ?? ((path) => readFileSync(path, 'utf8'));
  const exists = options.exists ?? existsSync;
  const seen = new Set();
  const unique = [];
  for (const path of logPathsOf(dataDir)) {
    if (!exists(path)) continue;
    let text;
    try {
      text = read(path);
    } catch {
      continue;
    }
    for (const line of String(text).split(/\r?\n/u)) {
      const entry = parseReplayLine(line);
      if (entry === null) continue;
      const day = String(entry['time'] ?? '').slice(0, 10);
      if (since !== '' && day < since) continue;
      const key = entryKeyOf(entry);
      if (seen.has(key)) continue;
      seen.add(key);
      unique.push({
        time: String(entry['time'] ?? ''),
        question: String(entry['question'] ?? ''),
        filters: normalizeFilters(entry['filters']),
        limit:
          Number.isInteger(entry['limit']) && entry['limit'] > 0 ? entry['limit'] : SEARCH_DEFAULT,
      });
    }
  }
  return unique;
}

/** 给一步加等待上限；到点回 timedOut，不抛错，量到的毫秒数是实等的时长。 */
export function withTimeout(promise, ms) {
  const start = Date.now();
  const limit = Number.isFinite(ms) && ms >= 0 ? ms : 0;
  let timer;
  return new Promise((resolve) => {
    timer = setTimeout(() => {
      resolve({ value: null, timedOut: true, ms: Date.now() - start });
    }, limit);
    Promise.resolve(promise).then(
      (value) => {
        clearTimeout(timer);
        resolve({ value, timedOut: false, ms: Date.now() - start });
      },
      () => {
        clearTimeout(timer);
        resolve({ value: null, timedOut: false, ms: Date.now() - start });
      },
    );
  });
}

const KEY_OF = (passage) =>
  String(passage?.path ?? '') +
  ':' +
  String(passage?.startLine ?? 0) +
  '-' +
  String(passage?.endLine ?? 0);

/** 字面和扫描图两路按段落去重；谁在前面谁的分保留。 */
export function mergePassages(groups) {
  const seen = new Set();
  const merged = [];
  for (const group of groups) {
    for (const passage of Array.isArray(group) ? group : []) {
      const key = KEY_OF(passage);
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(passage);
    }
  }
  return merged;
}

/** 前三条出处：相对路径加行号，和日志里的 files 同一路写法。 */
function sourceOf(passage) {
  const path = portable(String(passage?.path ?? ''));
  const start = Number(passage?.startLine ?? 0);
  const end = Number(passage?.endLine ?? 0);
  return end > start ? path + ':' + start + '-' + end : path + ':' + start;
}

/**
 * 重放一句：查字面索引；带 dir/heading/tags 的只按插件口径在索引里筛，不扫图。
 * 无筛选且字面 0 命中时才扫图；模型步默认跳过。
 * deps.literalSearch/deps.graphSearch 返回 { passages }，由调用方注入真实现或测试替身。
 */
export async function replayOne(entry, deps, options = {}) {
  const question = String(entry?.question ?? '');
  const filters = normalizeFilters(entry?.filters);
  const limit = Number.isInteger(entry?.limit) && entry.limit > 0 ? entry.limit : SEARCH_DEFAULT;
  const literalTimeout = options.literalTimeoutMs ?? LITERAL_TIMEOUT_MS;
  const graphTimeout = options.graphTimeoutMs ?? GRAPH_TIMEOUT_MS;

  const literal = await withTimeout(deps.literalSearch(question, filters, limit), literalTimeout);
  let passages = Array.isArray(literal.value?.passages)
    ? literal.value.passages.slice(0, limit)
    : [];
  const filterPassages =
    typeof deps.filterPassages === 'function' ? deps.filterPassages : (items) => items;
  let graphMs = 0;
  let graphTimedOut = false;
  const hasFilters = Object.keys(filters).length > 0;
  if (hasFilters) passages = (await filterPassages(passages, filters)).slice(0, limit);
  const needGraph = !hasFilters && passages.length === 0;
  if (needGraph && typeof deps.graphSearch === 'function') {
    const graph = await withTimeout(
      deps.graphSearch(question, filters, Math.max(limit, 20)),
      graphTimeout,
    );
    graphMs = graph.ms;
    graphTimedOut = graph.timedOut;
    if (!graph.timedOut && Array.isArray(graph.value?.passages)) {
      passages = mergePassages([passages, graph.value.passages]).slice(0, limit);
    }
  }

  let note = '';
  if (options.useModel === true && typeof options.modelPassages === 'function') {
    const model = await options.modelPassages(question, passages, filters, limit);
    if (Array.isArray(model?.passages) && model.passages.length > 0) {
      passages = model.passages.slice(0, limit);
    }
    if (typeof model?.note === 'string') note = model.note;
    if (typeof model?.modelError === 'string' && model.modelError !== '') {
      note += (note === '' ? '' : '；') + '错因：' + model.modelError;
    }
  } else if (options.useModel === true) {
    note = '模型步要基座解密钥，本脚本不连基座，没调用';
  }

  return {
    question,
    filters,
    limit,
    hits: passages.length,
    sources: passages.slice(0, 3).map(sourceOf),
    literalMs: literal.ms,
    literalTimedOut: literal.timedOut,
    graphMs,
    graphTimedOut,
    timedOut: literal.timedOut || graphTimedOut,
    ...(note !== '' ? { note } : {}),
  };
}

function median(sorted) {
  if (sorted.length === 0) return 0;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** 末尾汇总：总句数、0 命中比例、带目录 0 命中比例、字面和扫描图用时的中位数与最长。 */
export function summarize(results) {
  const list = Array.isArray(results) ? results : [];
  const zero = list.filter((row) => Number(row?.hits) === 0);
  const withDir = list.filter((row) => hasDirFilter(row?.filters));
  const dirZero = withDir.filter((row) => Number(row?.hits) === 0);
  const literalTimes = list.map((row) => Number(row?.literalMs) || 0).sort((a, b) => a - b);
  // 扫描图中位数只看真扫了图的句子，没扫的记 0 不该把尺子拉低。
  const graphTimes = list
    .map((row) => Number(row?.graphMs) || 0)
    .filter((value) => value > 0)
    .sort((a, b) => a - b);
  return {
    total: list.length,
    zero: zero.length,
    zeroRatio: list.length === 0 ? 0 : zero.length / list.length,
    withDir: withDir.length,
    dirZero: dirZero.length,
    dirZeroRatio: withDir.length === 0 ? 0 : dirZero.length / withDir.length,
    literalMedian: median(literalTimes),
    literalMax: literalTimes.length === 0 ? 0 : literalTimes[literalTimes.length - 1],
    graphMedian: median(graphTimes),
    graphMax: graphTimes.length === 0 ? 0 : graphTimes[graphTimes.length - 1],
    timedOut: list.filter((row) => row?.timedOut === true).length,
  };
}

function portable(path) {
  return path.split(sep).join('/');
}

function within(root, candidate) {
  const rel = relative(root, candidate);
  return !isAbsolute(rel) && rel !== '' && rel !== '..' && !rel.startsWith('..' + sep);
}

/** 索引库里的标题路径是 JSON 数组；老库退回文本列。 */
function titlePathOf(row) {
  try {
    const value = JSON.parse(String(row['标题路径'] ?? ''));
    if (Array.isArray(value) && value.length > 0) return value.map((item) => String(item));
  } catch {
    // 老库没写 JSON 列，退回文本列。
  }
  const text = String(row['标题路径文本'] ?? '');
  return text === '' ? [String(row['标题'] ?? '')] : text.split(' > ').filter(Boolean);
}

/** 把索引行换成搜索函数那边的段落形状；只认范围根目录里的文件。 */
function passageOf(roots, row, sqlite) {
  const path = String(row['文件路径'] ?? '');
  const root = roots.find((item) => within(item, path));
  if (root === undefined) return null;
  return {
    path,
    title: String(row['标题'] ?? ''),
    heading: String(row['标题'] ?? ''),
    dir: '',
    titlePath: titlePathOf(row),
    tags: Array.isArray(row['标签列表']) ? row['标签列表'].map(String) : [],
    startLine: Number(row['起始行'] ?? 0),
    endLine: Number(row['结束行'] ?? 0),
    text: String(row['内容'] ?? ''),
    deprecated: sqlite.是否降权(row),
  };
}

/** 把 MCP 的筛选换成 SQLite 索引的筛选条件，和插件那半一致：dir 不交给 SQLite。 */
/** 一段命中相对用户锚点的目录；和插件用同一个函数，锚点是每个范围根及其各级父目录。 */
function anchoredDir(search, roots, path, wanted) {
  const anchors = search.knowledgeDirAnchorsOf(roots.map((r) => resolve(r)));
  return search.userDirOf(anchors, path, wanted);
}

function sqlFiltersOf(filters) {
  const sql = {};
  if (typeof filters.heading === 'string' && filters.heading !== '')
    sql.标题关键词 = filters.heading;
  if (
    Array.isArray(filters.tags) &&
    typeof filters.tags[0] === 'string' &&
    filters.tags[0] !== ''
  ) {
    sql.标签名 = filters.tags[0];
  }
  return Object.keys(sql).length === 0 ? {} : { 筛选: sql };
}

/** 只读开一个 SQLite 库：不写状态、不建表、不改 journal 模式。 */
function openReadOnly(path) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    db.exec('PRAGMA busy_timeout = 3000');
  } catch {
    // 有的只读连接不接受 PRAGMA，忽略即可，readOnly 已保证不写盘。
  }
  return db;
}

/** 只读设置库取资料文件夹；值是裸路径或 JSON 字符串都认。 */
function readKnowledgeDirectory(dataDir) {
  const settings = join(dataDir, '设置', 'settings.db');
  try {
    const db = openReadOnly(settings);
    try {
      const row = db.prepare("SELECT value FROM settings WHERE key = 'knowledge.directory'").get();
      let value = typeof row?.value === 'string' ? row.value.trim() : '';
      if (value.startsWith('"')) {
        try {
          value = String(JSON.parse(value));
        } catch {
          // 不是 JSON 就按裸路径。
        }
      }
      return isAbsolute(value) ? value : null;
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

/** 只读设置库取值；值是 JSON 字符串就解一层。 */
function settingValue(db, key) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  let value = typeof row?.value === 'string' ? row.value.trim() : '';
  if (value.startsWith('"')) {
    try {
      value = String(JSON.parse(value));
    } catch {
      // 不是 JSON 就按裸值。
    }
  }
  return value;
}

/**
 * 回放时的主力对话目标：按 knowledge.chatModel 的设置取值（空项按默认 feng），
 * 'feng' 读「设置/风/设置.json」复用风当前模型，其余按模型服务清单找；密钥只留内存。
 */
export async function replayChatTarget(dataDir) {
  const settingsFile = join(dataDir, '设置', 'settings.db');
  let values = {};
  try {
    const db = openReadOnly(settingsFile);
    try {
      for (const key of [KNOWLEDGE_CHAT_SETTING_KEY, MODEL_SERVICES_SETTING_KEY, 'feng.model']) {
        const value = settingValue(db, key);
        if (value !== '') values[key] = value;
      }
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
  const raw = values[KNOWLEDGE_CHAT_SETTING_KEY] || KNOWLEDGE_CHAT_REUSE_FENG;
  if (raw === KNOWLEDGE_CHAT_REUSE_FENG) {
    try {
      const config = JSON.parse(readFileSync(join(dataDir, '设置', '风', '设置.json'), 'utf8'));
      const model = config?.模型 ?? {};
      const api = model['接口'];
      const baseUrl = typeof model['地址'] === 'string' ? model['地址'].trim() : '';
      const name = typeof model['模型名'] === 'string' ? model['模型名'].trim() : '';
      if (
        (api !== 'anthropic-messages' && api !== 'openai-completions') ||
        baseUrl === '' ||
        name === ''
      )
        return null;
      return {
        api,
        baseUrl: normalizeBaseUrl(
          api === 'anthropic-messages' ? 'anthropic' : 'openai-compatible',
          baseUrl,
        ),
        model: name,
        apiKey: typeof model['密钥'] === 'string' ? model['密钥'].trim() : '',
        secretRef: 0,
      };
    } catch {
      return null;
    }
  }
  const { services } = parseModelServices(values[MODEL_SERVICES_SETTING_KEY]);
  const chosen = resolveModelChoice(services, raw);
  if (chosen === null) return null;
  const type = chosen.service.type;
  return {
    api: type === 'anthropic' ? 'anthropic-messages' : 'openai-completions',
    baseUrl: normalizeBaseUrl(type, chosen.service.baseUrl),
    model: chosen.model,
    apiKey: '',
    secretRef: chosen.service.secretRef,
  };
}

/** 和插件同一份调用逻辑：扩词、按词补搜、挑段重排、记错因；失败按字面结果。 */
export async function replayModelPassages(dataDir, options = {}) {
  const chat = await import(
    pathToFileURL(resolve(FENG_ROOT, 'plugins/knowledge/server/knowledge-chat.mjs')).href
  );
  const target = options.target ?? (await replayChatTarget(dataDir));
  if (target === null) {
    return {
      passages: [],
      note: '没配资料库主力模型，按字面结果',
      modelError: '',
      mode: 'literal',
      usedChat: false,
    };
  }
  const failures = [];
  const onFailure = (reason) => {
    if (typeof reason === 'string' && reason.trim() !== '') failures.push(reason.trim());
  };
  const common = {
    fetch: globalThis.fetch,
    timeoutMs: options.modelTimeoutMs ?? chat.CHAT_TIMEOUT_MS,
    onFailure,
  };
  let usedChat = false;
  let modelError = '';
  const 记失败 = (reason) => {
    if (modelError === '' && typeof reason === 'string' && reason !== '') modelError = reason;
  };
  let terms = [];
  try {
    terms = (await chat.expandQuery(options.question ?? '', target, common)) ?? [];
    if (terms.length === 0) 记失败('扩词没回可用关键词');
  } catch (error) {
    记失败('扩词异常：' + (error instanceof Error ? error.message : String(error)));
  }
  if (failures.length > 0) 记失败(failures[0]);
  const basic = Array.isArray(options.passages) ? options.passages : [];
  const pool = [...basic];
  if (terms.length > 0 && typeof options.extraSearch === 'function') {
    try {
      const extra = await options.extraSearch(terms.join(' '));
      for (const item of Array.isArray(extra) ? extra : []) {
        const key = String(item?.path ?? '') + ':' + String(item?.startLine ?? 0);
        if (
          !pool.some((old) => String(old?.path ?? '') + ':' + String(old?.startLine ?? 0) === key)
        ) {
          pool.push(item);
        }
      }
    } catch {
      // 扩词补搜失败不影响原来的字面命中。
    }
  }
  let passages = basic;
  try {
    const ranked = await chat.rerankPassages(pool, options.question ?? '', target, {
      ...common,
      topN: options.limit ?? 5,
    });
    if (ranked.ok === true) {
      passages = ranked.passages;
      usedChat = true;
    } else {
      记失败(ranked.reason ?? '挑段没回可用编号');
    }
  } catch (error) {
    记失败('挑段异常：' + (error instanceof Error ? error.message : String(error)));
  }
  if (
    failures.length > 0 &&
    (modelError === '' || /挑段没回可用编号|扩词没回可用关键词/u.test(modelError))
  )
    modelError = failures[failures.length - 1] ?? failures[0] ?? '';
  return {
    passages,
    note: usedChat
      ? '走了扩词重排'
      : /回话里没有文字/u.test(modelError)
        ? '上游模型只回了思考或空内容，按字面结果'
        : '模型出错，按字面结果',
    ...(modelError === '' ? {} : { modelError }),
    mode: usedChat ? 'chat' : 'literal',
    usedChat,
  };
}

/** 只读扫资料文件夹和各索引范围要的 fs 能力，和插件扫描那半同一套。 */
const graphFs = {
  readdir: (path, options) => readdir(path, options),
  readFile: (path) => readFile(path),
  realpath: (path) => realpath(path),
  stat: (path) => stat(path),
};

/** 造真重放用的依赖：只读打开索引库和资料文件夹，不接基座、不写盘。 */
export async function makeNativeDeps(dataDir, options = {}) {
  const url = (rel) => pathToFileURL(resolve(FENG_ROOT, rel)).href;
  // sqlite.ts 只取纯函数「是否降权」；顶层无写盘副作用，写盘只在调 打开索引数据库 时。
  const [sqlite, embedded, search] = await Promise.all([
    import(url('apps/知识库/src/sqlite.ts')),
    import(url('apps/知识库/src/嵌入.ts')),
    import(url('plugins/knowledge/server/knowledge-search.mjs')),
  ]);
  const indexFile = options.indexFile ?? join(dataDir, '缓存', '知识库', 'knowledge.sqlite');
  const roots = [];
  try {
    const db = openReadOnly(indexFile);
    try {
      const marker = String(
        db.prepare("SELECT 值 FROM 索引状态 WHERE 键 = '范围配置'").get()?.['值'] ?? '',
      );
      if (typeof marker === 'string' && marker !== '') {
        const config = JSON.parse(marker);
        for (const item of Array.isArray(config['索引范围']) ? config['索引范围'] : []) {
          const root = item?.['根目录'];
          if (typeof root === 'string' && root !== '') roots.push(resolve(root));
        }
      }
    } finally {
      db.close();
    }
  } catch {
    // 库不在或读不了：只扫资料文件夹，字面检索那步也照实报错。
  }
  const directory = options.directory ?? readKnowledgeDirectory(dataDir);
  if (directory !== null && !roots.includes(resolve(directory))) roots.unshift(resolve(directory));

  return {
    async literalSearch(question, filters, limit) {
      const db = openReadOnly(indexFile);
      try {
        const hasDir = typeof filters.dir === 'string' && filters.dir !== '';
        const hits = await embedded.搜索混合(db, {
          查询词: question,
          嵌入函数: undefined,
          上限: hasDir ? Math.max(limit, 500) : limit,
          ...sqlFiltersOf(filters),
        });
        const passages = [];
        for (const hit of Array.isArray(hits) ? hits : []) {
          const passage = passageOf(roots, hit, sqlite);
          if (passage !== null) {
            const dir = anchoredDir(
              search,
              roots,
              passage.path,
              typeof filters.dir === 'string' ? filters.dir : '',
            );
            if (hasDir === false || dir === filters.dir || dir.startsWith(filters.dir + '/')) {
              passages.push({ ...passage, dir });
            }
          }
        }
        return { passages };
      } finally {
        db.close();
      }
    },
    filterPassages(passages, filters) {
      return search.filterKnowledgePassages(passages, filters);
    },
    graphSearch(question, filters, limit) {
      return (async () => {
        const graphs = await Promise.all(
          roots.map((root) => search.scanKnowledgeGraph(root, graphFs)),
        );
        const nodes = [];
        const seen = new Set();
        graphs.forEach((graph, index) => {
          for (const node of Array.isArray(graph?.nodes) ? graph.nodes : []) {
            if (seen.has(node.path)) continue;
            seen.add(node.path);
            nodes.push({ ...node, id: index + ':' + node.id });
          }
        });
        const passages = search.searchPassages(question, {
          graph: { nodes, links: [] },
          limit,
          ...filters,
        });
        return { passages };
      })();
    },
  };
}

function parseArgs(argv) {
  const envDir = process.env['FENG_DATA_DIR'] ?? '';
  const args = {
    dataDir: envDir !== '' ? envDir : DEFAULT_DATA_DIR,
    since: REPLAY_SINCE,
    useModel: false,
    limit: 0,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--带模型') args.useModel = true;
    if (arg === '--句数' && argv[i + 1] !== undefined) args.limit = Number(argv[++i]);
    if (arg === '--数据' && argv[i + 1] !== undefined) args.dataDir = resolve(argv[++i]);
    if (arg === '--自' && argv[i + 1] !== undefined) args.since = argv[++i];
    if (arg === '--字面超时' && argv[i + 1] !== undefined) {
      args.literalTimeoutMs = Number(argv[++i]);
    }
    if (arg === '--扫描超时' && argv[i + 1] !== undefined) {
      args.graphTimeoutMs = Number(argv[++i]);
    }
  }
  return args;
}

/** 一行一句，末尾汇总；逐行写 stdout，方便按句看也可以整段贴走。 */
export async function main(argv = []) {
  const args = parseArgs(argv);
  let entries = collectReplayEntries(args.dataDir, { since: args.since });
  if (Number.isFinite(args.limit) && args.limit > 0) entries = entries.slice(0, args.limit);
  const deps = await makeNativeDeps(args.dataDir);
  let modelTarget = null;
  if (args.useModel) {
    modelTarget = await replayChatTarget(args.dataDir);
    console.log(
      '模型设置：knowledge.chatModel=' +
        JSON.stringify(
          (() => {
            try {
              const db = openReadOnly(join(args.dataDir, '设置', 'settings.db'));
              try {
                return settingValue(db, KNOWLEDGE_CHAT_SETTING_KEY) || '(默认 feng)';
              } finally {
                db.close();
              }
            } catch {
              return '(读不到)';
            }
          })(),
        ) +
        '；目标=' +
        JSON.stringify(
          modelTarget === null
            ? null
            : { api: modelTarget.api, model: modelTarget.model, baseUrl: modelTarget.baseUrl },
        ),
    );
  }
  const options = {
    useModel: args.useModel,
    modelPassages:
      args.useModel === true
        ? (question, passages, _filters, limit) =>
            replayModelPassages(args.dataDir, {
              target: modelTarget,
              question,
              passages,
              limit,
              extraSearch: (terms) => deps.literalSearch(terms, {}, limit).then((r) => r.passages),
            })
        : undefined,
    ...(args.literalTimeoutMs !== undefined ? { literalTimeoutMs: args.literalTimeoutMs } : {}),
    ...(args.graphTimeoutMs !== undefined ? { graphTimeoutMs: args.graphTimeoutMs } : {}),
  };
  const results = [];
  for (const entry of entries) {
    const row = await replayOne(entry, deps, options);
    results.push(row);
    console.log(
      JSON.stringify({
        question: row.question,
        filters: row.filters,
        hits: row.hits,
        sources: row.sources,
        literalMs: row.literalMs,
        graphMs: row.graphMs,
        timedOut: row.timedOut,
        model: args.useModel ? (row.note ?? '').includes('扩词重排') : undefined,
        ...(row.note !== undefined ? { note: row.note } : {}),
      }),
    );
  }
  const summary = summarize(results);
  console.log('汇总：' + JSON.stringify(summary));
  return { results, summary };
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main(process.argv.slice(2));
}
