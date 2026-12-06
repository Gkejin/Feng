/* global process, URL */
/**
 * 风没开时的资料库直查：连不上风的管道时，只读打开数据文件夹「设置/settings.db」取资料文件夹，
 * 直接扫笔记、按字面找段落、读原文。扫描、检索、路径校验、打码、300 行/6 万字截断全用资料库插件的纯函数。
 * 按意思找接的是本机向量检索：照 apps/知识库 现有的读法打开同一份索引库，走它的混合检索（字面 + 向量 RRF），
 * 回包的 mode 说明这次是「混合检索」还是「只按字面找」。模型没下载、加载失败、向量表不在时退回只按字面找，
 * 不报错也不返回空；直查这边从不下载模型，下载留给知识库自己建索引时做。
 */
import { existsSync, readdirSync } from 'node:fs';
import {
  appendFile,
  lstat,
  mkdir,
  readdir,
  readFile as readBytes,
  realpath,
  stat,
} from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openStore } from '@feng/store';
import { redact } from '@feng/redact';
import {
  createKnowledgeFileValidator,
  filterKnowledgePassages,
  scanKnowledgeGraph,
  searchPassages,
} from '../../knowledge/server/knowledge-search.mjs';
import { handleKnowledgeMcp } from '../../knowledge/server/knowledge-mcp.mjs';

const require = createRequire(import.meta.url);
// 和 direct.mjs 一样跟 @feng/store 实际那份迁移目录走：node 解析到 dist，vitest 里别名指向 src。
const STORE_MIGRATIONS_DIR = join(dirname(require.resolve('@feng/store')), 'migrations');
const KNOWLEDGE_DIRECTORY_KEY = 'knowledge.directory';
const SEARCH_DEFAULT = 5;
/** 知识库应用（apps/知识库）的源码目录：混合检索入口和默认范围配置都在那儿，直查照它现有的读法。 */
const KNOWLEDGE_BASE_SRC = new URL('../../../apps/知识库/src/', import.meta.url);
const KNOWLEDGE_BASE_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const KNOWLEDGE_BASE_CONFIG = fileURLToPath(new URL('范围.默认.json', KNOWLEDGE_BASE_SRC));
/** 和 apps/知识库/src/cli.ts 同一个索引库位置：仓库的「运行数据/缓存/知识库/knowledge.sqlite」。 */
const KNOWLEDGE_INDEX_FILE = fileURLToPath(
  new URL('../../../运行数据/缓存/知识库/knowledge.sqlite', import.meta.url),
);
/** 回包里怎么写这次是怎么找的：和知识库应用那两个常量同一个说法。 */
const MIXED_MODE = '混合检索';
const LITERAL_MODE = '只按字面找';
/** 向量那半用不上时交给 knowledge-mcp.mjs 的算法，回包最后再统一成自己算出的 mode。 */
const LITERAL_ONLY = { state: 'off' };

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function lineOf(value) {
  return Number.isInteger(value) && value >= 1 ? { line: value } : {};
}

/** Node fs 适配成扫描纯函数要的 fs/promises 形状：readFile 给字节，扫描时自己解码。 */
const graphFs = {
  readdir: (path, options) => readdir(path, options),
  readFile: (path) => readBytes(path),
  realpath: (path) => realpath(path),
  stat: (path) => stat(path),
};

/**
 * 知识库应用是 .ts 源码：拿不到（没装 node:sqlite、跑不了类型剥离、打包没带）就当没有向量检索，
 * 由调用方退回只按字面找，别让整条直查跟着失败。
 */
async function knowledgeBaseModules() {
  try {
    const [embedding, sqlite, range] = await Promise.all([
      import('../../../apps/知识库/src/嵌入.ts'),
      import('../../../apps/知识库/src/sqlite.ts'),
      import('../../../apps/知识库/src/范围.ts'),
    ]);
    return { embedding, sqlite, range };
  } catch {
    return null;
  }
}

/** 递归列出目录下的文件（模型缓存就那么几层），读不动的目录当一个文件都没有。 */
function listFiles(root, depth, found = []) {
  let entries;
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch {
    return found;
  }
  for (const entry of entries) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) {
      if (depth > 0) listFiles(path, depth - 1, found);
      continue;
    }
    if (entry.isFile()) found.push(path);
  }
  return found;
}

