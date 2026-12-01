import {
  lstat as fsLstat,
  mkdir as fsMkdir,
  realpath as fsRealpath,
  readdir as fsReaddir,
  readFile as fsReadFile,
  stat as fsStat,
  writeFile as fsWriteFile,
} from 'node:fs/promises';
import { Buffer } from 'node:buffer';
import { basename, dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path';

export interface KnowledgeDirent {
  name: string;
  isDirectory(): boolean;
  isFile(): boolean;
  isSymbolicLink(): boolean;
}

export interface KnowledgeSearchDependencies {
  readdir?: (directory: string, options: { withFileTypes: true }) => Promise<KnowledgeDirent[]>;
  readFile?: (path: string) => Promise<Uint8Array>;
  realpath?: (path: string) => Promise<string>;
  stat?: (path: string) => Promise<{ size: number; mtimeMs: number }>;
}

export interface KnowledgeNode {
  id: string;
  title: string;
  path: string;
  text: string;
  links: string[];
}

export interface KnowledgeLink {
  source: string;
  target: string;
}

export type ImageColor =
  | 'red'
  | 'orange'
  | 'yellow'
  | 'green'
  | 'cyan'
  | 'blue'
  | 'purple'
  | 'pink'
  | 'black'
  | 'white'
  | 'gray';
export type ImageStyle = '鲜艳' | '柔和' | '明亮' | '暗色' | '黑白';

export interface ImageAnalysis {
  width: number;
  height: number;
  color: ImageColor;
  style: ImageStyle;
  /** png 缩略图 data URL；解不出来时是空串。 */
  thumbnail: string;
}

/** 结果分两类：位图和 svg 算图片，pdf 与设计源文件算设计稿。 */
export type KnowledgeFileKind = 'image' | 'design';

export interface ImageSearchDependencies extends KnowledgeSearchDependencies {
  analyze?: (buffer: Uint8Array) => Promise<ImageAnalysis> | ImageAnalysis;
  /** 图片索引：命中就不再重算，新分析的结果随手记回去。 */
  index?: ImageIndexStore;
}

export interface ImageSearchResult {
  path: string;
  name: string;
  kind: KnowledgeFileKind;
  width: number;
  height: number;
  /** svg 和设计稿没有像素分析，这里是空串。 */
  color: ImageColor | '';
  style: ImageStyle | '';
  /** 预览：png 缩略图或 svg 原文的 data URL；空串表示取不到，界面显示文件类型图标。 */
  thumbnail: string;
}

const MAX_KNOWLEDGE_FILES = 1000;
const MAX_KNOWLEDGE_BYTES = 1024 * 1024;
const MAX_IMAGE_FILES = 300;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg']);
/** pdf 和设计源文件：不装解析库，能列出来、按文件名和所在文件夹搜。 */
const DESIGN_EXTENSIONS = new Set(['.pdf', '.psd', '.fig', '.sketch', '.ai']);
/** svg 原文直接当预览，太大就不留预览只列文件名。 */
const SVG_MAX_BYTES = 1024 * 1024;
/** 缩略图的最长边，原图更小就按原尺寸出。 */
const THUMBNAIL_MAX_EDGE = 96;

function inside(root: string, candidate: string): boolean {
  const path = relative(root, candidate);
  return path !== '' && path !== '..' && !path.startsWith(`..${sep}`);
}

function portable(path: string): string {
  return path.split(sep).join('/');
}

function decoder(): TextDecoder {
  return new TextDecoder('utf-8', { fatal: false });
}

function extractMarkdownTargets(text: string): string[] {
  const targets: string[] = [];
  for (const match of text.matchAll(/\[\[([^\]\n]+)\]\]/g)) {
    const target = match[1]!.split('|')[0]!.split('#')[0]!.trim();
    if (target) targets.push(target);
  }
  for (const match of text.matchAll(
    /!?\[[^\]\n]*\]\(\s*(?:<([^>\n]+)>|([^\s)]+))(?:\s+["'][^"']*["'])?\s*\)/g,
  )) {
    const target = (match[1] ?? match[2])!.split('#')[0]!.split('?')[0]!.trim();
    if (target) targets.push(target);
  }
  return targets;
}

