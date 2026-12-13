/** 规则正文体检：只比较调用方读到的文本，再由调用方决定只读接口与路径解析。 */
import { dirname, isAbsolute, resolve, win32 } from 'node:path';

const DEFAULT_LOCATION_LIMIT = 3;
const MAX_LOCATION_LIMIT = 5;
const MIN_SENTENCE_CHARS = 14;
const LOCAL_FILE_EXTENSION =
  /\.(?:md|markdown|txt|json|jsonl|ya?ml|toml|ini|cfg|conf|js|mjs|cjs|ts|tsx|py|sh|ps1|bat|cmd|pdf|docx?|xlsx?|pptx?|png|jpe?g|gif|webp|svg|zip|7z|sql|html?|css|xml|csv|log)$/i;

// 只查像真路径的引用，免得把规则里顺口提到的文件名、项目相对目录当成断链：
// Markdown 链接是作者明确写的链接，都查；盘符开头的本机绝对路径也查。
// 反引号里的相对路径要带斜杠、第一段是规则文件所在目录下真有的那一项才查；
// 调研/、方案/ 这类各项目自己的相对目录从规则目录解析全是误报。
// 带尖括号星号的是占位符或通配符，带冒号的多是模型键名（如 byok:）或网址，都不查。
function looksLikeLocalPath(target, rootEntries, linkDestination) {
  if (/[<>*]/u.test(target)) return false;
  if (/^[a-z]:[\\/]/iu.test(target)) return true;
  if (/:/u.test(target)) return false;
  if (linkDestination) return true;
  if (!/[\\/]/u.test(target)) return false;
  return rootEntries.has(target.split(/[\\/]/u, 1)[0].toLocaleLowerCase());
}

function location(file, line) {
  return { file, line };
}

function locationText(place) {
  return place.file + ':' + place.line;
}

