/* global process, URL */
/**
 * 风没开时的资料库直查：连不上风的管道时，只读打开数据文件夹「设置/settings.db」取资料文件夹，
 * 有知识库索引库就直接走 SQLite FTS5 字面加文件名/标题索引，没库再扫笔记、按字面找段落、读原文。
 * 扫描、检索、路径校验、打码、300 行/6 万字截断全用资料库插件的纯函数。
 * 内置本地向量模型已移除：直查不扫模型缓存、不加载权重、不下载，回包 mode 恒为「只按字面找」。
 */
import { existsSync } from 'node:fs';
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
/** 风的源码仓库位置：和在线那半同一个设置项，打包后程序根目录在 app.asar 里时按它收三份文档。 */
const KNOWLEDGE_REPO_ROOT_KEY = 'knowledge.repoRoot';
/** 文档目录名：判这个位置是不是风的仓库就认 docs/代码结构 在不在。 */
const CODE_DOCS_DIR = join('docs', '代码结构');
const SEARCH_DEFAULT = 5;
/** 知识库应用（apps/知识库）的源码目录：混合检索入口和默认范围配置都在那儿，直查照它现有的读法。 */
const KNOWLEDGE_BASE_SRC = new URL('../../../apps/知识库/src/', import.meta.url);
const KNOWLEDGE_BASE_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const KNOWLEDGE_BASE_CONFIG = fileURLToPath(new URL('范围.默认.json', KNOWLEDGE_BASE_SRC));
/** 和 apps/知识库/src/cli.ts 同一个索引库位置：仓库的「运行数据/缓存/知识库/knowledge.sqlite」。 */
const KNOWLEDGE_INDEX_FILE = fileURLToPath(
  new URL('../../../运行数据/缓存/知识库/knowledge.sqlite', import.meta.url),
);
/** 回包里怎么写这次是怎么找的：内置模型移除后直查只走字面与标题索引。 */
const LITERAL_MODE = '只按字面找';
/** 没有语义那一路，交给 knowledge-mcp.mjs 的算法，回包最后再统一成自己的 mode。 */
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
 * 索引库里的全文与标题路：打开知识库应用那份 SQLite 库，走 FTS5 字面加文件名/标题命中融合。
 * 索引库不在、源码读不到、库被占时交回 null，让调用方退回扫资料文件夹；全程不碰模型缓存。
 */
async function indexedPassages(options, directory, question, limit) {
  const { indexFile, docsRoot } = options;
  if (!existsSync(indexFile)) return null;
  const modules = await knowledgeBaseModules();
  if (modules === null) return null;
  let config;
  try {
    config = modules.range.读取范围配置(KNOWLEDGE_BASE_CONFIG);
    if (config['索引范围'].length === 0) {
      const defaults = await import('../../../apps/知识库/src/范围默认值.ts');
      config = defaults.创建默认范围配置(KNOWLEDGE_BASE_ROOT, docsRoot());
    }
  } catch {
    return null;
  }
  // 用户选的资料文件夹也算一个范围，和在线那半（index.mjs 的 knowledgeScope）同一套。
  const roots = [directory];
  for (const item of config['索引范围']) {
    const root = item['根目录'];
    if (typeof root === 'string' && root !== '' && !roots.includes(root)) roots.push(root);
  }
  let opened;
  try {
    opened = modules.sqlite.打开索引数据库(indexFile);
  } catch {
    return null;
  }
  const db = opened.db;
  try {
    const hits = await modules.embedding.搜索混合(db, {
      查询词: question,
      嵌入函数: undefined,
      上限: limit,
    });
    const passages = [];
    for (const hit of hits) {
      const passage = passageOf(roots, hit, modules.sqlite);
      if (passage !== null) passages.push(passage);
    }
    return passages;
  } catch {
    // 库被占、老库缺列等：都当这次没用上索引，退回扫文件夹。
    return null;
  } finally {
    db.close();
  }
}

/**
 * 造一个风没开时的资料库桥：sendCommand 的形状和在线管道一样，另有 search/read 两个直接入口。
 * 每次命令只读开一次设置库、读完就关，不留长读事务；库不在、表不在这时当没选资料文件夹，照原说法报错。
 * indexFile 是给单测换索引库用的，默认就是知识库应用那份库；内置模型已移除，没有加载模型入口。
 */
