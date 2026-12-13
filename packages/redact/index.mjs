/**
 * 密钥打码模块：正则命中 + 关键字预筛 + 香农熵过滤，零第三方依赖。
 * 规则写法照 gitleaks（id / keywords / regex / entropy），出处：
 * https://github.com/gitleaks/gitleaks/blob/master/config/gitleaks.toml
 */

/**
 * 香农熵，单位比特/字符。
 * @param {string} value 待测字符串
 * @returns {number}
 */
export function shannonEntropy(value) {
  if (typeof value !== 'string' || value.length === 0) return 0;
  const counts = new Map();
  for (const char of value) counts.set(char, (counts.get(char) ?? 0) + 1);
  let bits = 0;
  for (const count of counts.values()) {
    const share = count / value.length;
    bits -= share * Math.log2(share);
  }
  return bits;
}

/**
 * 规则表。regex 带 d 标志以便取命中区间；原生 JS 不支持 gitleaks 的 (?i) 内联标志，
 * 私钥块改用 i 标志表达同一语义。
 * @type {ReadonlyArray<{
 *   id: string,
 *   keywords: readonly string[],
 *   regex: RegExp,
 *   secretGroup?: number,
 *   entropy?: number,
 *   digitAndLetter?: boolean,
 * }>}
 */
export const RULES = [
  {
    id: 'private-key',
    keywords: ['-----begin'],
    regex:
      /-----BEGIN[ A-Z0-9_-]{0,100}PRIVATE KEY(?: BLOCK)?-----[\s\S-]{64,}?KEY(?: BLOCK)?-----/dgi,
  },
  {
    id: 'aws-access-token',
    keywords: ['a3t', 'akia', 'asia', 'abia', 'acca'],
    regex: /\b((?:A3T[A-Z0-9]|AKIA|ASIA|ABIA|ACCA)[A-Z2-7]{16})\b/dg,
    secretGroup: 1,
    entropy: 3,
  },
  {
    id: 'anthropic-key',
    keywords: ['sk-ant-'],
    regex: /(?<![A-Za-z0-9_-])sk-ant-[A-Za-z0-9_-]{20,}/dg,
  },
  {
    id: 'openai-key',
    keywords: ['sk-'],
    regex: /(?<![A-Za-z0-9_-])sk-(?:proj-)?[A-Za-z0-9_-]{16,}/dg,
  },
  {
    id: 'github-token',
    keywords: ['ghp_', 'gho_', 'ghu_', 'ghs_', 'ghr_'],
    regex: /(?<![A-Za-z0-9_-])gh[pousr]_[A-Za-z0-9]{36,}/dg,
  },
  {
    id: 'google-api-key',
    keywords: ['aiza'],
    regex: /(?<![A-Za-z0-9])AIza[0-9A-Za-z_-]{35}(?![A-Za-z0-9])/dg,
  },
  {
    // 只把值打码，键名留着：命中区间取第 1 组（值）。
    id: 'generic-assignment',
    keywords: ['apikey', 'api_key', 'api-key', 'api key', 'token', 'secret', 'password', 'passwd'],
    regex:
      /(?<![A-Za-z0-9])(?:api[ _-]?key|apikey|access[ _-]?token|token|secret|password|passwd)\s*[:=]\s*["']?([A-Za-z0-9_+/=-]{12,})["']?/dgi,
    secretGroup: 1,
    entropy: 3.5,
    digitAndLetter: true,
  },
];

/**
 * @param {string} lowerText 小写全文
 * @param {readonly string[]} keywords 小写关键字
 */
function hasKeyword(lowerText, keywords) {
  return keywords.some((keyword) => lowerText.includes(keyword));
}

/**
 * 熵值达标即通过；否则要求同时含数字和字母（仅 generic-assignment 用）。
 * @param {{entropy?: number, digitAndLetter?: boolean}} rule
 * @param {string} secret
 */
function passesFilters(rule, secret) {
  const entropyOk =
    typeof rule.entropy === 'number' ? shannonEntropy(secret) >= rule.entropy : true;
  if (entropyOk) return true;
  if (rule.digitAndLetter !== true) return false;
  return /[0-9]/.test(secret) && /[A-Za-z]/.test(secret);
}

/**
 * @param {string} text
 * @param {string} lowerText
 * @param {(typeof RULES)[number]} rule
 */
function collectHits(text, lowerText, rule) {
  if (!hasKeyword(lowerText, rule.keywords)) return [];
  const flags = rule.regex.flags.includes('g') ? rule.regex.flags : `${rule.regex.flags}g`;
  const regex = new RegExp(rule.regex.source, flags);
  const group = rule.secretGroup ?? 0;
  const hits = [];
  for (const match of text.matchAll(regex)) {
    const secret = match[group];
    const range = match.indices?.[group];
    if (typeof secret !== 'string' || range === undefined) continue;
    if (!passesFilters(rule, secret)) continue;
    hits.push({ rule: rule.id, start: range[0], end: range[1], length: range[1] - range[0] });
  }
  return hits;
}

/**
 * 找出全部命中，区间不重叠：起点靠前者优先，同起点时规则表里靠前的优先。
 * @param {string} text
 * @returns {Array<{rule: string, start: number, end: number, length: number}>}
 */
export function findSecrets(text) {
  if (typeof text !== 'string' || text.length === 0) return [];
  const lowerText = text.toLowerCase();
  const rank = new Map(RULES.map((rule, index) => [rule.id, index]));
  const candidates = [];
  for (const rule of RULES) candidates.push(...collectHits(text, lowerText, rule));
  candidates.sort(
    (left, right) => left.start - right.start || rank.get(left.rule) - rank.get(right.rule),
  );
  const accepted = [];
  let lastEnd = -1;
  for (const hit of candidates) {
    if (hit.start < lastEnd) continue;
    accepted.push(hit);
    lastEnd = hit.end;
  }
  return accepted;
}

/**
 * 把每处命中换成 «redacted N chars»，N 是被换掉的字符数。
 * @param {string} text
 * @returns {string}
 */
export function redact(text) {
  if (typeof text !== 'string' || text.length === 0) return '';
  let out = '';
  let cursor = 0;
  for (const hit of findSecrets(text)) {
    out += `${text.slice(cursor, hit.start)}«redacted ${hit.length} chars»`;
    cursor = hit.end;
  }
  return out + text.slice(cursor);
}