function visibleText(line) {
  return line
    .replace(/^\s{0,3}(?:#{1,6}\s+|>\s*|[-+*]\s+|\d+[.)]\s+)/u, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/gu, '$1')
    .replace(/[*_~]+/gu, '')
    .trim();
}

function normalizedSentence(text) {
  return text
    .normalize('NFKC')
    .toLocaleLowerCase()
    .replace(/\s+/gu, '')
    .replace(
      /[，。：；！？、]/gu,
      (mark) =>
        ({ '，': ',', '。': '.', '：': ':', '；': ';', '！': '.', '？': '.', '、': ',' })[mark],
    )
    .replace(/[!?]/gu, '.')
    .replace(/[“”「」『』]/gu, '"')
    .replace(/[‘’]/gu, "'")
    .replace(/[–—−]/gu, '-');
}

function sentenceLength(text) {
  return Array.from(text.replace(/[\p{P}\p{S}]/gu, '')).length;
}

// 代码块和表格不是规则正文：围栏块、4 个以上空格或制表符开头的缩进块、以 | 开头的表格行都不算规则句，
// 免得块里的示例数字和表格数据被当成规则报冲突和重复。列表项下缩进的续行仍是正文：
// 只有前一行是空行、代码块或同为缩进块时，这一行才算缩进代码块。
const INDENTED_CODE = /^(?: {4,}|\t)/u;
const TABLE_ROW = /^\s*\|/u;
const FENCE_START = /^\s{0,3}(`{3,}|~{3,})/u;

function markdownBlocks(lines) {
  const fence = new Array(lines.length).fill(false);
  const table = new Array(lines.length).fill(false);
  const indented = new Array(lines.length).fill(false);
  let marker = '';
  for (let index = 0; index < lines.length; index += 1) {
    const fenceMatch = FENCE_START.exec(lines[index]);
    if (fenceMatch !== null) {
      fence[index] = true;
      const current = fenceMatch[1][0];
      if (marker === '') marker = current;
      else if (marker === current) marker = '';
      continue;
    }
    if (marker !== '') {
      fence[index] = true;
      continue;
    }
    table[index] = TABLE_ROW.test(lines[index]);
  }
  for (let index = 0; index < lines.length; index += 1) {
    if (fence[index] || table[index] || !INDENTED_CODE.test(lines[index])) continue;
    const before = index > 0 ? lines[index - 1] : '';
    indented[index] =
      before.trim() === '' || fence[index - 1] || table[index - 1] || indented[index - 1];
  }
  return { fence, table, indented };
}

function sentences(document) {
  const found = [];
  const lines = document.content.split(/\r\n|\n|\r/);
  const visible = [];
  const blocks = markdownBlocks(lines);
  let comment = false;
  for (let index = 0; index < lines.length; index += 1) {
    if (blocks.fence[index] || blocks.table[index] || blocks.indented[index]) continue;
    let line = lines[index];
    if (comment) {
      const end = line.indexOf('-->');
      if (end < 0) continue;
      line = line.slice(end + 3);
      comment = false;
    }
    line = line.replace(/<!--[\s\S]*?(?:-->|$)/gu, (part) => {
      if (!part.endsWith('-->')) comment = true;
      return '';
    });
    visible.push({
      text: visibleText(line).replace(/\x60+/gu, ''),
      line: index + 1,
      source: line.trim(),
    });
  }

  const collect = (entries) => {
    const joined = entries.map((entry) => entry.text).join('\n');
    let offset = 0;
    for (const rawPart of joined.split(/(?<=[。！？!?])|(?<=\.)(?=\s|$)/u)) {
      const leading = /^\s*/u.exec(rawPart)?.[0].length ?? 0;
      const start = offset + leading;
      let cursor = 0;
      let line = entries[0]?.line ?? 1;
      for (const entry of entries) {
        if (start < cursor + entry.text.length + 1) {
          line = entry.line;
          break;
        }
        cursor += entry.text.length + 1;
        line = entry.line;
      }
      const text = rawPart.trim();
      const normalized = normalizedSentence(text);
      if (sentenceLength(normalized) >= MIN_SENTENCE_CHARS) {
        found.push({ text, normalized, place: location(document.path, line) });
      }
      offset += rawPart.length;
    }
  };

  let paragraph = [];
  const flush = () => {
    if (paragraph.length > 0) collect(paragraph);
    paragraph = [];
  };
  for (const entry of visible) {
    const blockStart = /^(?:#{1,6}\s|>|[-+*]\s|\d+[.)]\s)/u.test(entry.source);
    if (entry.text === '') flush();
    else if (blockStart) {
      flush();
      collect([entry]);
    } else {
      paragraph.push(entry);
      if (/(?:[。！？!?]|\.(?=\s|$))[”’」』)\]]*$/u.test(entry.text)) flush();
    }
  }
  flush();
  return found;
}

// ── 冲突候选检测 ──────────────────────────────────────────────────────────────
const MAX_CONFLICT_ISSUES = 20;
const NEGATIVE_WORDS = /(?:不要|不许|禁止|不|别)/u;
const NUMBER_WITH_UNIT = /([\u4e00-\u9fff]{4,12})\s*(\d+(?:\.\d+)?)\s*([\u4e00-\u9fff]{0,3})/gu;
const NEGATIVE_CLAIM = /(?:不要|不许|禁止|不|别)([\u4e00-\u9fff]{4,})/gu;
const AFFIRMATIVE_CLAIM = /(?:必须|一律|都要|要|都)([\u4e00-\u9fff]{4,})/gu;

function isTableSeparator(line) {
  return /^\s*\|?[\s|:-]+\|?\s*$/u.test(line) && line.includes('-');
}

function stripConflictNoise(line) {
  let text = line;
  text = text.replace(/\x60[^\x60\r\n]*\x60/gu, '');
  text = text.replace(/https?:\/\/\S+/giu, '');
  text = text.replace(/www\.\S+/giu, '');
  text = text.replace(/!?\[([^\]]*)\]\([^)]*\)/gu, '$1');
  text = text.replace(/^\s{0,3}(?:#{1,6}\s+|>\s*|[-+*]\s+|\d+[.)]\s+)/u, '');
  return text.trim();
}

function conflictSentences(documents) {
  const found = [];
  for (const document of documents) {
    const lines = document.content.split(/\r\n|\n|\r/);
    const blocks = markdownBlocks(lines);
    for (let index = 0; index < lines.length; index += 1) {
      if (blocks.fence[index] || blocks.table[index] || blocks.indented[index]) continue;
      const source = lines[index];
      if (isTableSeparator(source)) continue;
      const cleaned = stripConflictNoise(source);
      if (cleaned === '') continue;
      for (const part of cleaned.split(/(?<=[。！？!?;；])/u)) {
        const text = part.trim();
        if (text.length > 0) {
          found.push({ text, place: location(document.path, index + 1), order: found.length });
        }
      }
    }
  }
  return found;
}

function extractNumberClaims(text) {
  const claims = [];
  for (const match of text.matchAll(NUMBER_WITH_UNIT)) {
    claims.push({ phrase: match[1], number: match[2], unit: match[3] });
  }
  return claims;
}

function extractPolarityClaims(text) {
  const negative = [];
  const affirmative = [];
  for (const match of text.matchAll(NEGATIVE_CLAIM)) {
    // 「要不要 X」是疑问句，不是「不要 X」的否定命令：否定词前紧挨「要」就跳过。
    if (text[match.index - 1] === '要') continue;
    negative.push(match[1].slice(0, 12));
  }
  for (const match of text.matchAll(AFFIRMATIVE_CLAIM)) {
    const phrase = match[1].slice(0, 12);
    if (NEGATIVE_WORDS.test(phrase)) continue;
    affirmative.push(phrase);
  }
  return { negative, affirmative };
}

function pairId(a, b) {
  const first = locationText(a);
  const second = locationText(b);
  return first < second ? first + '|' + second : second + '|' + first;
}

function numericConflictIssues(sentences) {
  const groups = new Map();
  for (const sentence of sentences) {
    for (const claim of extractNumberClaims(sentence.text)) {
      const key = claim.phrase + '\u0000' + claim.unit;
      if (!groups.has(key)) groups.set(key, new Map());
      const numbers = groups.get(key);
      if (!numbers.has(claim.number)) numbers.set(claim.number, []);
      numbers.get(claim.number).push({ ...sentence, claim });
    }
  }

  const issues = [];
  const seenPairs = new Set();
  for (const numbers of groups.values()) {
    if (numbers.size < 2) continue;
    const all = [...numbers.values()].flat().sort((a, b) => a.order - b.order);
    const first = all[0];
    const second = all.find((s) => s.claim.number !== first.claim.number);
    if (!second) continue;
    const pairKey = pairId(first.place, second.place);
    if (seenPairs.has(pairKey)) continue;
    seenPairs.add(pairKey);
    const { phrase, unit } = first.claim;
    issues.push({
      code: 'memory-rule-conflict',
      severity: 'warning',
      message:
        '可能互相打架：「' +
        phrase +
        '」的数字不一致：' +
        first.claim.number +
        unit +
        '（' +
        locationText(first.place) +
        '）与 ' +
        second.claim.number +
        unit +
        '（' +
        locationText(second.place) +
        '）',
      location: first.place,
      locations: [first.place, second.place],
      order: Math.max(first.order, second.order),
    });
  }
  return issues;
}

function polarityConflictIssues(sentences) {
  const negGroups = new Map();
  const posGroups = new Map();
  const keyOf = (phrase) => phrase.slice(0, 6);

  for (const sentence of sentences) {
    const { negative, affirmative } = extractPolarityClaims(sentence.text);
    for (const phrase of negative) {
      const key = keyOf(phrase);
      if (!negGroups.has(key)) negGroups.set(key, []);
      negGroups.get(key).push(sentence);
    }
    for (const phrase of affirmative) {
      const key = keyOf(phrase);
      if (!posGroups.has(key)) posGroups.set(key, []);
      posGroups.get(key).push(sentence);
    }
  }

  const issues = [];
  const seenPairs = new Set();
  for (const [key, negs] of negGroups) {
    const poses = posGroups.get(key);
    if (!poses) continue;
    for (const neg of negs) {
      const pos = poses.find(
        (p) => p.place.file !== neg.place.file || p.place.line !== neg.place.line,
      );
      if (!pos) continue;
      const pairKey = pairId(neg.place, pos.place);
      if (seenPairs.has(pairKey)) continue;
      seenPairs.add(pairKey);
      issues.push({
        code: 'memory-rule-conflict',
        severity: 'warning',
        message:
          '可能互相打架：「' +
          key +
          '」一处说不要、一处说要：' +
          locationText(neg.place) +
          ' 与 ' +
          locationText(pos.place),
        location: neg.place,
        locations: [neg.place, pos.place],
        order: Math.max(neg.order, pos.order),
      });
      break;
    }
  }
  return issues;
}

function conflictIssues(ruleDocuments, blockDocuments) {
  const sentences = conflictSentences([...ruleDocuments, ...blockDocuments]);
  const found = [...numericConflictIssues(sentences), ...polarityConflictIssues(sentences)];
  found.sort((a, b) => a.order - b.order);
  return found.slice(0, MAX_CONFLICT_ISSUES).map((issue) => {
    const result = { ...issue };
    delete result.order;
    return result;
  });
}

function duplicateSentenceIssues(documents, locationLimit) {
  const groups = new Map();
  for (const document of documents) {
    for (const sentence of sentences(document)) {
      const group = groups.get(sentence.normalized) ?? [];
      group.push(sentence);
      groups.set(sentence.normalized, group);
    }
  }
  const requested = Number.isFinite(locationLimit)
    ? Math.trunc(locationLimit)
    : DEFAULT_LOCATION_LIMIT;
  const limit = Math.max(1, Math.min(MAX_LOCATION_LIMIT, requested));
  const issues = [];
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const places = group.map((sentence) => sentence.place);
    const shown = places.slice(0, limit);
    const sample = group[0].text;
    const excerpt = sample.length > 160 ? sample.slice(0, 160) + '…' : sample;
    const suffix = places.length > shown.length ? '；共 ' + places.length + ' 处' : '';
    issues.push({
      code: 'memory-rule-duplicate-sentence',
      severity: 'warning',
      message:
        '这句在 ' +
        places.length +
        ' 处都写了：「' +
        excerpt +
        '」；位置：' +
        shown.map(locationText).join('、') +
        suffix,
      location: places[0],
      locations: shown,
    });
  }
  return issues;
}

function localPath(value, linkDestination, rootEntries) {
  let target = value.trim();
  if (target.startsWith('<') && target.endsWith('>')) target = target.slice(1, -1).trim();
  if (target === '') return '';
  if (/^[a-z][a-z\d+.-]*:/iu.test(target) && !/^[a-z]:[\\/]/iu.test(target)) return '';
  if (target.startsWith('//') || /^www\./iu.test(target)) return '';
  target = target.split(/[?#]/u, 1)[0].trim();
  if (target === '') return '';
  if (
    !linkDestination &&
    !isAbsolute(target) &&
    !win32.isAbsolute(target) &&
    !/[\\/]/u.test(target) &&
    !LOCAL_FILE_EXTENSION.test(target)
  )
    return '';
  try {
    target = decodeURIComponent(target);
  } catch {
    // 不是合法百分号编码就按原文字符串检查，不让体检因此中断。
  }
  return looksLikeLocalPath(target, rootEntries, linkDestination) ? target : '';
}

function markdownTarget(body) {
  const trimmed = body.trim();
  if (trimmed.startsWith('<')) {
    const end = trimmed.indexOf('>');
    return end < 0 ? '' : trimmed.slice(1, end);
  }
  return /^(\S+)(?:\s+["'].*)?$/u.exec(trimmed)?.[1] ?? '';
}

function references(document, rootEntries) {
  const found = [];
  const seen = new Set();
  const add = (value, line, linkDestination = false) => {
    const target = localPath(value, linkDestination, rootEntries);
    if (target === '') return;
    const key = line + '\n' + target;
    if (seen.has(key)) return;
    seen.add(key);
    const path =
      isAbsolute(target) || win32.isAbsolute(target)
        ? win32.isAbsolute(target)
          ? win32.resolve(target)
          : resolve(target)
        : resolve(dirname(document.path), target);
    found.push({ target, path, place: location(document.path, line) });
  };
  const lines = document.content.split(/\r\n|\n|\r/);
  let fence = '';
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const fenceMatch = /^\s{0,3}(\x60{3,}|~{3,})/u.exec(line);
    if (fenceMatch !== null) {
      const marker = fenceMatch[1][0];
      if (fence === '') fence = marker;
      else if (fence === marker) fence = '';
      continue;
    }
    if (fence !== '') continue;
    for (const match of line.matchAll(/`([^`\r\n]+)`/gu)) add(match[1], index + 1);
    for (const match of line.matchAll(/!?\[[^\]\n]*\]\(([^)\n]*)\)/gu)) {
      add(markdownTarget(match[1]), index + 1, true);
    }
  }
  return found;
}

/**
 * options.rootEntries：规则文件所在目录第一层的文件和文件夹名，反引号里的相对路径第一段要对得上才查。
 */
export async function checkRuleDocuments(documents, exists, options = {}) {
  const issues = duplicateSentenceIssues(documents, options.locationLimit);
  issues.push(...conflictIssues(documents, options.blockDocuments ?? []));
  const rootEntries = new Set(
    (options.rootEntries ?? []).map((name) => String(name).toLocaleLowerCase()),
  );
  for (const document of documents) {
    for (const reference of references(document, rootEntries)) {
      const present = await exists(reference.path);
      if (present) continue;
      issues.push({
        code: 'memory-rule-broken-reference',
        severity: 'warning',
        message:
          '规则里的本地文件不存在：' +
          reference.target +
          '；位置：' +
          locationText(reference.place),
        location: reference.place,
      });
    }
  }
  return issues;
}
