import { relative, resolve, sep } from 'node:path';
import { redact } from '@feng/redact';
import {
  knowledgeFilterFields,
  mergeKnowledgePassages,
  searchPassages,
} from './knowledge-search.mjs';
import { MODE_CHAT, MODE_CHAT_VECTOR, MODE_LITERAL, MODE_VECTOR } from './knowledge-chat.mjs';
/**
 * 给各家 AI 的搜索笔记、读原文：经本机管道来，外壳按设置里的知识目录答。
 * 只读不写；返回的原文先打码，笔记里写着的密钥、令牌不会跟着发给模型服务商。
 */
/** 一次最多读多少行、多少字：长笔记分几次读，免得一次塞满对方的上下文。 */
export const READ_MAX_LINES = 300;
export const READ_MAX_CHARS = 60_000;
const SEARCH_DEFAULT = 5;
/** 成员会话等搜索的上限：整次 3.5 秒，到点按字面结果交，不再让模型重排拖满两分钟。 */
const MCP_SEARCH_BUDGET_MS = 3_500;
/** 给模型看的路径：相对知识目录，斜杠统一成 /，搜索结果里的 file 原样拿来读。 */
function fileOf(directory, path) {
  return relative(directory, path).split(sep).join('/');
}
/** 这次是怎么找的：模型据此判断要不要换个问法再搜。 */
function modeOf(status) {
  if (status.state === 'ready') return '按字面和按意思一起找';
  if (status.state === 'indexing') {
    return `按意思找的索引还在算（${status.done}/${status.total} 段），这次主要按字面找`;
  }
  if (status.state === 'failed') return `按意思找这次没用上：${status.reason}；只按字面找`;
  return '只按字面找：用户没给风选按意思找用的模型';
}
function samePath(left, right, platform) {
  return platform === 'win32'
    ? left.toLocaleLowerCase() === right.toLocaleLowerCase()
    : left === right;
}
/** 统一索引的三种说法：字面与标题、对话模型扩词重排、可选向量混合。 */
const MODE_LABELS = Object.freeze({
  [MODE_LITERAL]: '字面与标题索引',
  [MODE_CHAT]: '索引加对话模型扩词重排',
  [MODE_VECTOR]: '含可选向量混合',
  [MODE_CHAT_VECTOR]: '含可选向量混合',
});
function modeLabel(mode) {
  return MODE_LABELS[mode] ?? mode;
}
export async function handleKnowledgeMcp(command, deps) {
  const directory = await deps.directory();
  if (directory === null) {
    throw new Error('用户还没在风的设置里选资料文件夹，查不了笔记');
  }
  if (command.op === 'search') {
    const limit = command.limit ?? SEARCH_DEFAULT;
    const filters = knowledgeFilterFields({
      ...(command.dir === undefined ? {} : { dir: command.dir }),
      ...(command.heading === undefined ? {} : { heading: command.heading }),
      ...(command.tags === undefined ? {} : { tags: command.tags }),
    });
    const found = await deps.search(directory, command.question, limit, filters, {
      smart: command.smart === true,
      budgetMs: MCP_SEARCH_BUDGET_MS,
    });
    let passages = found.passages ?? [];
    // 整张跨范围扫描图只为带筛选的重找和「有几篇没进搜索」那句话服务。
    // 没有筛选时先用缓存的那张（没有就不扫），别为一句提示每次全量扫几十秒。
    const hasFilters = Object.keys(filters).length > 0;
    const graph = hasFilters
      ? await deps.graph(directory)
      : await (typeof deps.graphIfCached === 'function'
          ? deps.graphIfCached(directory)
          : Promise.resolve(null));
    if (hasFilters && graph !== null) {
      // 在线那半先合并再截断；筛选要回到整张图按词重找，别把被截掉的命中漏掉。
      const keyword = searchPassages(command.question, { graph, limit: 20, ...filters });
      passages = mergeKnowledgePassages([passages, keyword], filters).slice(0, limit);
    }
    let mode =
      typeof found.mode === 'string' && found.mode !== ''
        ? modeLabel(found.mode)
        : modeOf(found.semantic);
    const skipped = graph?.skipped;
    if (skipped && skipped.count > 0) {
      mode += `；有 ${skipped.count} 篇没进搜索：${skipped.reasons.join('、')}`;
    }
    return {
      mode,
      ...(typeof found.note === 'string' && found.note !== '' ? { note: found.note } : {}),
      // 模型那半为什么失败要跟着回包走：只说「模型出错」，调用方分不出是没配、没额度还是回话不对。
      ...(typeof found.modelError === 'string' && found.modelError !== ''
        ? { modelError: found.modelError }
        : {}),
      timings: {
        indexMs: Number(found.timings?.['indexMs']) || 0,
        literalMs: Number(found.timings?.['literalMs']) || 0,
        modelMs: Number(found.timings?.['modelMs']) || 0,
      },
      passages: passages.map((passage) => {
        const titlePath =
          Array.isArray(passage.titlePath) && passage.titlePath.length > 0
            ? passage.titlePath
            : [passage.title, passage.heading].filter(Boolean);
        return {
          file: fileOf(directory, passage.path),
          title: passage.title,
          heading: passage.heading,
          // 检索那半已按全部范围根算好 dir，这里不再拿单个目录重算覆盖。
          dir: typeof passage.dir === 'string' ? passage.dir : '',
          titlePath,
          tags: Array.isArray(passage.tags) ? passage.tags : [],
          startLine: passage.startLine,
          endLine: passage.endLine,
          text: redact(passage.text),
        };
      }),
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
  const requested = Number(command.startLine ?? 1);
  const start = Number.isFinite(requested)
    ? Math.min(Math.max(Math.trunc(requested), 1), total)
    : 1;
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
