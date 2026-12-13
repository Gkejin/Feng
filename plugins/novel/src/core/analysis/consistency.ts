/**
 * 本地一致性检查：死人复活、名单外人物、未登记的专有名词、字数、必须出现/不能揭示。
 * 只做字面判断，宁可漏报也不乱报；更细的矛盾交给审稿员（模型）。
 */
import { factsAt, presenceOf, type ChapterOrder } from '../facts.ts';
import { countWords } from '../tokens.ts';
import type { Entity, Fact, Issue, IssueCategory, Scene, Severity } from '../types.ts';

export interface ConsistencyInput {
  text: string;
  scene: Scene;
  chapterIdx: number;
  order: ChapterOrder;
  entities: Entity[];
  facts: Fact[];
  /** 作品里所有已写正文（不含本场），用于判断专有名词是否早已出现过。 */
  knownText?: string;
  /** 字数偏差超过多少算问题，默认 0.3。 */
  wordTolerance?: number;
}

let n = 0;
function mk(
  category: IssueCategory,
  severity: Severity,
  message: string,
  span?: { text: string; start: number },
): Issue {
  n += 1;
  const it: Issue = {
    id: `local-${category}-${span?.start ?? 'all'}-${n}`,
    source: 'local',
    category,
    severity,
    message,
    located: !!span,
  };
  if (span)
    Object.assign(it, { quote: span.text, start: span.start, end: span.start + span.text.length });
  return it;
}

function namesOf(e: Entity): string[] {
  return [e.name, ...e.aliases].map((s) => s.trim()).filter((s) => s.length >= 2);
}

function firstHit(text: string, names: string[]): { text: string; start: number } | null {
  let best: { text: string; start: number } | null = null;
  for (const nm of names) {
    const i = text.indexOf(nm);
    if (i !== -1 && (!best || i < best.start)) best = { text: nm, start: i };
  }
  return best;
}

/** 候选名词开头若是这些字，多半是动词或虚词，去掉。 */
const LEADING = /[进出回上下到去在从往向的了和与是把被给这那个一全整本该]/u;
/** 常见的普通词，不当专有名词。 */
const COMMON_TERMS = new Set([
  '京城',
  '县城',
  '全城',
  '满城',
  '古城',
  '外国',
  '中国',
  '祖国',
  '家族',
  '政府',
  '官府',
  '王府',
  '小镇',
  '村子',
  '山谷',
  '宫殿',
  '大楼',
  '高楼',
  '阁楼',
  '茶楼',
  '酒楼',
  '小岛',
  '大堂',
  '学堂',
  '祠堂',
  '教堂',
  '食堂',
  '帮派',
  '门派',
  '宗派',
]);

/** 回忆、梦境、提及：出现这些词的句子不算“人物在场”。 */
const MENTION_HINT =
  /(?:想起|想到|记得|回忆|梦见|梦里|梦到|照片|遗像|坟|墓|生前|去世|死了|死去|提起|说起|念叨|牌位|骨灰)/u;

function sentenceAround(text: string, pos: number): string {
  const left = Math.max(
    text.lastIndexOf('。', pos),
    text.lastIndexOf('\n', pos),
    text.lastIndexOf('！', pos),
    text.lastIndexOf('？', pos),
  );
  const rightCands = ['。', '\n', '！', '？']
    .map((c) => text.indexOf(c, pos))
    .filter((i) => i !== -1);
  const right = rightCands.length ? Math.min(...rightCands) : text.length;
  return text.slice(left + 1, right);
}

