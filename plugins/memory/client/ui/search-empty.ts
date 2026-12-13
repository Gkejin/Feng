/**
 * 记忆页全文搜索的空态和尾行：0 条时说没找到、在哪找的，正好到上限时说只列了前这么多。
 * 还没搜过时都不出。写成纯函数，单测直接引。
 */

/** 服务端一次最多回这么多条，照 plugins/memory/server/index.mjs 的 MAX_SEARCH_RESULTS 写，两边要一起改。 */
export const MAX_SEARCH_RESULTS = 200;

/** 搜索范围那行小字：跟服务端跳过的东西对得上（.git、node_modules、超过 2 MB 的文件）。 */
export const SEARCH_SCOPE_TEXT = '只在项目文件夹里找，跳过 .git、node_modules 和超过 2 MB 的文件';

export interface SearchSummary {
  /** 0 条时的空态那句；有结果或没搜过时为 null。 */
  readonly empty: string | null;
  /** 正好到上限时列表底那句；没到时为 null。 */
  readonly capped: string | null;
}

/** searched 是上一次搜的词，没搜过是 null。 */
export function searchSummaryOf(searched: string | null, count: number): SearchSummary {
  if (searched === null) return { empty: null, capped: null };
  if (count === 0) {
    return { empty: `没找到含「${searched.trim()}」的项目文件，换个词再搜`, capped: null };
  }
  return {
    empty: null,
    capped:
      count >= MAX_SEARCH_RESULTS
        ? `只列前 ${MAX_SEARCH_RESULTS} 条，换个更准的词能找得更全`
        : null,
  };
}
