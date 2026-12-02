/* global process */
/**
 * 风没开时的资料库直查：连不上风的管道时，只读打开数据文件夹「设置/settings.db」取资料文件夹，
 * 直接扫笔记、按字面找段落、读原文。扫描、检索、路径校验、打码、300 行/6 万字截断全用资料库插件的纯函数，
 * 只少了按意思找：直查这边没有管家密钥服务，搜不到向量密钥就只按字面找，回包里也照直说。
 */
import { existsSync } from 'node:fs';
import { readdir, readFile as readBytes, lstat, realpath, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join } from 'node:path';
import { openStore } from '@feng/store';
import {
  createKnowledgeFileValidator,
  scanKnowledgeGraph,
  searchPassages,
} from '../../knowledge/server/knowledge-search.mjs';
import { handleKnowledgeMcp } from '../../knowledge/server/knowledge-mcp.mjs';

const require = createRequire(import.meta.url);
// 和 direct.mjs 一样跟 @feng/store 实际那份迁移目录走：node 解析到 dist，vitest 里别名指向 src。
const STORE_MIGRATIONS_DIR = join(dirname(require.resolve('@feng/store')), 'migrations');
const KNOWLEDGE_DIRECTORY_KEY = 'knowledge.directory';
const SEARCH_DEFAULT = 5;
/** 没有向量检索：把「按意思找没开」交给 knowledge-mcp.mjs 的算法，回包再统一成「只按字面找」。 */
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
 * 造一个风没开时的资料库桥：sendCommand 的形状和在线管道一样，另有 search/read 两个直接入口。
 * 每次命令只读开一次设置库、读完就关，不留长读事务；库不在、表不在这时当没选资料文件夹，照原说法报错。
 */
export function createKnowledgeDirectBridge({ dataDir }) {
  const dbFile = join(dataDir, '设置', 'settings.db');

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

  /** 按问题词项找段落；没有向量索引和密钥，semantic 直接报 off，只按字面找。 */
  async function findPassages(directory, question, limit, filters) {
    const passages = searchPassages(question, {
      graph: await graph(directory),
      limit: limit ?? SEARCH_DEFAULT,
      ...(filters ?? {}),
    });
    return { passages, semantic: LITERAL_ONLY };
  }

  async function run(command) {
    return await handleKnowledgeMcp(command, {
      directory: knowledgeDirectory,
      graph,
      search: findPassages,
      // 和在线插件同一个校验器：必须是扫描到的节点、不是符号链接、realpath 不出资料文件夹。
      validate: (directory, node) =>
        createKnowledgeFileValidator(
          { directory: () => directory, indexed: () => new Set([node]) },
          { realpath: (path) => realpath(path), lstat: (path) => lstat(path) },
        )(node),
      // handleKnowledgeMcp 按字符串切行；扫描那边才要字节。
      readFile: (path) => readBytes(path, 'utf8'),
      platform: process.platform,
    });
  }

  async function search(query, limit, filters) {
    const result = await run({
      type: 'knowledge',
      op: 'search',
      question: query,
      ...(limit === undefined ? {} : { limit }),
      ...(filters?.['dir'] === undefined ? {} : { dir: filters['dir'] }),
      ...(filters?.['heading'] === undefined ? {} : { heading: filters['heading'] }),
      ...(filters?.['tags'] === undefined ? {} : { tags: filters['tags'] }),
    });
    // 直查根本没拿到密钥，别把「用户没选模型」混进回包，就明说只按字面找。
    return { ...result, mode: '只按字面找' };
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