export function checkConsistency(input: ConsistencyInput): Issue[] {
  const { text, scene, entities } = input;
  const out: Issue[] = [];
  if (!text.trim()) return out;
  const people = entities.filter((e) => e.kind === 'character');
  const cast = new Set([scene.povId, ...scene.castIds].filter(Boolean) as string[]);

  // 1. 已死或不在场的人物出现
  for (const e of people) {
    const hit = firstHit(text, namesOf(e));
    if (!hit) continue;
    const { state, fact } = presenceOf(factsAt(input.facts, input.chapterIdx, input.order, e.id));
    if (state === 'present') continue;
    if (MENTION_HINT.test(sentenceAround(text, hit.start))) continue;
    const why = fact ? `${fact.attribute}：${fact.value}` : '';
    out.push(
      mk(
        'dead_character',
        state === 'dead' ? 'error' : 'warn',
        state === 'dead'
          ? `${e.name}按账本已经死亡（${why}），这里却出场了`
          : `${e.name}按账本此时不在这里（${why}）`,
        hit,
      ),
    );
  }

  // 2. 名单外人物：场景卡列了出场人物时才检查
  if (cast.size) {
    for (const e of people) {
      if (cast.has(e.id)) continue;
      const hit = firstHit(text, namesOf(e));
      if (!hit) continue;
      if (MENTION_HINT.test(sentenceAround(text, hit.start))) continue;
      if (out.some((o) => o.category === 'dead_character' && o.start === hit.start)) continue;
      out.push(
        mk(
          'off_cast',
          'info',
          `${e.name}不在本场出场名单里。若是有意加入，请把这个人物加进场景卡`,
          hit,
        ),
      );
    }
  }

  // 3. 未登记的专有名词
  const known = new Set(entities.flatMap(namesOf));
  const knownText = input.knownText ?? '';
  const candidates = new Map<string, number>();
  const add = (term: string, at: number) => {
    if (term.length < 2 || term.length > 8) return;
    if (!candidates.has(term)) candidates.set(term, at);
  };
  for (const m of text.matchAll(/《([^》]{2,12})》/gu)) add(m[1]!, m.index + 1);
  // 中文没有词边界：在“帮、派、城……”这类后缀前取两个字作候选，去掉开头的虚词和动词，
  // 再看它在本场出现了几次。
  for (const m of text.matchAll(
    /\p{Script=Han}{2}(?:派|宗|城|国|帮|族|谷|殿|阁|楼|镇|村|府|堂|寨|岛)/gu,
  )) {
    let term = m[0];
    let at = m.index;
    while (term.length > 2 && LEADING.test(term[0]!)) {
      term = term.slice(1);
      at += 1;
    }
    if (COMMON_TERMS.has(term)) continue;
    add(term, at);
  }
  for (const [term, at] of candidates) {
    if ([...known].some((k) => k.includes(term) || term.includes(k))) continue;
    if (knownText.includes(term)) continue;
    const times = text.split(term).length - 1;
    if (times < 2) continue;
    out.push(
      mk(
        'unknown_term',
        'info',
        `“${term}”像是新的专有名词，设定集里还没有。需要的话加进设定集，免得后文写法不一`,
        { text: term, start: at },
      ),
    );
  }

  // 4. 字数
  const target = scene.targetWords;
  if (target > 0) {
    const words = countWords(text);
    const dev = (words - target) / target;
    const tol = input.wordTolerance ?? 0.3;
    if (Math.abs(dev) > tol) {
      out.push(
        mk(
          'word_count',
          'info',
          `本场约 ${words} 字，目标 ${target} 字，${dev > 0 ? '长' : '短'}了 ${Math.round(Math.abs(dev) * 100)}%`,
        ),
      );
    }
  }

  // 5. 必须出现 / 不能揭示（字面匹配，核心词命中即算）
  for (const must of scene.mustInclude) {
    const key = must.trim();
    if (!key) continue;
    if (!text.includes(key) && !keywordsOf(key).some((k) => text.includes(k))) {
      out.push(
        mk(
          'missing_info',
          'warn',
          `场景卡要求出现“${key}”，正文里没找到。如果是换了说法，可以忽略`,
        ),
      );
    }
  }
  for (const avoid of scene.mustAvoid) {
    const key = avoid.trim();
    if (!key) continue;
    const i = text.indexOf(key);
    if (i !== -1)
      out.push(mk('reveal', 'error', `场景卡规定此时不能揭示“${key}”`, { text: key, start: i }));
  }

  return out.sort((a, b) => (a.start ?? Infinity) - (b.start ?? Infinity));
}

/** 从一句要求里拆出 2～6 字的核心词，粗略判断是否写到。 */
function keywordsOf(s: string): string[] {
  return s
    .split(/[，。、；：,.;:\s的了和与及]+/u)
    .map((x) => x.trim())
    .filter((x) => x.length >= 2 && x.length <= 6);
}