/**
 * 模型是不是已经在本地缓存里：transformers.js 的缓存布局是
 * <缓存目录>/<主机>/<模型>/resolve/<版本>/…，别猜层数，按模型名把权重和配置都找出来。
 */
function modelCached(cacheDir, modelName) {
  const marker = sep + modelName.split('/').join(sep) + sep;
  const files = listFiles(cacheDir, 6).filter((file) => file.includes(marker));
  return (
    files.some((file) => file.endsWith('.onnx')) &&
    files.some((file) => file.endsWith('config.json'))
  );
}

/** 真加载：只认已经缓存好的模型，直查从不下载；加载失败也照旧交回 undefined。 */
async function loadCachedEmbedding(modelName, cacheDir) {
  if (!modelCached(cacheDir, modelName)) return undefined;
  const modules = await knowledgeBaseModules();
  if (modules === null) return undefined;
  return await modules.embedding.加载嵌入函数(modelName, { 缓存目录: cacheDir });
}

/** 索引库里的标题路径存的是 JSON 数组；老库没这一列时退回「甲 > 乙」那行文本。 */
function titlePathOf(row) {
  try {
    const value = JSON.parse(String(row['标题路径'] ?? ''));
    if (Array.isArray(value) && value.length > 0) return value.map((item) => String(item));
  } catch {
    // 不是 JSON 就按文本拆。
  }
  const text = String(row['标题路径文本'] ?? '');
  return text === '' ? [String(row['标题'])] : text.split(' > ');
}

/**
 * 索引库的块换成扫描那边同一套段落形状；只认知识库配置范围里的块，
 * 路径落在任一范围外（别的盘、别的目录）时交回 null。
 */
function passageOf(roots, row, sqlite) {
  const filePath = String(row['文件路径']);
  const root = roots.find((item) => {
    const rel = relative(item, filePath);
    return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
  });
  if (root === undefined) return null;
  const inside = relative(root, filePath);
  const titlePath = titlePathOf(row);
  const dir = dirname(inside).split(sep).join('/');
  return {
    path: String(row['文件路径']),
    title: titlePath[0],
    heading: String(row['标题']),
    dir: dir === '.' ? '' : dir,
    titlePath,
    tags: Array.isArray(row['标签列表']) ? row['标签列表'] : [],
    startLine: Number(row['起始行']),
    endLine: Number(row['结束行']),
    text: String(row['内容']),
    deprecated: sqlite.是否降权(row),
  };
}

/**
 * 本机向量检索那一半：打开知识库应用那份索引库，向量段和模型都在时走它的混合检索（字面 + 向量 RRF 合并）。
 * 索引库不在、扩展没装、向量段是空的、模型没下载或加载失败，一律交回 null，让调用方退回只按字面找。
 */
async function hybridPassages(options, directory, question, limit) {
  const { indexFile, loadEmbedding } = options;
  if (!existsSync(indexFile)) return null;
  const modules = await knowledgeBaseModules();
  if (modules === null) return null;
  let config;
  try {
    config = modules.range.读取范围配置(KNOWLEDGE_BASE_CONFIG);
    if (config['索引范围'].length === 0) {
      const defaults = await import('../../../apps/知识库/src/范围默认值.ts');
      config = defaults.创建默认范围配置(KNOWLEDGE_BASE_ROOT);
    }
  } catch {
    return null;
  }
  // 用户选的资料文件夹也算一个范围，和在线那半（index.mjs 的 knowledgeScope）同一套：
  // 只认默认配置的根目录，索引里属于资料文件夹的块就全被丢掉，向量命中白算。
  const roots = [directory];
  for (const item of config['索引范围']) {
    const root = item['根目录'];
    if (typeof root === 'string' && root !== '' && !roots.includes(root)) roots.push(root);
  }
  const model = typeof config['嵌入模型'] === 'string' ? config['嵌入模型'].trim() : '';
  if (model === '') return null;
  const vecPath = await modules.embedding.取向量扩展路径();
  if (vecPath === undefined) return null;
  let opened;
  try {
    opened = modules.sqlite.打开索引数据库(indexFile, vecPath);
  } catch {
    return null;
  }
  const db = opened.db;
  try {
    if (opened.建表结果.扩展已加载 !== true) return null;
    // 向量表在但一段都没算过：跟没有向量检索一样。
    if (modules.sqlite.统计向量段数(db) === 0) return null;
    const embedding = await loadEmbedding(model, join(dirname(indexFile), '模型'));
    if (embedding === undefined) return null;
    const hits = await modules.embedding.搜索混合(db, {
      查询词: question,
      嵌入函数: embedding,
      上限: limit,
    });
    const passages = [];
    for (const hit of hits) {
      if (hit.mode !== MIXED_MODE) continue;
      const passage = passageOf(roots, hit, modules.sqlite);
      if (passage !== null) passages.push(passage);
    }
    return passages;
  } catch {
    // 库被占、向量维度对不上、模型半路出错：都当这次没用上向量检索。
    return null;
  } finally {
    db.close();
    // 加载模型时登记过维度：用完清掉，免得下次开库把它当成「换模型」把向量表重建掉。
    modules.embedding.清除当前向量规格();
  }
}

