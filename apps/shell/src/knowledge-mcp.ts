import { relative, resolve, sep } from 'node:path';
import { redact } from '@feng/redact';
import type { TaskMcpKnowledgeCommand } from '@feng/contracts';
import type { SemanticStatus } from './knowledge-embeddings';
import type { KnowledgeGraph, KnowledgePassage } from './knowledge-search';

/**
 * 给各家 AI 的搜索笔记、读原文：经本机管道来，外壳按设置里的知识目录答。
 * 只读不写；返回的原文先打码，笔记里写着的密钥、令牌不会跟着发给模型服务商。
 */

/** 一次最多读多少行、多少字：长笔记分几次读，免得一次塞满对方的上下文。 */
export const READ_MAX_LINES = 300;
export const READ_MAX_CHARS = 60_000;
const SEARCH_DEFAULT = 5;

export interface KnowledgeMcpDeps {
  /** 设置里的知识目录（绝对路径）；没选是 null。 */
  directory(): Promise<string | null>;
  graph(directory: string): Promise<KnowledgeGraph>;
  search(
    directory: string,
    question: string,
    limit: number,
  ): Promise<{ passages: KnowledgePassage[]; semantic: SemanticStatus }>;
  /** 笔记在索引里、不是符号链接、真在知识目录里，才给真实路径；不然抛人话原因。 */
  validate(directory: string, node: string): Promise<string>;
  readFile(path: string): Promise<string>;
  readonly platform?: NodeJS.Platform;
}

/** 给模型看的路径：相对知识目录，斜杠统一成 /，搜索结果里的 file 原样拿来读。 */
function fileOf(directory: string, path: string): string {
  return relative(directory, path).split(sep).join('/');
}

/** 这次是怎么找的：模型据此判断要不要换个问法再搜。 */
function modeOf(status: SemanticStatus): string {
  if (status.state === 'ready') return '按字面和按意思一起找';
  if (status.state === 'indexing') {
    return `按意思找的索引还在算（${status.done}/${status.total} 段），这次主要按字面找`;
  }
  if (status.state === 'failed') return `按意思找这次没用上：${status.reason}；只按字面找`;
  return '只按字面找：用户没给风选按意思找用的模型';
}

function samePath(left: string, right: string, platform: NodeJS.Platform): boolean {
  return platform === 'win32'
    ? left.toLocaleLowerCase() === right.toLocaleLowerCase()
    : left === right;
}

export async function handleKnowledgeMcp(
  command: TaskMcpKnowledgeCommand,
  deps: KnowledgeMcpDeps,
): Promise<Record<string, unknown>> {
  const directory = await deps.directory();
  if (directory === null) {
    throw new Error('用户还没在风的设置里选资料文件夹，查不了笔记');
  }
  if (command.op === 'search') {
    const found = await deps.search(directory, command.question, command.limit ?? SEARCH_DEFAULT);
    return {
      mode: modeOf(found.semantic),
      passages: found.passages.map((passage) => ({
        file: fileOf(directory, passage.path),
        title: passage.title,
        heading: passage.heading,
        startLine: passage.startLine,
        endLine: passage.endLine,
        text: redact(passage.text),
      })),
    };
  }

  const platform = deps.platform ?? process.platform;
  const wanted = resolve(directory, command.file);
  const graph = await deps.graph(directory);
  const node = graph.nodes.find((item) => samePath(item.path, wanted, platform));
  if (node === undefined) {
    throw new Error(`资料文件夹里没有 ${command.file}：先用搜索笔记找到它，再照返回的 file 读`);
  }
  const lines = (await deps.readFile(await deps.validate(directory, node.path))).split(/\r?\n/u);
  const total = lines.length;
  const start = Math.min(command.startLine ?? 1, total);
  let end = Math.min(command.endLine ?? total, total, start + READ_MAX_LINES - 1);
  if (end < start) end = start;
  let text = lines.slice(start - 1, end).join('\n');
  // 单行特别长的笔记：按字数再收一次，至少给一行。
  while (text.length > READ_MAX_CHARS && end > start) {
    end = start + Math.floor((end - start) / 2);
    text = lines.slice(start - 1, end).join('\n');
  }
  if (text.length > READ_MAX_CHARS)
    text = `${text.slice(0, READ_MAX_CHARS)}…（这一行太长，后面截掉了）`;
  return {
    file: fileOf(directory, node.path),
    title: node.title,
    startLine: start,
    endLine: end,
    totalLines: total,
    ...(end < total ? { nextStartLine: end + 1 } : {}),
    text: redact(text),
  };
}