function linkTarget(raw: string, wiki: boolean): string | null {
  let target = raw;
  try {
    target = decodeURIComponent(target);
  } catch {
    return null;
  }
  target = target.replace(/\\/g, '/').replace(/^\.\//, '');
  if (!target || target.startsWith('/') || /^[a-z][a-z\d+.-]*:/i.test(target)) return null;
  if (wiki) {
    target = target.replace(/\.md$/i, '');
    if (!target || target.endsWith('/')) return null;
    target += '.md';
  } else if (extname(target).toLowerCase() !== '.md') return null;
  return target;
}

async function canonicalFile(
  candidate: string,
  root: string,
  dependencies: Required<Pick<KnowledgeSearchDependencies, 'realpath'>>,
): Promise<string | null> {
  try {
    const actual = await dependencies.realpath(candidate);
    return inside(root, actual) ? actual : null;
  } catch {
    return null;
  }
}

/**
 * 笔记标题：正文里第一个一级标题（代码块里的不算），没有就用文件名。
 * README.md、说明.md 这类同名文件靠一级标题才分得清。
 */
export function noteTitle(text: string, fallback: string): string {
  let fenced = false;
  for (const line of text.split(/\r?\n/u)) {
    if (/^\s*(?:```|~~~)/u.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (fenced) continue;
    const match = /^#[ \t]+(.+?)[ \t#]*$/u.exec(line);
    if (match?.[1] !== undefined && match[1] !== '') return match[1];
  }
  return fallback;
}

/** 只读扫描 Markdown；节点 id 是相对目录的路径，path 是校验后的真实绝对路径。 */
export async function scanKnowledgeGraph(
  directory: string,
  dependencies: KnowledgeSearchDependencies = {},
): Promise<KnowledgeGraph> {
  const readdir = dependencies.readdir ?? fsReaddir;
  const readFile = dependencies.readFile ?? fsReadFile;
  const realpath = dependencies.realpath ?? fsRealpath;
  const stat = dependencies.stat ?? fsStat;
  const io = { readdir, readFile, realpath };
  let root: string;
  try {
    root = resolve(await realpath(resolve(directory)));
  } catch {
    return { nodes: [], links: [] };
  }

  const pending = [root];
  const files: { actual: string }[] = [];
  while (pending.length > 0 && files.length < MAX_KNOWLEDGE_FILES) {
    const current = pending.pop()!;
    let entries: KnowledgeDirent[];
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((left, right) => left.name.localeCompare(right.name));
    const directories: string[] = [];
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const candidate = resolve(current, entry.name);
      if (entry.isDirectory()) {
        const actual = await canonicalFile(candidate, root, io);
        if (actual) directories.push(actual);
      } else if (entry.isFile() && extname(entry.name).toLowerCase() === '.md') {
        const actual = await canonicalFile(candidate, root, io);
        if (actual) files.push({ actual });
        if (files.length >= MAX_KNOWLEDGE_FILES) break;
      }
    }
    pending.push(...directories.reverse());
  }

  const nodes: KnowledgeNode[] = [];
  for (const file of files) {
    try {
      if ((await stat(file.actual)).size > MAX_KNOWLEDGE_BYTES) continue;
      const bytes = await readFile(file.actual);
      if (bytes.byteLength > MAX_KNOWLEDGE_BYTES) continue;
      const text = decoder().decode(bytes);
      const id = portable(relative(root, file.actual));
      nodes.push({
        id,
        title: noteTitle(text, basename(file.actual, extname(file.actual))),
        path: file.actual,
        text,
        links: [],
      });
    } catch {
      // 单个文件消失、无权限或读取失败，不影响其余笔记。
    }
  }
  nodes.sort((left, right) => left.id.localeCompare(right.id));

  const byBasename = new Map<string, KnowledgeNode[]>();
  for (const node of nodes) {
    const name = basename(node.id).toLowerCase();
    const matches = byBasename.get(name) ?? [];
    matches.push(node);
    byBasename.set(name, matches);
  }
  const links: KnowledgeLink[] = [];
  for (const node of nodes) {
    const seen = new Set<string>();
    for (const match of node.text.matchAll(/(\[\[[^\]\n]+\]\]|!?\[[^\]\n]*\]\([^\n)]*\))/g)) {
      const wiki = match[1]!.startsWith('[[');
      const rawTargets = wiki ? [match[1]!.slice(2, -2)] : extractMarkdownTargets(match[1]!);
      for (const raw of rawTargets) {
        const target = linkTarget(raw, wiki);
        if (!target) continue;
        let resolved = await canonicalFile(
          resolve(root, relative(root, node.path), target),
          root,
          io,
        );
        if (!resolved) {
          const matches = byBasename.get(basename(target).toLowerCase()) ?? [];
          resolved = matches.length === 1 ? matches[0]!.path : null;
        }
        if (!resolved) continue;
        const targetNode = nodes.find((candidate) => candidate.path === resolved);
        if (!targetNode || seen.has(targetNode.id)) continue;
        seen.add(targetNode.id);
        node.links.push(targetNode.id);
        links.push({ source: node.id, target: targetNode.id });
      }
    }
  }
  return { nodes, links };
}

export interface KnowledgeGraph {
  nodes: KnowledgeNode[];
  links: KnowledgeLink[];
}

export interface KnowledgeRecommendation {
  path: string;
  title: string;
  score: number;
  reasons: string[];
}

export interface KnowledgeRecommendationOptions {
  directory: string;
  /** 直接复用资料库已经扫描出的节点、正文和链接，不重新读目录或文件。 */
  graph: KnowledgeGraph;
  limit?: number;
  realpath?: ((path: string) => Promise<string>) | undefined;
}

/** 中英文常用虚词只在这一处维护；中文按连续双字切分，因此单字虚词不会进入词项。 */
const COMMON_STOP_WORDS = new Set([
  'a',
  'an',
  'the',
  'and',
  'or',
  'but',
  'if',
  'then',
  'else',
  'when',
  'while',
  'is',
  'are',
  'was',
  'were',
  'be',
  'been',
  'being',
  'to',
  'of',
  'in',
  'on',
  'at',
  'for',
  'from',
  'by',
  'with',
  'as',
  'this',
  'that',
  'these',
  'those',
  'it',
  'its',
  'i',
  'we',
  'you',
  'he',
  'she',
  'they',
  'me',
  'us',
  'them',
  'my',
  'our',
  'your',
  'his',
  'her',
  'their',
  'not',
  'no',
  'do',
  'does',
  'did',
  'have',
  'has',
  'had',
  'can',
  'could',
  'will',
  'would',
  'should',
  'may',
  '一个',
  '一些',
  '这个',
  '那个',
  '这些',
  '那些',
  '我们',
  '你们',
  '他们',
  '她们',
  '它们',
  '自己',
  '可以',
  '没有',
  '不是',
  '因为',
  '所以',
  '但是',
  '如果',
  '已经',
  '还是',
  '以及',
  '或者',
  '而且',
  '然后',
  '对于',
  '关于',
  '由于',
  '通过',
  '进行',
  '需要',
  '时候',
  '什么',
  '怎么',
  '为了',
  '其中',
  '这样',
  '那样',
  '目前',
  '现在',
  '相关',
  '一样',
  '一般',
]);

function knowledgeTerms(text: string): Set<string> {
  const terms = new Set<string>();
  // 代码和链接地址不是正文词项；链接显示文字仍参与重叠计算。
  const prose = text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`\n]*`/g, ' ')
    .replace(/!?\[([^\]\n]*)\]\([^\n)]*\)/g, '$1')
    .replace(/\[\[([^\]\n|]+)(?:\|[^\]]+)?\]\]/g, '$1')
    .replace(/https?:\/\/\S+/gi, ' ');
  for (const match of prose.matchAll(/[A-Za-z]+(?:['-][A-Za-z]+)*/g)) {
    const word = match[0].toLowerCase();
    if (!COMMON_STOP_WORDS.has(word)) terms.add(word);
  }
  for (const match of prose.matchAll(/\p{Script=Han}+/gu)) {
    const run = match[0];
    for (let index = 0; index + 1 < run.length; index += 1) {
      const term = run.slice(index, index + 2);
      if (!COMMON_STOP_WORDS.has(term)) terms.add(term);
    }
  }
  return terms;
}

/** 同一份扫描图只切一次词、数一次每个词出现在几篇里；扫描图换了，缓存跟着失效。 */
const termCache = new WeakMap<
  KnowledgeGraph,
  { terms: Map<string, Set<string>>; documents: Map<string, number> }
>();

function graphTerms(graph: KnowledgeGraph) {
  const cached = termCache.get(graph);
  if (cached !== undefined) return cached;
  const terms = new Map(graph.nodes.map((node) => [node.id, knowledgeTerms(node.text)] as const));
  const documents = new Map<string, number>();
  for (const set of terms.values()) {
    for (const term of set) documents.set(term, (documents.get(term) ?? 0) + 1);
  }
  const value = { terms, documents };
  termCache.set(graph, value);
  return value;
}

/** 链接是用户亲手建的关系，分量最重；词项相似最多给一半，不会盖过一条链接。 */
const LINK_SCORE = 100;
const TERM_SCORE_MAX = 50;
/** 没有链接时，词项相似低于这一档就不推荐：长笔记之间碰巧共用的常见双字太多，算不上相关。 */
const MIN_TERM_SIMILARITY = 0.1;
/** 理由里最多列几个共同词：挑最少见的几个，最能说明两篇为什么相关。 */
const REASON_TERM_LIMIT = 5;

/**
 * 从现成的扫描图里挑相关 Markdown。链接优先；词项按「越少见越有分量」加权后算两篇的相似度，
 * 篇幅长短不影响分数；同目录只作轻微加权。
 * 路径先做 realpath 校验，且必须能在扫描图里找到，目录外或未索引的笔记一律拒绝。
 */
export async function recommendRelatedNotes(
  path: string,
  options: KnowledgeRecommendationOptions,
): Promise<KnowledgeRecommendation[]> {
  const realpath = options.realpath ?? fsRealpath;
  let root: string;
  let actual: string;
  try {
    [root, actual] = await Promise.all([
      realpath(resolve(options.directory)),
      realpath(resolve(path)),
    ]);
  } catch {
    throw new Error('笔记路径不存在');
  }
  if (!inside(root, actual)) throw new Error('笔记路径不在资料文件夹里');
  const source = options.graph.nodes.find((node) => node.path === actual);
  if (!source) throw new Error('笔记不在知识扫描结果里');
  const limit = options.limit ?? 5;
  if (!Number.isInteger(limit) || limit < 0 || limit > 20) {
    throw new Error('推荐数量必须是 0 到 20 的整数');
  }
  if (limit === 0) return [];

  const { terms, documents } = graphTerms(options.graph);
  const total = options.graph.nodes.length;
  // 平滑过的逆文档频率：出现的篇数越少，权重越高，且恒为正。
  const weight = (term: string): number => Math.log(1 + total / (documents.get(term) ?? 1));
  const norm = (set: ReadonlySet<string>): number =>
    Math.sqrt([...set].reduce((sum, term) => sum + weight(term) ** 2, 0));
  const sourceTerms = terms.get(source.id) ?? new Set<string>();
  const sourceNorm = norm(sourceTerms);
  const sourceLinks = new Set(source.links);
  const results: KnowledgeRecommendation[] = [];
  for (const candidate of options.graph.nodes) {
    if (candidate.id === source.id || !inside(root, candidate.path)) continue;
    const linkedBySource = sourceLinks.has(candidate.id);
    const linksToSource = candidate.links.includes(source.id);
    const candidateTerms = terms.get(candidate.id) ?? new Set<string>();
    const shared = [...sourceTerms].filter((term) => candidateTerms.has(term));
    const overlap = shared.reduce((sum, term) => sum + weight(term) ** 2, 0);
    const denominator = sourceNorm * norm(candidateTerms);
    const similarity = denominator === 0 ? 0 : overlap / denominator;
    const linked = linkedBySource || linksToSource;
    if (!linked && similarity < MIN_TERM_SIMILARITY) continue;
    const sameFolder = resolve(dirname(source.path)) === resolve(dirname(candidate.path));
    const score =
      (linkedBySource ? LINK_SCORE : 0) +
      (linksToSource ? LINK_SCORE : 0) +
      Math.round(similarity * TERM_SCORE_MAX) +
      (sameFolder ? 1 : 0);
    const reasons: string[] = [];
    if (linkedBySource && linksToSource) reasons.push('互相链接');
    else if (linkedBySource) reasons.push('当前笔记链接了它');
    else if (linksToSource) reasons.push('它链接了当前笔记');
    if (shared.length > 0) {
      const telling = shared
        .sort(
          (left, right) =>
            weight(right) - weight(left) || (left < right ? -1 : left > right ? 1 : 0),
        )
        .slice(0, REASON_TERM_LIMIT);
      reasons.push(`共同的词：${telling.join('、')}`);
    }
    if (sameFolder) {
      const folder = portable(relative(root, dirname(source.path)));
      reasons.push(folder === '' ? '都在资料文件夹最外层' : `在同一个文件夹：${folder}`);
    }
    results.push({ path: candidate.path, title: candidate.title, score, reasons });
  }
  return results
    .sort((left, right) => right.score - left.score || left.path.localeCompare(right.path))
    .slice(0, limit);
}

export interface KnowledgePassage {
  path: string;
  title: string;
  heading: string;
  startLine: number;
  endLine: number;
  text: string;
  score: number;
  matched: string[];
}

export interface KnowledgePassageSearchOptions {
  graph: KnowledgeGraph;
  limit?: number;
}

interface PassageLine {
  text: string;
  line: number;
}

interface RawPassage {
  heading: string;
  lines: PassageLine[];
}

interface IndexedPassage {
  passage: Omit<KnowledgePassage, 'score' | 'matched'>;
  terms: Set<string>;
}

const MAX_PASSAGE_CHARACTERS = 600;
const MATCHED_TERM_LIMIT = 5;

function openingFence(line: string): { marker: string; length: number } | null {
  const match = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
  return match ? { marker: match[1]![0]!, length: match[1]!.length } : null;
}

function closesFence(line: string, fence: { marker: string; length: number }): boolean {
  const match = /^\s{0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
  return match !== null && match[1]!.startsWith(fence.marker) && match[1]!.length >= fence.length;
}

function splitLongPassage(
  node: KnowledgeNode,
  raw: RawPassage,
): Omit<KnowledgePassage, 'score' | 'matched'>[] {
  const passages: Omit<KnowledgePassage, 'score' | 'matched'>[] = [];
  let lines: PassageLine[] = [];
  let characters = 0;
  const flush = (): void => {
    if (lines.length === 0) return;
    passages.push({
      path: node.path,
      title: node.title,
      heading: raw.heading,
      startLine: lines[0]!.line,
      endLine: lines[lines.length - 1]!.line,
      text: lines.map((line) => line.text).join('\n'),
    });
    lines = [];
    characters = 0;
  };
  for (const line of raw.lines) {
    const lineCharacters = Array.from(line.text).length;
    const addedCharacters = lineCharacters + (lines.length === 0 ? 0 : 1);
    if (lines.length > 0 && characters + addedCharacters > MAX_PASSAGE_CHARACTERS) flush();
    lines.push(line);
    characters += lineCharacters + (lines.length === 1 ? 0 : 1);
  }
  flush();
  return passages;
}

function notePassages(node: KnowledgeNode): Omit<KnowledgePassage, 'score' | 'matched'>[] {
  const sourceLines = node.text.split(/\r\n|\n|\r/);
  const rawPassages: RawPassage[] = [];
  let current: RawPassage | null = null;
  let heading = '';
  let fence: { marker: string; length: number } | null = null;
  const flush = (): void => {
    if (current !== null && current.lines.length > 0) rawPassages.push(current);
    current = null;
  };
  const append = (line: PassageLine): void => {
    current ??= { heading, lines: [] };
    current.lines.push(line);
  };

  for (let index = 0; index < sourceLines.length; index += 1) {
    const text = sourceLines[index]!;
    const line = { text, line: index + 1 };
    if (/^\s*$/.test(text)) {
      flush();
      continue;
    }
    if (fence !== null) {
      append(line);
      if (closesFence(text, fence)) fence = null;
      continue;
    }
    const nextFence = openingFence(text);
    if (nextFence !== null) {
      fence = nextFence;
      append(line);
      continue;
    }
    const atxHeading = /^\s{0,3}#{1,6}(?:[ \t]+|$)(.*)$/.exec(text);
    if (atxHeading !== null) {
      flush();
      heading = atxHeading[1]!.replace(/[ \t]+#+[ \t]*$/, '').trim();
      current = { heading, lines: [line] };
      continue;
    }
    const underline = sourceLines[index + 1];
    const startsList = /^\s{0,3}(?:[-+*]|\d+[.)])\s/.test(text);
    if (underline !== undefined && !startsList && /^\s*(=+|-+)\s*$/.test(underline)) {
      flush();
      heading = text.trim();
      current = {
        heading,
        lines: [line, { text: underline, line: index + 2 }],
      };
      index += 1;
      continue;
    }
    append(line);
  }
  flush();
  return rawPassages.flatMap((raw) => splitLongPassage(node, raw));
}

/** 段落级词项缓存也挂在扫描图上：图不变，切段、切词和段频次都只算一次。 */
const passageTermCache = new WeakMap<
  KnowledgeGraph,
  { passages: IndexedPassage[]; documents: Map<string, number> }
>();

function graphPassages(graph: KnowledgeGraph) {
  const cached = passageTermCache.get(graph);
  if (cached !== undefined) return cached;
  const passages: IndexedPassage[] = [];
  for (const node of graph.nodes) {
    for (const passage of notePassages(node)) {
      passages.push({ passage, terms: knowledgeTerms(passage.text) });
    }
  }
  const documents = new Map<string, number>();
  for (const item of passages) {
    for (const term of item.terms) documents.set(term, (documents.get(term) ?? 0) + 1);
  }
  const value = { passages, documents };
  passageTermCache.set(graph, value);
  return value;
}

/** 全部段落（不带词项），按意思找建索引用；和按词找是同一套切法，两边的段落对得上。 */
export function knowledgePassages(
  graph: KnowledgeGraph,
): Omit<KnowledgePassage, 'score' | 'matched'>[] {
  return graphPassages(graph).passages.map((item) => item.passage);
}

/** 按问题词项检索原文段落；词越少见权重越高，没有任何词项命中的段落不返回。 */
export function searchPassages(
  question: string,
  options: KnowledgePassageSearchOptions,
): KnowledgePassage[] {
  const { limit = 5 } = options;
  if (!Number.isInteger(limit) || limit < 1 || limit > 20) {
    throw new Error('段落数量必须是 1 到 20 的整数');
  }
  const questionTerms = knowledgeTerms(question);
  if (questionTerms.size === 0) return [];

  const { passages, documents } = graphPassages(options.graph);
  const total = passages.length;
  const weight = (term: string): number => Math.log(1 + total / (documents.get(term) ?? 1));
  const results: KnowledgePassage[] = [];
  for (const item of passages) {
    const matched = [...questionTerms].filter((term) => item.terms.has(term));
    if (matched.length === 0) continue;
    matched.sort(
      (left, right) => weight(right) - weight(left) || (left < right ? -1 : left > right ? 1 : 0),
    );
    const score = matched.reduce((sum, term) => sum + weight(term), 0);
    results.push({ ...item.passage, score, matched: matched.slice(0, MATCHED_TERM_LIMIT) });
  }
  return results
    .sort(
      (left, right) =>
        right.score - left.score ||
        left.path.localeCompare(right.path) ||
        left.startLine - right.startLine ||
        left.endLine - right.endLine,
    )
    .slice(0, limit);
}

const COLOR_ALIASES: Record<string, ImageColor> = {
  red: 'red',
  红: 'red',
  红色: 'red',
  orange: 'orange',
  橙: 'orange',
  橙色: 'orange',
  yellow: 'yellow',
  黄: 'yellow',
  黄色: 'yellow',
  green: 'green',
  绿: 'green',
  绿色: 'green',
  cyan: 'cyan',
  青: 'cyan',
  青色: 'cyan',
  blue: 'blue',
  蓝: 'blue',
  蓝色: 'blue',
  purple: 'purple',
  紫: 'purple',
  紫色: 'purple',
  pink: 'pink',
  粉: 'pink',
  粉色: 'pink',
  black: 'black',
  黑: 'black',
  黑色: 'black',
  white: 'white',
  白: 'white',
  白色: 'white',
  gray: 'gray',
  grey: 'gray',
  灰: 'gray',
  灰色: 'gray',
};

/** 递归只读搜图与设计稿；分析器由主进程注入，本模块不依赖 Electron。 */
export async function searchImages(
  directory: string,
  query: string,
  color: string,
  style: string,
  dependencies: ImageSearchDependencies = {},
): Promise<ImageSearchResult[]> {
  const readdir = dependencies.readdir ?? fsReaddir;
  const readFile = dependencies.readFile ?? fsReadFile;
  const realpath = dependencies.realpath ?? fsRealpath;
  const stat = dependencies.stat ?? fsStat;
  const io = { readdir, readFile, realpath };
  let root: string;
  try {
    root = resolve(await realpath(resolve(directory)));
  } catch {
    return [];
  }
  const wantedColor = COLOR_ALIASES[color.trim().toLowerCase()];
  if (color.trim() && !wantedColor) return [];
  if (!dependencies.analyze) throw new Error('searchImages 需要注入 analyze');
  const analyze = dependencies.analyze;
  const wantedStyle = style.trim();
  const wantedName = query.trim().toLowerCase();
  const cache = dependencies.index === undefined ? null : await dependencies.index.load();
  let dirty = false;
  const remember = (entry: ImageIndexEntry): ImageIndexEntry => {
    if (cache !== null) {
      cache.entries[entry.path] = entry;
      dirty = true;
    }
    return entry;
  };
  const pending = [root];
  const results: ImageSearchResult[] = [];
  while (pending.length > 0 && results.length < MAX_IMAGE_FILES) {
    const current = pending.pop()!;
    let entries: KnowledgeDirent[];
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((left, right) => left.name.localeCompare(right.name));
    const directories: string[] = [];
    for (const entry of entries) {
      if (results.length >= MAX_IMAGE_FILES) break;
      if (entry.isSymbolicLink()) continue;
      const candidate = resolve(current, entry.name);
      if (entry.isDirectory()) {
        const actual = await canonicalFile(candidate, root, io);
        if (actual) directories.push(actual);
        continue;
      }
      const ext = extname(entry.name).toLowerCase();
      const design = DESIGN_EXTENSIONS.has(ext);
      if (!entry.isFile() || !(IMAGE_EXTENSIONS.has(ext) || design)) continue;
      const actual = await canonicalFile(candidate, root, io);
      if (!actual) continue;
      // 设计稿额外认所在文件夹：pdf 和源文件常按目录组织，文件名未必带关键词。
      const folder = portable(relative(root, current)).toLowerCase();
      if (
        wantedName &&
        !entry.name.toLowerCase().includes(wantedName) &&
        !(design && folder.includes(wantedName))
      ) {
        continue;
      }
      try {
        const stats = await stat(actual);
        const cached = cache?.entries[actual];
        // 大小和修改时间都没变就直接用索引，不读文件也不重算。
        const row =
          cached?.size === stats.size && cached.mtimeMs === stats.mtimeMs
            ? cached
            : remember(
                await analyzeKnowledgeFile(actual, entry.name, ext, stats, readFile, analyze),
              );
        if (wantedColor && row.color !== wantedColor) continue;
        if (wantedStyle && row.style !== wantedStyle) continue;
        results.push({ ...row });
      } catch {
        // 坏图片、读不了或分析失败只跳过当前文件。
      }
    }
    pending.push(...directories.reverse());
  }
  if (cache !== null && dirty) {
    try {
      await dependencies.index!.save(cache);
    } catch {
      // 索引写不进去不影响本次搜索，下次再补。
    }
  }
  return results;
}

async function analyzeKnowledgeFile(
  path: string,
  name: string,
  ext: string,
  stats: { size: number; mtimeMs: number },
  readFile: (path: string) => Promise<Uint8Array>,
  analyze: (buffer: Uint8Array) => Promise<ImageAnalysis> | ImageAnalysis,
): Promise<ImageIndexEntry> {
  if (ext === '.svg') {
    let width = 0;
    let height = 0;
    let thumbnail = '';
    if (stats.size <= SVG_MAX_BYTES) {
      // 不装解析库：svg 原文就是预览，宽高从根元素的 width/height 或 viewBox 里读。
      const text = decoder().decode(await readFile(path));
      const dims = svgDimensions(text);
      width = dims?.width ?? 0;
      height = dims?.height ?? 0;
      thumbnail = `data:image/svg+xml;base64,${Buffer.from(text, 'utf8').toString('base64')}`;
    }
    return { path, name, kind: 'image', width, height, color: '', style: '', thumbnail, ...stats };
  }
  if (DESIGN_EXTENSIONS.has(ext)) {
    let preview: ImageAnalysis | null = null;
    if (stats.size <= MAX_IMAGE_BYTES) {
      const bytes = await readFile(path);
      if (bytes.byteLength <= MAX_IMAGE_BYTES) {
        // 有内嵌预览就交给平台解码器取；解不出来就留给界面画文件类型图标。
        try {
          preview = await analyze(bytes);
        } catch {
          preview = null;
        }
      }
    }
    return {
      path,
      name,
      kind: 'design',
      width: preview?.width ?? 0,
      height: preview?.height ?? 0,
      color: preview?.color ?? '',
      style: preview?.style ?? '',
      thumbnail: preview?.thumbnail ?? '',
      ...stats,
    };
  }
  if (stats.size > MAX_IMAGE_BYTES) throw new Error('图片超过大小上限');
  const bytes = await readFile(path);
  if (bytes.byteLength > MAX_IMAGE_BYTES) throw new Error('图片超过大小上限');
  const analysis = await analyze(bytes);
  return { path, name, kind: 'image', ...analysis, ...stats };
}

/** 从 svg 根元素读宽高：先认 width/height（px 或无单位），没有就用 viewBox。 */
export function svgDimensions(text: string): { width: number; height: number } | null {
  const tag = /<svg\b[^>]*/i.exec(text)?.[0] ?? '';
  const attr = (name: string): string | null => {
    const match = new RegExp(`${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, 'i').exec(tag);
    return match?.[2] ?? match?.[3] ?? null;
  };
  const length = (value: string | null): number => {
    if (value === null) return 0;
    const match = /^\s*([\d.]+)\s*(?:px)?\s*$/i.exec(value);
    return match === null ? 0 : Number(match[1]);
  };
  const width = length(attr('width'));
  const height = length(attr('height'));
  if (width > 0 && height > 0) return { width, height };
  const box = (attr('viewBox') ?? '')
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  if (
    box.length === 4 &&
    box.every((item) => Number.isFinite(item)) &&
    box[2]! > 0 &&
    box[3]! > 0
  ) {
    return { width: box[2]!, height: box[3]! };
  }
  return null;
}

/** 图片搜索的持久索引：一份 JSON 放在数据文件夹的「缓存/知识索引」下，删了能重建。 */
export const IMAGE_INDEX_FILE_NAME = '图片索引.json';

export interface ImageIndexEntry extends ImageSearchResult {
  /** stat 里的两项：都没变就认为文件没变，直接复用索引。 */
  size: number;
  mtimeMs: number;
}

export interface ImageIndexFile {
  version: 1;
  entries: Record<string, ImageIndexEntry>;
}

export interface ImageIndexStore {
  load(): Promise<ImageIndexFile>;
  save(index: ImageIndexFile): Promise<void>;
}

export function emptyImageIndex(): ImageIndexFile {
  return { version: 1, entries: {} };
}

function indexEntryFrom(value: Record<string, unknown>): ImageIndexEntry | null {
  if (
    typeof value['path'] !== 'string' ||
    typeof value['size'] !== 'number' ||
    typeof value['mtimeMs'] !== 'number'
  ) {
    return null;
  }
  return {
    path: value['path'],
    name: typeof value['name'] === 'string' ? value['name'] : basename(value['path']),
    kind: value['kind'] === 'design' ? 'design' : 'image',
    width: typeof value['width'] === 'number' ? value['width'] : 0,
    height: typeof value['height'] === 'number' ? value['height'] : 0,
    color: typeof value['color'] === 'string' ? (value['color'] as ImageColor | '') : '',
    style: typeof value['style'] === 'string' ? (value['style'] as ImageStyle | '') : '',
    thumbnail: typeof value['thumbnail'] === 'string' ? value['thumbnail'] : '',
    size: value['size'],
    mtimeMs: value['mtimeMs'],
  };
}

/** 用一份 JSON 文件当索引：读坏了或还没有都当空索引，删了能重建。 */
export function createFileImageIndexStore(
  filePath: string,
  dependencies: {
    readFile?: (path: string) => Promise<Uint8Array>;
    writeFile?: (path: string, data: Uint8Array) => Promise<void>;
    mkdir?: (path: string, options: { recursive: true }) => Promise<string | undefined>;
  } = {},
): ImageIndexStore {
  const readFile = dependencies.readFile ?? fsReadFile;
  const writeFile = dependencies.writeFile ?? fsWriteFile;
  const mkdir = dependencies.mkdir ?? fsMkdir;
  return {
    async load(): Promise<ImageIndexFile> {
      try {
        const parsed: unknown = JSON.parse(decoder().decode(await readFile(filePath)));
        if (typeof parsed !== 'object' || parsed === null) return emptyImageIndex();
        const record = parsed as Record<string, unknown>;
        if (
          record['version'] !== 1 ||
          typeof record['entries'] !== 'object' ||
          record['entries'] === null
        ) {
          return emptyImageIndex();
        }
        const entries: Record<string, ImageIndexEntry> = {};
        for (const value of Object.values(record['entries'] as Record<string, unknown>)) {
          if (typeof value !== 'object' || value === null) continue;
          const entry = indexEntryFrom(value as Record<string, unknown>);
          if (entry !== null) entries[entry.path] = entry;
        }
        return { version: 1, entries };
      } catch {
        return emptyImageIndex();
      }
    },
    async save(index: ImageIndexFile): Promise<void> {
      await mkdir(dirname(filePath), { recursive: true });
      await writeFile(filePath, Buffer.from(JSON.stringify(index), 'utf8'));
    },
  };
}

export interface KnowledgeFileCheckDependencies {
  realpath?: (path: string) => Promise<string>;
  lstat?: (path: string) => Promise<{ isSymbolicLink(): boolean }>;
}

export interface KnowledgeFileSource {
  /** 当前知识目录（设置的绝对路径）；空串表示还没搜索过。 */
  directory: () => string;
  /** 图片索引里登记过的绝对路径。 */
  indexed: () => ReadonlySet<string>;
}

/**
 * 「知识库」来源的受控文件校验：只放行图片索引里登记过、确实在知识目录里、
 * 且不是符号链接的文件；其余一律拒绝并说明原因。
 */
export function createKnowledgeFileValidator(
  source: KnowledgeFileSource,
  dependencies: KnowledgeFileCheckDependencies = {},
): (id: string) => Promise<string> {
  const realpath = dependencies.realpath ?? fsRealpath;
  const lstat = dependencies.lstat ?? fsLstat;
  return async (id: string): Promise<string> => {
    const directory = source.directory().trim();
    if (directory === '') throw new Error('还没搜过资料文件夹，请先在资料库搜索一次');
    if (!isAbsolute(id)) throw new Error('文件标识不是本机绝对路径');
    if (!source.indexed().has(id)) throw new Error('文件不在知识索引里，请重新搜索后再操作');
    let link: { isSymbolicLink(): boolean };
    try {
      link = await lstat(id);
    } catch {
      throw new Error('文件已不存在或读不了');
    }
    if (link.isSymbolicLink()) throw new Error('文件是符号链接，不允许操作');
    let root: string;
    try {
      root = await realpath(directory);
    } catch {
      throw new Error('资料文件夹读不了，先确认设置里的目录还在');
    }
    let actual: string;
    try {
      actual = await realpath(id);
    } catch {
      throw new Error('文件已不存在或读不了');
    }
    if (!inside(root, actual)) throw new Error('文件不在资料文件夹里，不允许操作');
    return actual;
  };
}

interface NativeBitmap {
  width: number;
  height: number;
  data: Buffer;
}

interface NativeImage {
  createFromBuffer(buffer: Buffer): {
    getSize?(): { width: number; height: number };
    resize(options: { width: number; height: number }): {
      getSize?(): { width: number; height: number };
      toBitmap(): NativeBitmap | Buffer;
      toPNG?(): Buffer;
    };
  };
}

/** 在最长边 maxEdge 内等比缩（不放大）。 */
function fitWithin(
  width: number,
  height: number,
  maxEdge: number,
): { width: number; height: number } {
  const scale = Math.min(maxEdge / width, maxEdge / height, 1);
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

function rgbToHsv(red: number, green: number, blue: number): [number, number, number] {
  const r = red / 255;
  const g = green / 255;
  const b = blue / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  let hue = 0;
  if (delta > 0) {
    if (max === r) hue = ((g - b) / delta) % 6;
    else if (max === g) hue = (b - r) / delta + 2;
    else hue = (r - g) / delta + 4;
    hue *= 60;
    if (hue < 0) hue += 360;
  }
  return [hue, max === 0 ? 0 : delta / max, max];
}

function colorFromHsv(hue: number, saturation: number, value: number): ImageColor {
  if (value < 0.12) return 'black';
  if (saturation < 0.12) return value > 0.9 ? 'white' : 'gray';
  if (hue < 15 || hue >= 345) return 'red';
  if (hue < 45) return 'orange';
  if (hue < 70) return 'yellow';
  if (hue < 165) return 'green';
  if (hue < 195) return 'cyan';
  if (hue < 255) return 'blue';
  if (hue < 290) return 'purple';
  return 'pink';
}

/** 读原图尺寸，留一份缩略图（PNG data URL），再按缩略图像素的平均 HSV 与饱和度/明度归类。 */
export function analyzeImage(buffer: Uint8Array, nativeImage: NativeImage): ImageAnalysis {
  const source = nativeImage.createFromBuffer(Buffer.from(buffer));
  const original = source.getSize?.();
  if (
    !original ||
    !Number.isInteger(original.width) ||
    !Number.isInteger(original.height) ||
    original.width <= 0 ||
    original.height <= 0
  ) {
    throw new Error('图片尺寸无效');
  }
  const resized = source.resize(fitWithin(original.width, original.height, THUMBNAIL_MAX_EDGE));
  const png = resized.toPNG?.();
  const raw = resized.toBitmap();
  const size = Buffer.isBuffer(raw) ? resized.getSize?.() : undefined;
  const bitmap: NativeBitmap = Buffer.isBuffer(raw)
    ? { width: size?.width ?? 0, height: size?.height ?? 0, data: raw }
    : raw;
  if (
    !Number.isInteger(bitmap.width) ||
    !Number.isInteger(bitmap.height) ||
    bitmap.width <= 0 ||
    bitmap.height <= 0 ||
    bitmap.data.length < bitmap.width * bitmap.height * 4
  ) {
    throw new Error('图片位图数据无效');
  }
  let red = 0;
  let green = 0;
  let blue = 0;
  let saturation = 0;
  let value = 0;
  let count = 0;
  for (let index = 0; index < bitmap.width * bitmap.height; index += 1) {
    const offset = index * 4;
    if (bitmap.data[offset + 3] === 0) continue;
    const r = bitmap.data[offset]!;
    const g = bitmap.data[offset + 1]!;
    const b = bitmap.data[offset + 2]!;
    const hsv = rgbToHsv(r, g, b);
    red += r;
    green += g;
    blue += b;
    saturation += hsv[1];
    value += hsv[2];
    count += 1;
  }
  if (count === 0) throw new Error('图片没有可见像素');
  saturation /= count;
  value /= count;
  const average = rgbToHsv(red / count, green / count, blue / count);
  const color = colorFromHsv(average[0], average[1], average[2]);
  const style: ImageStyle =
    saturation < 0.08
      ? '黑白'
      : value < 0.3
        ? '暗色'
        : saturation >= 0.35
          ? '鲜艳'
          : value > 0.78
            ? '明亮'
            : '柔和';
  return {
    width: original.width,
    height: original.height,
    color,
    style,
    thumbnail:
      png !== undefined && png.length > 0 ? `data:image/png;base64,${png.toString('base64')}` : '',
  };
}
