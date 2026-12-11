import { Buffer } from 'node:buffer';
import { basename, dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { TextDecoder } from 'node:util';

/**
 * 「资料库」插件后端：只搬外壳里不依赖 Electron 的纯逻辑。
 * 读文件、列目录、查真实路径这些动作由基座经 ctx.fs 下发，本模块不直接碰 fs：
 * 没注入对应能力时，一调用就报错说清楚缺哪一样，不偷偷去读本机文件。
 */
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
function inside(root, candidate) {
  const path = relative(root, candidate);
  // 跨盘时 relative 回的是绝对路径（例如 D:\secret.md），不能当成在根目录里面。
  return !isAbsolute(path) && path !== '' && path !== '..' && !path.startsWith(`..${sep}`);
}
function portable(path) {
  return path.split(sep).join('/');
}

/**
 * 目录锚点：只收各范围根和它所在的仓库根，不往上爬十层父目录。
 * 仓库根按风的目录约定还原：docs/代码结构、docs/机制、docs/测试状态 三份文档范围往上只到
 * 仓库根的 docs 一层就停；记忆仓库（…/数据/我的）自己就是仓库根，不再往上还原上层路径，
 * 否则「风」「数据」这类上层目录名会成锚点，dir 填它们就整库命中。
 * 插件服务端不许直接引 node:fs 探测 .git，这里按约定还原，不起 git 进程；调用方有真实
 * 仓库根时经 repoRootList 显式传入（优先采用）。同一范围根下同名目录（我的/插件 与
 * docs/代码结构/插件）按锚点长度从长到短试，先匹配最贴切的一层；要不要带仓库前缀由
 * 用户给的 dir 决定，不额外改字。
 */
export function knowledgeDirAnchorsOf(rootList, repoRootList = []) {
  const set = new Set();
  for (const root of Array.isArray(rootList) ? rootList : []) {
    if (typeof root !== 'string' || root === '') continue;
    const abs = portable(resolve(root)).replace(/\/+$/u, '');
    set.add(abs);
    // 文档范围在仓库根的 docs/ 下：仓库根和 docs 目录都收作锚点，找到这层就停，不再往上。
    const docs = /^(.*)\/docs\/(代码结构|机制|测试状态)$/iu.exec(abs);
    if (docs?.[1]) {
      set.add(docs[1]);
      set.add(docs[1] + '/docs');
    }
    // 记忆仓库自己就是仓库根：不按 /数据/我的 裁上层，避免「风」「数据」成锚点。
  }
  for (const root of Array.isArray(repoRootList) ? repoRootList : []) {
    if (typeof root === 'string' && root !== '') {
      set.add(portable(resolve(root)).replace(/\/+$/u, ''));
    }
  }
  return [...set].sort((a, b) => b.length - a.length);
}
/** 一段命中相对用户锚点的目录（用户 dir 的口径），找不到锚点时退回第一个范围根。 */
export function userDirOf(anchors, path, wanted) {
  const wantedDir =
    typeof wanted === 'string' ? portable(wanted).replace(/^\.\//u, '').replace(/\/+$/u, '') : '';
  let first = '';
  for (const anchor of Array.isArray(anchors) ? anchors : []) {
    const rel = relative(anchor, path);
    if (rel === '' || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) continue;
    const portablePath = portable(rel);
    const slash = portablePath.lastIndexOf('/');
    const dir = slash < 0 ? '' : portablePath.slice(0, slash);
    if (first === '') first = dir;
    if (wantedDir !== '' && (dir === wantedDir || dir.startsWith(wantedDir + '/'))) return dir;
  }
  return first;
}
function decoder() {
  return new TextDecoder('utf-8', { fatal: false });
}

/**
 * 没注入文件读写能力时的替身：一调用就报错说清缺哪一样能力。
 * 做成替身而不是当场抛错，是为了保住「先判目录、再读文件」这类先后次序：
 * 目录本来就无效时，不该先为读文件的能力报错。
 */
function missingFs(name) {
  return () => {
    throw new Error(`资料库还没接上文件读写能力（${name}）：要读写的部分留到下一轮经 ctx.fs 走。`);
  };
}
function extractMarkdownTargets(text) {
  const targets = [];
  for (const match of text.matchAll(/\[\[([^\]\n]+)\]\]/g)) {
    const target = match[1].split('|')[0].split('#')[0].trim();
    if (target) targets.push(target);
  }
  for (const match of text.matchAll(
    /!?\[[^\]\n]*\]\(\s*(?:<([^>\n]+)>|([^\s)]+))(?:\s+["'][^"']*["'])?\s*\)/g,
  )) {
    const target = (match[1] ?? match[2]).split('#')[0].split('?')[0].trim();
    if (target) targets.push(target);
  }
  return targets;
}
function linkTarget(raw, wiki) {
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
async function canonicalFile(candidate, root, dependencies) {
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
export function noteTitle(text, fallback) {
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
/** 笔记开头的 frontmatter tags：支持 tags: [甲, 乙] 和下面逐行 - 标签，和命令行那半同一套写法。 */
export function noteTags(text) {
  const source = typeof text === 'string' ? text.replace(/^\uFEFF/u, '') : '';
  const frontmatter = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/u.exec(source)?.[1];
  if (frontmatter === undefined) return [];
  const tags = [];
  const lines = frontmatter.split(/\r?\n/u);
  const clean = (value) => value.trim().replace(/^['"]/u, '').replace(/['"]$/u, '');
  for (let index = 0; index < lines.length; index += 1) {
    const inline = /^\s*tags\s*:\s*(.*)$/iu.exec(lines[index] ?? '');
    if (inline === null) continue;
    const value = (inline[1] ?? '').trim();
    if (value !== '') {
      const items = value.replace(/^\[/u, '').replace(/\]$/u, '');
      for (const item of items.split(',')) {
        const tag = clean(item);
        if (tag !== '') tags.push(tag);
      }
      continue;
    }
    for (let next = index + 1; next < lines.length; next += 1) {
      const item = /^\s+-\s+(.+?)\s*$/u.exec(lines[next] ?? '');
      if (item === null) break;
      const tag = clean(item[1] ?? '');
      if (tag !== '') tags.push(tag);
    }
  }
  return [...new Set(tags)];
}
/** 遍历目录，收集所有 Markdown 文件的真实路径；目录链接去重，超上限的记下来。 */
async function walkMarkdownFiles(root, io) {
  const readdir = io.readdir;
  const pending = [root];
  const visited = new Set([root]);
  const files = [];
  let overLimit = 0;
  while (pending.length > 0) {
    const current = pending.pop();
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((left, right) => left.name.localeCompare(right.name));
    const directories = [];
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const candidate = resolve(current, entry.name);
      if (entry.isDirectory()) {
        const actual = await canonicalFile(candidate, root, io);
        // 目录链接（Windows junction）会被当成普通目录跟进来；真实路径已经排过队的就不再入队，
        // 免得指回上级时来回扫同一个真实目录，图里也出现重复笔记。
        if (actual && !visited.has(actual)) {
          visited.add(actual);
          directories.push(actual);
        }
      } else if (entry.isFile() && extname(entry.name).toLowerCase() === '.md') {
        const actual = await canonicalFile(candidate, root, io);
        if (!actual) continue;
        if (files.length < MAX_KNOWLEDGE_FILES) files.push({ actual });
        else overLimit += 1;
      }
    }
    pending.push(...directories.reverse());
  }
  return { files, overLimit };
}

/** 读一篇笔记建节点，带修改时间和大小供增量刷新比对；过大或读不到返回 null。 */
async function readNoteNode(file, root, io, stats) {
  if (stats.size > MAX_KNOWLEDGE_BYTES) return null;
  const bytes = await io.readFile(file.actual);
  if (bytes.byteLength > MAX_KNOWLEDGE_BYTES) return null;
  const text = decoder().decode(bytes);
  const id = portable(relative(root, file.actual));
  const parent = portable(dirname(id));
  return {
    id,
    title: noteTitle(text, basename(file.actual, extname(file.actual))),
    path: file.actual,
    text,
    links: [],
    dir: parent === '.' ? '' : parent.replace(/^\.\//u, ''),
    tags: noteTags(text),
    mtimeMs: stats.mtimeMs,
    size: stats.size,
  };
}

/** 按节点正文里的链接关系建边；节点先按 id 排序，basename 相同才按名字兜底。 */
async function buildLinks(nodes, root, io) {
  nodes.sort((left, right) => left.id.localeCompare(right.id));
  const byBasename = new Map();
  for (const node of nodes) {
    const name = basename(node.id).toLowerCase();
    const matches = byBasename.get(name) ?? [];
    matches.push(node);
    byBasename.set(name, matches);
  }
  const links = [];
  for (const node of nodes) {
    node.links = [];
    const seen = new Set();
    for (const match of node.text.matchAll(/(\[\[[^\]\n]+\]\]|!?\[[^\]\n]*\]\([^\n)]*\))/g)) {
      const wiki = match[1].startsWith('[[');
      const rawTargets = wiki ? [match[1].slice(2, -2)] : extractMarkdownTargets(match[1]);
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
          resolved = matches.length === 1 ? matches[0].path : null;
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
  return links;
}

/** 只读扫描 Markdown；节点 id 是相对目录的路径，path 是校验后的真实绝对路径。 */
/** 后台增量图缓存：按 dependencies 对象挂，长驻调用方复用同一份，一次性测试互不干扰。 */
const graphScanCache = new WeakMap();
/** 同一份目录 30 秒内只扫一次，过期后台按修改时间和大小增量更新，搜索不等。 */
const GRAPH_SCAN_TTL_MS = 30_000;

/** 后台增量刷新：旧图不重写，在途只跑一份，失败兜底旧图。 */
function refreshGraphInBackground(cache, directory, dependencies, previous) {
  if (cache.inFlight !== null) return cache.inFlight;
  const running = refreshKnowledgeGraph(directory, previous, dependencies)
    .then((graph) => {
      cache.graph = graph;
      cache.at = Date.now();
      return graph;
    })
    .catch(() => cache.graph)
    .finally(() => {
      cache.inFlight = null;
    });
  cache.inFlight = running;
  return running;
}

export async function scanKnowledgeGraph(directory, dependencies = {}) {
  if (dependencies !== null && typeof dependencies === 'object') {
    let cache = graphScanCache.get(dependencies);
    if (cache === undefined) {
      cache = new Map();
      graphScanCache.set(dependencies, cache);
    }
    const key = resolve(directory);
    const entry = cache.get(key);
    if (entry !== undefined) {
      if (Date.now() - entry.at < GRAPH_SCAN_TTL_MS) return entry.graph;
      if (entry.inFlight === null)
        refreshGraphInBackground(entry, directory, dependencies, entry.graph);
      return entry.graph;
    }
    const graph = await scanGraphOnce(directory, dependencies);
    cache.set(key, { graph, at: Date.now(), inFlight: null });
    return graph;
  }
  return scanGraphOnce(directory, dependencies);
}

/** 真扫一遍的实现，首次或一次性调用时用。 */
async function scanGraphOnce(directory, dependencies) {
  const readdir = dependencies.readdir ?? missingFs('readdir');
  const readFile = dependencies.readFile ?? missingFs('readFile');
  const realpath = dependencies.realpath ?? missingFs('realpath');
  const stat = dependencies.stat ?? missingFs('stat');
  const io = { readdir, readFile, realpath };
  let root;
  try {
    root = resolve(await realpath(resolve(directory)));
  } catch {
    return { nodes: [], links: [], skipped: { count: 0, reasons: [] } };
  }
  const { files, overLimit } = await walkMarkdownFiles(root, io);
  const nodes = [];
  let tooLarge = 0;
  for (const file of files) {
    try {
      const stats = await stat(file.actual);
      const node = await readNoteNode(file, root, io, stats);
      if (node === null) {
        tooLarge += 1;
        continue;
      }
      nodes.push(node);
    } catch {
      // 单个文件消失、无权限或读取失败，不影响其余笔记。
    }
  }
  const links = await buildLinks(nodes, root, io);
  const skipped = { count: tooLarge + overLimit, reasons: [] };
  if (tooLarge > 0) skipped.reasons.push('过大');
  if (overLimit > 0) skipped.reasons.push('超过上限');
  return { nodes, links, skipped };
}

/**
 * 增量刷新扫描图：TTL 一过不再整图重读，只按文件修改时间和大小重扫变了的。
 * 没变的文件复用旧节点（正文、标题、标签都不动），变了或新增的重读，删掉的从节点里去掉；
 * 链接按全量节点重算（纯内存，不读文件）。previous 为空时等同全量扫描。
 */
export async function refreshKnowledgeGraph(directory, previous, dependencies = {}) {
  const readdir = dependencies.readdir ?? missingFs('readdir');
  const readFile = dependencies.readFile ?? missingFs('readFile');
  const realpath = dependencies.realpath ?? missingFs('realpath');
  const stat = dependencies.stat ?? missingFs('stat');
  const io = { readdir, readFile, realpath };
  let root;
  try {
    root = resolve(await realpath(resolve(directory)));
  } catch {
    return { nodes: [], links: [], skipped: { count: 0, reasons: [] } };
  }
  const { files, overLimit } = await walkMarkdownFiles(root, io);
  const prevByPath = new Map(
    Array.isArray(previous?.nodes) ? previous.nodes.map((node) => [node.path, node]) : [],
  );
  const nodes = [];
  let tooLarge = 0;
  for (const file of files) {
    let stats;
    try {
      stats = await stat(file.actual);
    } catch {
      continue;
    }
    // 修改时间和大小都没变：复用旧节点，不重读文件。
    const prev = prevByPath.get(file.actual);
    if (prev !== undefined && prev.mtimeMs === stats.mtimeMs && prev.size === stats.size) {
      nodes.push({ ...prev, links: [] });
      continue;
    }
    try {
      const node = await readNoteNode(file, root, io, stats);
      if (node === null) {
        tooLarge += 1;
        continue;
      }
      nodes.push(node);
    } catch {
      // 单个文件消失、无权限或读取失败，不影响其余笔记。
    }
  }
  const links = await buildLinks(nodes, root, io);
  const skipped = { count: tooLarge + overLimit, reasons: [] };
  if (tooLarge > 0) skipped.reasons.push('过大');
  if (overLimit > 0) skipped.reasons.push('超过上限');
  return { nodes, links, skipped };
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
function knowledgeTerms(text) {
  const terms = new Set();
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
    // 单字兜底：只有一个汉字的片段（如「风」）也要成为词项，否则单字查询永远匹配不到。
    if (run.length === 1 && !COMMON_STOP_WORDS.has(run)) terms.add(run);
    for (let index = 0; index + 1 < run.length; index += 1) {
      const term = run.slice(index, index + 2);
      if (!COMMON_STOP_WORDS.has(term)) terms.add(term);
    }
  }
  return terms;
}
/** 同一份扫描图只切一次词、数一次每个词出现在几篇里；扫描图换了，缓存跟着失效。 */
const termCache = new WeakMap();
function graphTerms(graph) {
  const cached = termCache.get(graph);
  if (cached !== undefined) return cached;
  const terms = new Map(graph.nodes.map((node) => [node.id, knowledgeTerms(node.text)]));
  const documents = new Map();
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
export async function recommendRelatedNotes(path, options) {
  const realpath = options.realpath ?? missingFs('realpath');
  let root;
  let actual;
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
  const weight = (term) => Math.log(1 + total / (documents.get(term) ?? 1));
  const norm = (set) => Math.sqrt([...set].reduce((sum, term) => sum + weight(term) ** 2, 0));
  const sourceTerms = terms.get(source.id) ?? new Set();
  const sourceNorm = norm(sourceTerms);
  const sourceLinks = new Set(source.links);
  const results = [];
  for (const candidate of options.graph.nodes) {
    if (candidate.id === source.id || !inside(root, candidate.path)) continue;
    const linkedBySource = sourceLinks.has(candidate.id);
    const linksToSource = candidate.links.includes(source.id);
    const candidateTerms = terms.get(candidate.id) ?? new Set();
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
    const reasons = [];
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
      reasons.push(`共同的关键词：${telling.join('、')}`);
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
const MAX_PASSAGE_CHARACTERS = 600;
const MATCHED_TERM_LIMIT = 5;
function openingFence(line) {
  const match = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
  return match ? { marker: match[1][0], length: match[1].length } : null;
}
function closesFence(line, fence) {
  const match = /^\s{0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
  return match !== null && match[1].startsWith(fence.marker) && match[1].length >= fence.length;
}
function splitLongPassage(node, raw, meta) {
  const passages = [];
  let lines = [];
  let characters = 0;
  const flush = () => {
    if (lines.length === 0) return;
    passages.push({
      path: node.path,
      title: node.title,
      heading: raw.heading,
      dir: meta.dir,
      titlePath: raw.titlePath,
      tags: meta.tags,
      deprecated:
        meta.deprecated || raw.heading.includes('已作废') || raw.heading.includes('（作废）'),
      startLine: lines[0].line,
      endLine: lines[lines.length - 1].line,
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
/** 段落筛选要用的笔记元信息；手搭的扫描图没带新字段时也能从 id 和原文补出来。 */
function nodeMeta(node) {
  // 多根合图时会给 id 加 "0:" 前缀，目录筛选按相对路径算，这里先剥掉。
  const rawId = typeof node.id === 'string' ? node.id : basename(String(node.path ?? ''));
  const id = portable(rawId).replace(/^\d+:/u, '');
  const parent = portable(dirname(id));
  const title = typeof node.title === 'string' ? node.title : '';
  return {
    id,
    title,
    dir: parent === '.' ? '' : parent.replace(/^\.\//u, ''),
    tags: Array.isArray(node.tags)
      ? node.tags.map((tag) => String(tag))
      : noteTags(typeof node.text === 'string' ? node.text : ''),
    deprecated:
      id.split('/').includes('归档') || title.includes('已作废') || title.includes('（作废）'),
  };
}
function notePassages(node) {
  const sourceLines = node.text.split(/\r\n|\n|\r/);
  const meta = nodeMeta(node);
  const headingStack = [];
  let heading = '';
  const setHeading = (level, text) => {
    heading = text;
    for (let index = headingStack.length - 1; index >= 0; index -= 1) {
      if (headingStack[index].level >= level) headingStack.splice(index, 1);
    }
    headingStack.push({ level, text });
  };
  const titlePathOf = () => {
    const parts = [meta.title, ...headingStack.map((item) => item.text)].filter(Boolean);
    return parts.filter((part, index) => index === 0 || part !== parts[index - 1]);
  };
  const rawPassages = [];
  let current = null;
  let fence = null;
  const flush = () => {
    if (current !== null && current.lines.length > 0) rawPassages.push(current);
    current = null;
  };
  const append = (line) => {
    current ??= { heading, titlePath: titlePathOf(), lines: [] };
    current.lines.push(line);
  };
  for (let index = 0; index < sourceLines.length; index += 1) {
    const text = sourceLines[index];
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
      const level = /^(\s{0,3})(#{1,6})/.exec(text)?.[2].length ?? 1;
      setHeading(level, atxHeading[1].replace(/[ \t]+#+[ \t]*$/, '').trim());
      current = { heading, titlePath: titlePathOf(), lines: [line] };
      continue;
    }
    const underline = sourceLines[index + 1];
    const startsList = /^\s{0,3}(?:[-+*]|\d+[.)])\s/.test(text);
    if (underline !== undefined && !startsList && /^\s*(=+|-+)\s*$/.test(underline)) {
      flush();
      setHeading(/^=+$/.test(underline.trim()) ? 1 : 2, text.trim());
      current = {
        heading,
        titlePath: titlePathOf(),
        lines: [line, { text: underline, line: index + 2 }],
      };
      index += 1;
      continue;
    }
    append(line);
  }
  flush();
  return rawPassages.flatMap((raw) => splitLongPassage(node, raw, meta));
}
/** 段落级词项缓存也挂在扫描图上：图不变，切段、切词和段频次都只算一次。 */
const passageTermCache = new WeakMap();
function graphPassages(graph) {
  const cached = passageTermCache.get(graph);
  if (cached !== undefined) return cached;
  const passages = [];
  for (const node of graph.nodes) {
    for (const passage of notePassages(node)) {
      passages.push({ passage, terms: knowledgeTerms(passage.text) });
    }
  }
  const documents = new Map();
  for (const item of passages) {
    for (const term of item.terms) documents.set(term, (documents.get(term) ?? 0) + 1);
  }
  const value = { passages, documents };
  passageTermCache.set(graph, value);
  return value;
}
/** 全部段落（不带词项），按意思找建索引用；和按词找是同一套切法，两边的段落对得上。 */
export function knowledgePassages(graph) {
  return graphPassages(graph).passages.map((item) => item.passage);
}
/**
 * 一段词项里命中了问句的哪几个词：单字查询补子串匹配（「风」也能命中「风险」「风格」这类多字词项）。
 * 按权重从重到轻排，同权按字面排；最多 MATCHED_TERM_LIMIT 个。
 */
function matchedTermsOf(questionTerms, passageTerms, weight) {
  const matched = [...questionTerms].filter(
    (term) =>
      passageTerms.has(term) ||
      (Array.from(term).length === 1 &&
        /\p{Script=Han}/u.test(term) &&
        [...passageTerms].some((candidate) => candidate.includes(term))),
  );
  matched.sort(
    (left, right) => weight(right) - weight(left) || (left < right ? -1 : left > right ? 1 : 0),
  );
  return matched.slice(0, MATCHED_TERM_LIMIT);
}
/** 字面索引那路没有扫描图的段频可算权重：长词更具体，单字兜底最弱。 */
const termLengthWeight = (term) => Array.from(term).length;
/**
 * 按问句和一段正文（标题加内容）算命中词。字面索引那路用它在最终交回的几段上补 matched，
 * 界面才看得出这段是靠哪几个词搜到的；切不出命中词就给空数组。
 */
export function passageMatchedTerms(question, text, weight = termLengthWeight) {
  const questionTerms = knowledgeTerms(String(question ?? ''));
  if (questionTerms.size === 0) return [];
  return matchedTermsOf(questionTerms, knowledgeTerms(String(text ?? '')), weight);
}

/** 按问题词项检索原文段落；词越少见权重越高，没有任何词项命中的段落不返回。 */
export function searchPassages(question, options) {
  const { limit = 5 } = options;
  if (!Number.isInteger(limit) || limit < 1 || limit > 20) {
    throw new Error('段落数量必须是 1 到 20 的整数');
  }
  const questionTerms = knowledgeTerms(question);
  if (questionTerms.size === 0) return [];
  const { passages, documents } = graphPassages(options.graph);
  const total = passages.length;
  const weight = (term) => Math.log(1 + total / (documents.get(term) ?? 1));
  const results = [];
  for (const item of passages) {
    const matched = matchedTermsOf(questionTerms, item.terms, weight);
    if (matched.length === 0) continue;
    const score = matched.reduce((sum, term) => sum + weight(term), 0);
    results.push({ ...item.passage, score, matched });
  }
  return sortKnowledgePassages(filterKnowledgePassages(results, options)).slice(0, limit);
}

/** 筛选条件：只认 dir、heading、tags，字符串和数量都有上限，不许 .. 和绝对路径。 */
const FILTER_LIMITS = Object.freeze({ dir: 200, heading: 200, tag: 64, tags: 20 });
const FILTER_ABSOLUTE = /^(?:[a-zA-Z]:[\\/]|\\\\|[\\/]|[a-zA-Z][a-zA-Z\d+.-]*:)/u;
const FILTER_DOT_DOT = /(?:^|[\\/])\.\.(?:[\\/]|$)/u;
function filterText(value, label, maximum) {
  if (typeof value !== 'string') throw new Error(label + '筛选要填文字');
  const text = value.trim();
  if (text === '') return '';
  if (Array.from(text).length > maximum) {
    throw new Error(label + '筛选太长，最多 ' + maximum + ' 个字');
  }
  if ([...text].some((char) => (char.codePointAt(0) ?? 0) < 32 || char.codePointAt(0) === 127)) {
    throw new Error(label + '筛选不能带控制字符');
  }
  if (FILTER_DOT_DOT.test(text) || FILTER_ABSOLUTE.test(text)) {
    throw new Error(label + '筛选不许填 .. 或完整电脑路径');
  }
  return text;
}
/** 校验并归一化筛选字段；没填的字段不出现在结果里。 */
export function knowledgeFilterFields(filters) {
  const source =
    filters !== null && typeof filters === 'object' && !Array.isArray(filters) ? filters : {};
  const fields = {};
  if (source['dir'] !== undefined) {
    const dir = portable(filterText(source['dir'], '目录', FILTER_LIMITS.dir))
      .replace(/^\.\//u, '')
      .replace(/\/+$/u, '');
    if (dir !== '') fields.dir = dir;
  }
  if (source['heading'] !== undefined) {
    const heading = filterText(source['heading'], '标题', FILTER_LIMITS.heading);
    if (heading !== '') fields.heading = heading;
  }
  if (source['tags'] !== undefined) {
    if (!Array.isArray(source['tags'])) throw new Error('标签筛选要填一组文字');
    if (source['tags'].length > FILTER_LIMITS.tags) {
      throw new Error('标签筛选最多 ' + FILTER_LIMITS.tags + ' 个');
    }
    const tags = [];
    for (const value of source['tags']) {
      const tag = filterText(value, '标签', FILTER_LIMITS.tag);
      if (tag === '') throw new Error('标签筛选不能是空文字');
      if (!tags.includes(tag)) tags.push(tag);
    }
    if (tags.length > 0) fields.tags = tags;
  }
  return fields;
}
/** 目录前缀、标题路径关键词、frontmatter 标签；标签数组要全部命中。 */
export function filterKnowledgePassages(passages, filters) {
  const fields = knowledgeFilterFields(filters);
  if (Object.keys(fields).length === 0) return passages.slice();
  return passages.filter((passage) => {
    if (fields.dir !== undefined) {
      const dir = portable(typeof passage.dir === 'string' ? passage.dir : '').replace(
        /^\.\//u,
        '',
      );
      if (dir !== fields.dir && !dir.startsWith(fields.dir + '/')) return false;
    }
    if (fields.heading !== undefined) {
      const titlePath =
        Array.isArray(passage.titlePath) && passage.titlePath.length > 0
          ? passage.titlePath.join(' > ')
          : [passage.title, passage.heading].filter(Boolean).join(' > ');
      if (!titlePath.includes(fields.heading)) return false;
    }
    if (fields.tags !== undefined) {
      const tags = Array.isArray(passage.tags) ? passage.tags : [];
      if (!fields.tags.every((tag) => tags.includes(tag))) return false;
    }
    return true;
  });
}
/** 作废和归档的排后面，其余照分数、路径、行号；在线的按意思找和按词找合起来时也用这套序。 */
export function sortKnowledgePassages(passages) {
  return [...passages].sort((left, right) => {
    const leftDeprecated = left.deprecated === true ? 1 : 0;
    const rightDeprecated = right.deprecated === true ? 1 : 0;
    if (leftDeprecated !== rightDeprecated) return leftDeprecated - rightDeprecated;
    const score = (right.score ?? 0) - (left.score ?? 0);
    if (score !== 0) return score;
    const path = String(left.path ?? '').localeCompare(String(right.path ?? ''));
    if (path !== 0) return path;
    return (
      (left.startLine ?? 0) - (right.startLine ?? 0) || (left.endLine ?? 0) - (right.endLine ?? 0)
    );
  });
}
/** 几路结果按路径加行号去重，分数高的那份留下，再过滤排序。 */
export function mergeKnowledgePassages(groups, filters) {
  const byKey = new Map();
  for (const group of groups) {
    for (const passage of group) {
      const key = String(passage.path ?? '') + ':' + String(passage.startLine ?? 0);
      const seen = byKey.get(key);
      if (seen === undefined || (passage.score ?? 0) > (seen.score ?? 0)) byKey.set(key, passage);
    }
  }
  return sortKnowledgePassages(filterKnowledgePassages([...byKey.values()], filters));
}
const COLOR_ALIASES = {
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
export async function searchImages(directory, query, color, style, dependencies = {}) {
  const readdir = dependencies.readdir ?? missingFs('readdir');
  const readFile = dependencies.readFile ?? missingFs('readFile');
  const realpath = dependencies.realpath ?? missingFs('realpath');
  const stat = dependencies.stat ?? missingFs('stat');
  const io = { readdir, readFile, realpath };
  let root;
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
  const remember = (entry) => {
    if (cache !== null) {
      cache.entries[entry.path] = entry;
      dirty = true;
    }
    return entry;
  };
  const pending = [root];
  const results = [];
  while (pending.length > 0 && results.length < MAX_IMAGE_FILES) {
    const current = pending.pop();
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((left, right) => left.name.localeCompare(right.name));
    const directories = [];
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
      await dependencies.index.save(cache);
    } catch {
      // 索引写不进去不影响本次搜索，下次再补。
    }
  }
  return results;
}
async function analyzeKnowledgeFile(path, name, ext, stats, readFile, analyze) {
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
    let preview = null;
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
export function svgDimensions(text) {
  const tag = /<svg\b[^>]*/i.exec(text)?.[0] ?? '';
  const attr = (name) => {
    const match = new RegExp(`${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, 'i').exec(tag);
    return match?.[2] ?? match?.[3] ?? null;
  };
  const length = (value) => {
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
  if (box.length === 4 && box.every((item) => Number.isFinite(item)) && box[2] > 0 && box[3] > 0) {
    return { width: box[2], height: box[3] };
  }
  return null;
}
/** 图片搜索的持久索引：一份 JSON 放在数据文件夹的「缓存/知识索引」下，删了能重建。 */
export const IMAGE_INDEX_FILE_NAME = '图片索引.json';
export function emptyImageIndex() {
  return { version: 1, entries: {} };
}
function indexEntryFrom(value) {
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
    color: typeof value['color'] === 'string' ? value['color'] : '',
    style: typeof value['style'] === 'string' ? value['style'] : '',
    thumbnail: typeof value['thumbnail'] === 'string' ? value['thumbnail'] : '',
    size: value['size'],
    mtimeMs: value['mtimeMs'],
  };
}
/** 用一份 JSON 文件当索引：读坏了或还没有都当空索引，删了能重建。 */
export function createFileImageIndexStore(filePath, dependencies = {}) {
  const readFile = dependencies.readFile ?? missingFs('readFile');
  const writeFile = dependencies.writeFile ?? missingFs('writeFile');
  const mkdir = dependencies.mkdir ?? missingFs('mkdir');
  return {
    async load() {
      try {
        const parsed = JSON.parse(decoder().decode(await readFile(filePath)));
        if (typeof parsed !== 'object' || parsed === null) return emptyImageIndex();
        const record = parsed;
        if (
          record['version'] !== 1 ||
          typeof record['entries'] !== 'object' ||
          record['entries'] === null
        ) {
          return emptyImageIndex();
        }
        const entries = {};
        for (const value of Object.values(record['entries'])) {
          if (typeof value !== 'object' || value === null) continue;
          const entry = indexEntryFrom(value);
          if (entry !== null) entries[entry.path] = entry;
        }
        return { version: 1, entries };
      } catch {
        return emptyImageIndex();
      }
    },
    async save(index) {
      await mkdir(dirname(filePath), { recursive: true });
      await writeFile(filePath, Buffer.from(JSON.stringify(index), 'utf8'));
    },
  };
}
/**
 * 「知识库」来源的受控文件校验：只放行搜到过、不在符号链接上、且真实路径落在
 * 知识库配置范围（资料文件夹或各配置根目录）里的文件；其余一律拒绝并说明原因。
 */
export function createKnowledgeFileValidator(source, dependencies = {}) {
  const realpath = dependencies.realpath ?? missingFs('realpath');
  const lstat = dependencies.lstat ?? missingFs('lstat');
  return async (id) => {
    const directory = source.directory().trim();
    if (directory === '') throw new Error('还没搜过资料文件夹，请先在资料库搜索一次');
    if (!isAbsolute(id)) throw new Error('文件标识不是本机绝对路径');
    if (!source.indexed().has(id)) throw new Error('文件不在知识索引里，请重新搜索后再操作');
    let link;
    try {
      link = await lstat(id);
    } catch {
      throw new Error('文件已不存在或读不了');
    }
    if (link.isSymbolicLink()) throw new Error('文件是符号链接，不允许操作');
    const configured =
      typeof source.roots === 'function'
        ? source
            .roots()
            .map((root) => String(root).trim())
            .filter((root) => root !== '')
        : [];
    const candidates = configured.length > 0 ? configured : [directory];
    const roots = [];
    for (const candidate of candidates) {
      try {
        roots.push(await realpath(candidate));
      } catch {
        // 某个范围目录不在了不影响其它范围，剩下至少一个能认就行。
      }
    }
    if (roots.length === 0) throw new Error('知识库范围读不了，先确认设置里的目录还在');
    let actual;
    try {
      actual = await realpath(id);
    } catch {
      throw new Error('文件已不存在或读不了');
    }
    if (!roots.some((root) => inside(root, actual))) {
      throw new Error('文件不在知识库配置的范围里，不允许操作');
    }
    return actual;
  };
}
/** 在最长边 maxEdge 内等比缩（不放大）。 */
function fitWithin(width, height, maxEdge) {
  const scale = Math.min(maxEdge / width, maxEdge / height, 1);
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}
function rgbToHsv(red, green, blue) {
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
function colorFromHsv(hue, saturation, value) {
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
export function analyzeImage(buffer, nativeImage) {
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
  const bitmap = Buffer.isBuffer(raw)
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
    const r = bitmap.data[offset];
    const g = bitmap.data[offset + 1];
    const b = bitmap.data[offset + 2];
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
  const style =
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
