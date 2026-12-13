/** 知识搜索调用日志一行的字段：和插件在线、离线两处写进 知识日志/调用.jsonl 的格式一致。 */
export interface KnowledgeLogFilters {
  dir?: string;
  heading?: string;
  tags?: string[];
}

export interface KnowledgeLogEntry {
  /** 记录时刻，ISO 格式。 */
  time: string;
  /** 谁调的：在线（经插件管道）或离线（风没开时的直查）。 */
  caller: string;
  /** 搜索的问题，写日志前已打码。 */
  question: string;
  /** 筛选条件，只记有值的。 */
  filters: KnowledgeLogFilters;
  limit: number;
  /** 命中的段落数。 */
  hits: number;
  /** 这次是怎么找的。 */
  mode: string;
  /** 命中的文件，相对知识目录。 */
  files: string[];
}

export interface KnowledgeMiss {
  question: string;
  count: number;
}

export interface KnowledgeDayStat {
  day: string;
  /** 当天调用次数。 */
  calls: number;
  /** 当天空结果（命中 0 段）次数。 */
  empty: number;
  /** 空结果占比，0 到 1。 */
  emptyRatio: number;
  /** 当天最常搜不到的问题，最多三条，按次数降序。 */
  topMisses: KnowledgeMiss[];
}

/** 解析一行日志；空行和坏行交回 null。 */
export function parseKnowledgeLogLine(line: string): KnowledgeLogEntry | null;
/** 读整份日志，坏行跳过。 */
export function readKnowledgeLog(path: string): KnowledgeLogEntry[];
/** 按天汇总调用次数、空结果占比、最常搜不到的问题。 */
export function summarizeKnowledgeLog(entries: readonly KnowledgeLogEntry[]): KnowledgeDayStat[];
/** 把一天的汇总排成人话。 */
export function formatDayStat(stat: KnowledgeDayStat): string;