/**
 * 造一个风没开时的资料库桥：sendCommand 的形状和在线管道一样，另有 search/read 两个直接入口。
 * 每次命令只读开一次设置库、读完就关，不留长读事务；库不在、表不在这时当没选资料文件夹，照原说法报错。
 * indexFile/loadEmbedding 是给单测换索引库和假嵌入用的，默认就是知识库应用那份库和真模型。
 */
export function createKnowledgeDirectBridge({
  dataDir,
  indexFile = KNOWLEDGE_INDEX_FILE,
  loadEmbedding = loadCachedEmbedding,
}) {
  const dbFile = join(dataDir, '设置', 'settings.db');
  const vectorOptions = { indexFile, loadEmbedding };

  /**
   * 读原文的允许范围：资料文件夹加上建索引那份配置里的各根目录，和在线那半同一套。
   * 配置读不到时只认资料文件夹，别把用户选的那份排除在外。
   */
  async function knowledgeRoots(directory) {
    const roots = typeof directory === 'string' && directory !== '' ? [directory] : [];
    try {
      const [range, defaults] = await Promise.all([
        import('../../../apps/知识库/src/范围.ts'),
        import('../../../apps/知识库/src/范围默认值.ts'),
      ]);
      const config = range.读取范围配置(KNOWLEDGE_BASE_CONFIG);
      const items =
        config['索引范围'].length === 0
          ? defaults.创建默认范围配置(KNOWLEDGE_BASE_ROOT)['索引范围']
          : config['索引范围'];
      for (const item of items) {
        const root = item['根目录'];
        if (typeof root === 'string' && root !== '' && !roots.includes(root)) roots.push(root);
      }
    } catch {
      // 打包后没有 apps/知识库 源码：只按资料文件夹认。
    }
    return roots;
  }

  /** 和插件里 getSettings 同一把钥匙：settings 表的 knowledge.directory，值是 JSON 字符串。 */
  async function knowledgeDirectory() {
    if (!existsSync(dbFile)) return null;
    // openStore 没有单独的只读选项：先挡住建空库，全程只 SELECT，读完立即关库。
    const store = openStore(dbFile, STORE_MIGRATIONS_DIR);
    try {
      const row = store.db
        .prepare('SELECT value FROM settings WHERE key = ?')
        .get(KNOWLEDGE_DIRECTORY_KEY);
      const raw = isRecord(row) && typeof row['value'] === 'string' ? row['value'] : '';
      let value;
      try {
        value = JSON.parse(raw);
      } catch {
        return null;
      }
      if (typeof value !== 'string' || !isAbsolute(value)) return null;
      // 统一成真实路径：Windows 的设置里可能是 8.3 短名，扫描图里的节点一律是 realpath 长名。
      try {
        return await realpath(value);
      } catch {
        return null;
      }
    } finally {
      store.close();
    }
  }

  async function graph(directory) {
    return await scanKnowledgeGraph(directory, graphFs);
  }

  /**
   * 按问题词项找段落：先按字面扫一遍，再问一次本机向量检索。
   * 向量那半有命中就按「混合检索」回，向量命中在前、扫描到的字面结果补在后面；
   * 向量那半用不上（没索引、没模型、向量表空）就只按字面找，不报错也不返回空。
   */
  async function findPassages(directory, question, limit, filters) {
    const wanted = limit ?? SEARCH_DEFAULT;
    const passages = searchPassages(question, {
      graph: await graph(directory),
      limit: wanted,
      ...(filters ?? {}),
    });
    const mixed = await hybridPassages(vectorOptions, directory, question, wanted);
    if (mixed === null || mixed.length === 0) return { passages, mode: LITERAL_MODE };
    const seen = new Set();
    const merged = [];
    for (const passage of [...filterKnowledgePassages(mixed, filters ?? {}), ...passages]) {
      const key = passage.path + '#' + String(passage.startLine);
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(passage);
    }
    return { passages: merged.slice(0, wanted), mode: MIXED_MODE };
  }

  async function run(command, find = findPassages) {
    return await handleKnowledgeMcp(command, {
      directory: knowledgeDirectory,
      graph,
      search: async (directory, question, limit, filters) => {
        const found = await find(directory, question, limit, filters);
        // 在线那套说法按「用户选的模型能不能用」写，直查自己算 mode，回包最后统一改掉。
        return { passages: found.passages, semantic: LITERAL_ONLY };
      },
      // 和在线插件同一个校验器：必须是扫到的节点、不是符号链接、realpath 落在配置范围内。
      // 校验器按同步形状取范围（在线那半也是先算好再交进去），这里先等范围算完。
      validate: async (directory, node) => {
        const roots = await knowledgeRoots(directory);
        return createKnowledgeFileValidator(
          {
            directory: () => directory,
            roots: () => roots,
            indexed: () => new Set([node]),
          },
          { realpath: (path) => realpath(path), lstat: (path) => lstat(path) },
        )(node);
      },
      // handleKnowledgeMcp 按字符串切行；扫描那边才要字节。
      readFile: (path) => readBytes(path, 'utf8'),
      platform: process.platform,
    });
  }

  /**
   * 记一次知识搜索：和在线那份同一份格式，落在插件数据目录 知识日志/调用.jsonl。
   * 写日志是旁路：写不进去不拖累搜索。
   */
  async function appendKnowledgeLog(line) {
    const logDir = join(dataDir, '知识日志');
    const logFile = join(logDir, '调用.jsonl');
    try {
      await mkdir(logDir, { recursive: true });
      await appendFile(logFile, line, 'utf8');
    } catch {
      // 日志写不进去不拖累搜索。
    }
  }

  async function search(query, limit, filters) {
    let mode = LITERAL_MODE;
    const result = await run(
      {
        type: 'knowledge',
        op: 'search',
        question: query,
        ...(limit === undefined ? {} : { limit }),
        ...(filters?.['dir'] === undefined ? {} : { dir: filters['dir'] }),
        ...(filters?.['heading'] === undefined ? {} : { heading: filters['heading'] }),
        ...(filters?.['tags'] === undefined ? {} : { tags: filters['tags'] }),
      },
      async (...args) => {
        const found = await findPassages(...args);
        mode = found.mode;
        return found;
      },
    );
    const passages = Array.isArray(result?.passages) ? result.passages : [];
    await appendKnowledgeLog(
      `${JSON.stringify({
        time: new Date().toISOString(),
        caller: '离线',
        question: redact(query),
        filters: filters ?? {},
        limit: limit ?? SEARCH_DEFAULT,
        hits: passages.length,
        mode,
        files: passages.map((passage) => String(passage.file ?? '')).filter((file) => file !== ''),
      })}\n`,
    );
    return { ...result, mode };
  }

  async function read(file, startLine, endLine) {
    return await run({
      type: 'knowledge',
      op: 'read',
      file,
      ...(lineOf(startLine)['line'] === undefined ? {} : { startLine }),
      ...(lineOf(endLine)['line'] === undefined ? {} : { endLine }),
    });
  }

  return {
    search,
    read,
    async sendCommand(command) {
      if (!isRecord(command) || command['type'] !== 'knowledge') {
        throw new Error('资料库直查只认知识库命令');
      }
      if (command['op'] === 'search') {
        return await search(String(command['question'] ?? ''), command['limit'], {
          ...(command['dir'] === undefined ? {} : { dir: command['dir'] }),
          ...(command['heading'] === undefined ? {} : { heading: command['heading'] }),
          ...(command['tags'] === undefined ? {} : { tags: command['tags'] }),
        });
      }
      if (command['op'] === 'read') {
        return await read(String(command['file'] ?? ''), command['startLine'], command['endLine']);
      }
      throw new Error('资料库直查只认搜索笔记和读原文');
    },
  };
}