export function createKnowledgeDirectBridge({ dataDir, indexFile = KNOWLEDGE_INDEX_FILE }) {
  const dbFile = join(dataDir, '设置', 'settings.db');
  // docsRoot 读设置里的 knowledge.repoRoot：indexedPassages 在模块顶层，得把它当参数传进去。
  const indexOptions = { indexFile, docsRoot };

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
          ? defaults.创建默认范围配置(KNOWLEDGE_BASE_ROOT, docsRoot())['索引范围']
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

  /** 读设置表里某个键的字符串值；库不在、读不了、值不是字符串都回 null。 */
  function readSetting(key) {
    if (!existsSync(dbFile)) return null;
    const store = openStore(dbFile, STORE_MIGRATIONS_DIR);
    try {
      const row = store.db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
      const raw = isRecord(row) && typeof row['value'] === 'string' ? row['value'] : '';
      try {
        const value = JSON.parse(raw);
        return typeof value === 'string' && value !== '' ? value : null;
      } catch {
        return null;
      }
    } finally {
      store.close();
    }
  }

  /**
   * 收文档三份的根目录：设了 knowledge.repoRoot 且那儿真有 docs/代码结构 就用它，
   * 没设或指错了跟程序根目录走（开发时就是仓库根，打包后在 app.asar 里、三份都找不到，照旧跳过）。
   */
  function docsRoot() {
    const configured = readSetting(KNOWLEDGE_REPO_ROOT_KEY);
    if (configured === null) return KNOWLEDGE_BASE_ROOT;
    try {
      if (existsSync(join(configured, CODE_DOCS_DIR))) return configured;
    } catch {
      // 路径写坏了：照程序根目录走。
    }
    return KNOWLEDGE_BASE_ROOT;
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
   * 按问题词项找段落：有索引库就走 SQLite 字面与标题索引，没库才扫资料文件夹。
   * 两条路都只按字面找，不报错也不返回空；结果统一过一遍目录、标题、标签筛选。
   */
  async function findPassages(directory, question, limit, filters) {
    const wanted = limit ?? SEARCH_DEFAULT;
    const indexed = await indexedPassages(indexOptions, directory, question, wanted);
    if (indexed !== null) {
      return {
        passages: filterKnowledgePassages(indexed, filters ?? {}).slice(0, wanted),
        mode: LITERAL_MODE,
      };
    }
    const passages = searchPassages(question, {
      graph: await graph(directory),
      limit: wanted,
      ...(filters ?? {}),
    });
    return { passages, mode: LITERAL_MODE };
  }

  async function run(command, find = findPassages) {
    return await handleKnowledgeMcp(command, {
      directory: knowledgeDirectory,
      graph,
      search: async (directory, question, limit, filters) => {
        const found = await find(directory, question, limit, filters);
        // 在线那套说法按语义开关写，直查自己算 mode，回包最后统一改掉。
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
      usageCaller: callerOf(),
      recordUsage: appendUsageLog,
      platform: process.platform,
    });
  }

  /**
   * 这次是谁在调：派活起的成员会话带 FENG_MEMBER_ID（角色是执行件），
   * 主助手那一路没有成员编号，记「主助手」。
   */
  function callerOf(env = process.env) {
    const memberId = typeof env['FENG_MEMBER_ID'] === 'string' ? env['FENG_MEMBER_ID'].trim() : '';
    if (memberId !== '') return `成员 ${memberId}`;
    const role = typeof env['FENG_TASK_ROLE'] === 'string' ? env['FENG_TASK_ROLE'].trim() : '';
    return role === 'executor' ? '成员' : '主助手';
  }

  /**
   * 资料库调用用量：搜索、读原文各记一行，落在数据文件夹 缓存/日志/资料库调用-<日期>.jsonl。
   * 和在线那份同一份格式；写不进去不拖累搜索。
   */
  async function appendUsageLog({ fileName, line }) {
    const logDir = join(dataDir, '缓存', '日志');
    try {
      await mkdir(logDir, { recursive: true });
      await appendFile(join(logDir, fileName), line, 'utf8');
    } catch {
      // 日志写不进去不拖累搜索。
    }
  }

  /**
   * 记一次知识搜索：和在线那份同一份格式，落在插件数据目录 知识日志/调用.jsonl。
   * 写日志是旁路：写不进去不拖累搜索。
   */
  async function appendKnowledgeLog(line) {
    const logDir = join(dataDir, '设置', '插件数据', 'knowledge', '知识日志');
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
