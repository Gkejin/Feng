/**
 * 上下文组装器：每写一场，从设定集、账本、大纲里挑出这一场需要的资料，按预算拼成两条消息。
 *
 * - system 消息放不常变的内容（写作规则、文风、世界规则），方便服务商做前缀缓存。
 * - user 消息按“由远及近”排列，最后是场景卡和任务：模型对开头和结尾注意得最多。
 * - 超预算时，从最不重要的区块开始执行它的“缩法”（先缩短，缩不动再删），必带区块不动。
 *
 * 这是纯函数，不读数据库，方便测试和预览。
 */
import { factsAt, isSecretAt, chapterOrderOf } from './facts.ts';
import { SAMPLE_PREFACE, taskInstruction, writerSystemRules } from './prompts.ts';
import { clip, firstSentence, tailByParagraph } from './text.ts';
import { makeEstimator, type TokenEstimator } from './tokens.ts';
import type {
  Arc,
  Chapter,
  ChatMessage,
  ContextItemReport,
  ContextOverrides,
  ContextReport,
  Entity,
  EntityKind,
  Fact,
  Id,
  Novel,
  PlotThread,
  Rule,
  Scene,
  SectionId,
  ThreadKind,
} from './types.ts';

/** 中文排版里的全角空格，写成转义免得被当成怪空白。 */
const GAP = '\u3000';

export interface SceneContextInput {
  novel: Novel;
  rules: Rule[];
  arcs: Arc[];
  /** 全书章节（任意顺序）。 */
  chapters: Chapter[];
  chapter: Chapter;
  scene: Scene;
  /** 本章所有场景（任意顺序）。 */
  scenesInChapter: Scene[];
  /** 要接着写的原文：续写时是本场已有正文，新写时是上一场正文。 */
  previousText: string;
  entities: Entity[];
  facts: Fact[];
  threads: PlotThread[];
  /** 最近几章反复用过的说法。 */
  avoidPhrases: string[];
  mode: 'fresh' | 'continue';
  overrides?: ContextOverrides;
  /** 覆盖本场目标字数（续写时用剩余字数）。 */
  targetWords?: number;
  /** 分段写时的中间段：只写 targetWords 这么多，不收尾。 */
  partial?: boolean;
}

export interface AssembleOptions {
  budget?: number;
  estimate?: TokenEstimator;
  recentChapters?: number;
  previousTailChars?: number;
  minPreviousChars?: number;
  threadWindow?: number;
  maxSamples?: number;
  sampleChars?: number;
  maxAvoid?: number;
  maxFactsPerEntity?: number;
}

export interface AssembledContext {
  messages: ChatMessage[];
  report: ContextReport;
}

/** 区块重要程度：数字越大越重要，越晚被缩减。 */
export const PRIORITY = {
  previous: 10,
  cast: 9,
  sameChapter: 9,
  samples: 8,
  threads: 7,
  history: 6,
  entities: 5,
  softRules: 4,
  avoid: 3,
  looseThreads: 2,
} as const;

interface Item {
  key: string;
  section: SectionId;
  label: string;
  /** 依次变短的文本版本，第 0 个是完整版。 */
  variants: string[];
  variant: number;
  required: boolean;
  priority: number;
  /** 同一优先级内，rank 越大越先被删。 */
  rank: number;
  /** 区块内排序。 */
  order: number;
  pinned: boolean;
  dropped: boolean;
  /** 缩到最短后也不删（上一段原文：没有它就接不上）。 */
  keepMin?: boolean;
}

const SYSTEM_SECTIONS: SectionId[] = ['rules', 'style', 'world'];
const USER_SECTIONS: SectionId[] = [
  'synopsis',
  'history',
  'cast',
  'entities',
  'threads',
  'avoid',
  'previous',
  'scene',
  'task',
];

const HEADINGS: Record<SectionId, string> = {
  rules: '',
  style: '【文风】',
  world: '【世界规则】',
  synopsis: '【全书梗概】',
  history: '【前情提要】',
  cast: '【出场人物】',
  entities: '【相关条目】',
  threads: '【伏笔与悬念】',
  avoid: '【本场避免】',
  previous: '【上一段原文】',
  scene: '【场景卡】',
  task: '【任务】',
};

export const KIND_LABEL: Record<EntityKind, string> = {
  character: '人物',
  location: '地点',
  faction: '势力',
  item: '物品',
  concept: '概念',
};

export const THREAD_KIND_LABEL: Record<ThreadKind, string> = {
  foreshadow: '伏笔',
  mystery: '悬念',
  promise: '承诺',
  subplot: '支线',
};

const IMPORTANCE_RANK = { core: 0, major: 1, minor: 2 } as const;

function entityMentioned(e: Entity, text: string): boolean {
  const names = [e.name, ...e.aliases].map((n) => n.trim()).filter((n) => n.length >= 2);
  return names.some((n) => text.includes(n));
}

function factLines(
  facts: Fact[],
  chapterIdx: number,
  order: ReadonlyMap<Id, number>,
  max: number,
): string[] {
  return facts
    .slice(0, max)
    .map(
      (f) =>
        `- ${isSecretAt(f, chapterIdx, order) ? '【读者未知】' : ''}${f.attribute}：${f.value}`,
    );
}

export function assembleSceneContext(
  input: SceneContextInput,
  opts: AssembleOptions = {},
): AssembledContext {
  const budget = opts.budget ?? input.novel.settings.contextBudget ?? 12000;
  const estimate = opts.estimate ?? makeEstimator(1);
  const recentChapters = opts.recentChapters ?? 3;
  const tailChars = opts.previousTailChars ?? 1200;
  const minTail = opts.minPreviousChars ?? 300;
  const threadWindow = opts.threadWindow ?? 2;
  const maxSamples = opts.maxSamples ?? 2;
  const sampleChars = opts.sampleChars ?? 600;
  const maxAvoid = opts.maxAvoid ?? 8;
  const maxFacts = opts.maxFactsPerEntity ?? 12;

  const { novel, chapter, scene } = input;
  const order = chapterOrderOf(input.chapters);
  const N = chapter.idx;
  const entityById = new Map(input.entities.map((e) => [e.id, e]));
  const chapterById = new Map(input.chapters.map((c) => [c.id, c]));
  const items: Item[] = [];
  let seq = 0;
  const add = (
    it: Omit<Item, 'variant' | 'pinned' | 'dropped' | 'order' | 'keepMin'> & {
      order?: number;
      keepMin?: boolean;
    },
  ) => {
    items.push({ ...it, order: it.order ?? seq, variant: 0, pinned: false, dropped: false });
    seq += 1;
  };

  // 1. 写作规则
  add({
    key: 'rules',
    section: 'rules',
    label: '写作规则',
    variants: [writerSystemRules(novel)],
    required: true,
    priority: 0,
    rank: 0,
  });

  // 2. 文风
  add({
    key: 'style:guide',
    section: 'style',
    label: '文风说明',
    variants: [
      novel.styleGuide.trim() || '（作者尚未填写文风说明。用简洁、具体、克制的现代汉语写作。）',
    ],
    required: true,
    priority: 0,
    rank: 0,
  });
  novel.styleSamples
    .filter((s) => s.useInContext && s.text.trim())
    .slice(0, maxSamples)
    .forEach((s, i) => {
      add({
        key: `style:sample:${s.id}`,
        section: 'style',
        label: `文风样本：${s.title || i + 1}`,
        variants: [clip(s.text, sampleChars)],
        required: false,
        priority: PRIORITY.samples,
        rank: i,
      });
    });

  // 3. 世界规则
  const rules = [...input.rules].sort((a, b) => a.sortOrder - b.sortOrder);
  const hard = rules.filter((r) => r.hard && r.text.trim());
  const soft = rules.filter((r) => !r.hard && r.text.trim());
  if (hard.length) {
    add({
      key: 'world:hard',
      section: 'world',
      label: `硬规则 ${hard.length} 条`,
      variants: ['以下规则不可违反：\n' + hard.map((r) => `- ${r.text.trim()}`).join('\n')],
      required: true,
      priority: 0,
      rank: 0,
    });
  }
  if (soft.length) {
    add({
      key: 'world:soft',
      section: 'world',
      label: `软规则 ${soft.length} 条`,
      variants: ['一般情况下的设定：\n' + soft.map((r) => `- ${r.text.trim()}`).join('\n')],
      required: false,
      priority: PRIORITY.softRules,
      rank: 0,
    });
  }

  // 4. 全书梗概
  const arc = chapter.arcId ? (input.arcs.find((a) => a.id === chapter.arcId) ?? null) : null;
  const synopsis = [
    `书名：${novel.title || '未命名'}`,
    novel.logline.trim() ? `一句话故事：${novel.logline.trim()}` : '',
    [novel.genre && `类型：${novel.genre}`, novel.tone && `基调：${novel.tone}`]
      .filter(Boolean)
      .join(GAP),
    arc ? `当前：第 ${arc.idx} 卷《${arc.title}》${arc.goal ? `，本卷冲突：${arc.goal}` : ''}` : '',
  ]
    .filter(Boolean)
    .join('\n');
  add({
    key: 'synopsis',
    section: 'synopsis',
    label: '全书梗概',
    variants: [synopsis],
    required: true,
    priority: 0,
    rank: 0,
  });

  // 5. 前情提要
  const before = input.chapters.filter((c) => c.idx < N).sort((a, b) => a.idx - b.idx);
  const recent = before.slice(-recentChapters);
  const recentIds = new Set(recent.map((c) => c.id));
  const currentArcIdx = arc?.idx ?? null;
  const arcsBefore =
    currentArcIdx === null
      ? []
      : input.arcs.filter((a) => a.idx < currentArcIdx).sort((a, b) => a.idx - b.idx);
  const summarizedArcIds = new Set(
    arcsBefore.filter((a) => (a.summary || a.goal).trim()).map((a) => a.id),
  );
  arcsBefore.forEach((a) => {
    const body = (a.summary || a.goal).trim();
    if (!body) return;
    add({
      key: `history:arc:${a.id}`,
      section: 'history',
      label: `第 ${a.idx} 卷摘要`,
      variants: [`第 ${a.idx} 卷《${a.title}》：${body}`],
      required: false,
      priority: PRIORITY.history,
      rank: 100 + (currentArcIdx! - a.idx),
      order: a.idx,
    });
  });
  for (const c of before) {
    const body = (c.summary || c.goal).trim();
    if (!body) continue;
    if (recentIds.has(c.id)) {
      add({
        key: `history:chapter:${c.id}`,
        section: 'history',
        label: `第 ${c.idx} 章摘要`,
        variants: [
          `第 ${c.idx} 章《${c.title}》：${body}`,
          `第 ${c.idx} 章《${c.title}》：${firstSentence(body, 120)}`,
        ],
        required: false,
        priority: PRIORITY.history,
        rank: N - c.idx,
        order: 1000 + c.idx,
      });
    } else if (!c.arcId || c.arcId === chapter.arcId || !summarizedArcIds.has(c.arcId)) {
      add({
        key: `history:chapter:${c.id}`,
        section: 'history',
        label: `第 ${c.idx} 章一句话`,
        variants: [`第 ${c.idx} 章《${c.title}》：${firstSentence(body, 60)}`],
        required: false,
        priority: PRIORITY.history,
        rank: 10 + (N - c.idx),
        order: 1000 + c.idx,
      });
    }
  }
  const earlierScenes = input.scenesInChapter
    .filter((s) => s.idx < scene.idx)
    .sort((a, b) => a.idx - b.idx);
  for (const s of earlierScenes) {
    const gist =
      [s.goal && `目标：${s.goal}`, s.outcome && `结果：${s.outcome}`].filter(Boolean).join('；') ||
      firstSentence(s.text, 80);
    if (!gist) continue;
    add({
      key: `history:scene:${s.id}`,
      section: 'history',
      label: `本章第 ${s.idx} 场`,
      variants: [`本章第 ${s.idx} 场《${s.title}》：${gist}`],
      required: false,
      priority: PRIORITY.sameChapter,
      rank: scene.idx - s.idx,
      order: 100000 + s.idx,
    });
  }

  // 6. 出场人物
  const castIds: Id[] = [];
  if (scene.povId) castIds.push(scene.povId);
  for (const id of scene.castIds) if (!castIds.includes(id)) castIds.push(id);
  const castEntities = castIds.map((id) => entityById.get(id)).filter((e): e is Entity => !!e);
  castEntities.forEach((e, i) => {
    const isPov = e.id === scene.povId;
    const facts = factsAt(input.facts, N, order, e.id);
    const head = `${e.name}${e.aliases.length ? `（又名：${e.aliases.join('、')}）` : ''}${isPov ? '【视角人物】' : ''}`;
    const lines = [head];
    if (e.summary.trim()) lines.push(`简介：${e.summary.trim()}`);
    if (facts.length) lines.push('当前状态：', ...factLines(facts, N, order, maxFacts));
    const withoutVoice = lines.join('\n');
    const full = e.voice.trim() ? `${withoutVoice}\n说话方式：${e.voice.trim()}` : withoutVoice;
    add({
      key: `cast:${e.id}`,
      section: 'cast',
      label: `${e.name}${isPov ? '（视角）' : ''}`,
      variants: isPov || !e.voice.trim() ? [full] : [full, withoutVoice],
      required: isPov,
      priority: PRIORITY.cast,
      rank: IMPORTANCE_RANK[e.importance] * 10 + i,
      order: i,
    });
  });

  // 7. 相关条目
  const castSet = new Set(castIds);
  const probe = [
    scene.title,
    scene.goal,
    scene.conflict,
    scene.outcome,
    scene.timeNote,
    ...scene.mustInclude,
    chapter.goal,
    chapter.beats,
    input.previousText.slice(-tailChars),
  ].join('\n');
  const related: Entity[] = [];
  if (scene.locationId && !castSet.has(scene.locationId)) {
    const loc = entityById.get(scene.locationId);
    if (loc) related.push(loc);
  }
  for (const e of input.entities) {
    if (castSet.has(e.id) || related.includes(e)) continue;
    if (entityMentioned(e, probe)) related.push(e);
  }
  related.forEach((e, i) => {
    const facts = factsAt(input.facts, N, order, e.id);
    const lines = [`${e.name}（${KIND_LABEL[e.kind]}）：${e.summary.trim() || '（无简介）'}`];
    if (facts.length) lines.push(...factLines(facts, N, order, Math.min(6, maxFacts)));
    add({
      key: `entity:${e.id}`,
      section: 'entities',
      label: `${e.name}（${KIND_LABEL[e.kind]}）`,
      variants: [lines.join('\n')],
      required: false,
      priority: PRIORITY.entities,
      rank: e.id === scene.locationId ? 0 : 1 + i,
      order: i,
    });
  });

  // 8. 伏笔
  const idxOf = (id: Id | null) => (id ? (chapterById.get(id)?.idx ?? null) : null);
  input.threads.forEach((t, i) => {
    if (t.status === 'resolved' || t.status === 'dropped') return;
    const linked = scene.threadIds.includes(t.id);
    const plantIdx = idxOf(t.plantChapterId);
    const payIdx = idxOf(t.payoffChapterId);
    let note: string;
    let rank: number;
    let priority: number = PRIORITY.threads;
    if (t.status === 'planned') {
      if (plantIdx !== N && !linked) return;
      note = '本章要埋下，只留痕迹，不点破';
      rank = 0;
    } else if (linked) {
      note = payIdx === N ? '计划在本章回收' : '本场相关';
      rank = 0;
    } else if (payIdx !== null && payIdx >= N && payIdx <= N + threadWindow) {
      note = payIdx === N ? '计划在本章回收' : `计划在第 ${payIdx} 章回收，可以开始铺垫`;
      rank = 1 + (payIdx - N);
    } else if (payIdx !== null && payIdx < N) {
      note = `原计划第 ${payIdx} 章回收，尚未回收`;
      rank = 1;
    } else {
      note = '尚未回收，本场不必处理';
      priority = PRIORITY.looseThreads;
      rank = i;
    }
    add({
      key: `thread:${t.id}`,
      section: 'threads',
      label: t.title,
      variants: [
        `- ${t.title}（${THREAD_KIND_LABEL[t.kind]}）：${t.description.trim()}【${note}】`,
      ],
      required: false,
      priority,
      rank,
      order: rank * 1000 + i,
    });
  });

  // 9. 本场避免
  const avoid = input.avoidPhrases
    .map((p) => p.trim())
    .filter(Boolean)
    .slice(0, maxAvoid);
  if (avoid.length) {
    add({
      key: 'avoid',
      section: 'avoid',
      label: `避免 ${avoid.length} 条`,
      variants: [
        '下面这些说法最近几章已经用过多次，本场换别的写法：\n' +
          avoid.map((p) => `- ${p}`).join('\n'),
      ],
      required: false,
      priority: PRIORITY.avoid,
      rank: 0,
    });
  }

  // 10. 上一段原文
  if (input.previousText.trim()) {
    const variants: string[] = [];
    for (let n = tailChars; ; n = Math.floor(n / 2)) {
      const size = Math.max(n, minTail);
      const t = tailByParagraph(input.previousText, size);
      if (t && variants[variants.length - 1] !== t) variants.push(t);
      if (size <= minTail) break;
    }
    add({
      key: 'previous',
      section: 'previous',
      label: input.mode === 'continue' ? '本场已写部分末尾' : '上一场末尾',
      variants,
      required: false,
      keepMin: true,
      priority: PRIORITY.previous,
      rank: 0,
    });
  }

  // 11. 场景卡
  const nameOf = (id: Id | null) => (id ? (entityById.get(id)?.name ?? '') : '');
  const castNames = castIds.map(nameOf).filter(Boolean);
  const targetWords = input.targetWords ?? (scene.targetWords || novel.settings.sceneTargetWords);
  const card = [
    `第 ${chapter.idx} 章《${chapter.title}》${chapter.goal ? `${GAP}本章目的：${chapter.goal}` : ''}`,
    chapter.beats.trim() ? `本章节拍：\n${chapter.beats.trim()}` : '',
    `本场：第 ${scene.idx} 场《${scene.title || '未命名'}》`,
    [
      nameOf(scene.povId) && `视角人物：${nameOf(scene.povId)}`,
      nameOf(scene.locationId) && `地点：${nameOf(scene.locationId)}`,
      scene.timeNote && `时间：${scene.timeNote}`,
    ]
      .filter(Boolean)
      .join(GAP),
    scene.goal && `目标：${scene.goal}`,
    scene.conflict && `阻碍：${scene.conflict}`,
    scene.outcome && `结果（写到这里收住）：${scene.outcome}`,
    scene.mustInclude.length ? `必须出现：${scene.mustInclude.join('；')}` : '',
    scene.mustAvoid.length ? `不能揭示：${scene.mustAvoid.join('；')}` : '',
    castNames.length ? `出场人物：${castNames.join('、')}` : '',
  ]
    .filter(Boolean)
    .join('\n');
  add({
    key: 'scene',
    section: 'scene',
    label: '场景卡',
    variants: [card],
    required: true,
    priority: 0,
    rank: 0,
  });

  // 12. 任务
  add({
    key: 'task',
    section: 'task',
    label: '任务',
    variants: [
      taskInstruction({
        mode: input.mode,
        targetWords,
        outcome: scene.outcome,
        ...(input.partial ? { partial: true } : {}),
      }),
    ],
    required: true,
    priority: 0,
    rank: 0,
  });

  // ── 人工干预 ──
  const pinned = new Set(input.overrides?.pinned ?? []);
  const excluded = new Set(input.overrides?.excluded ?? []);
  for (const it of items) {
    if (pinned.has(it.key)) it.pinned = true;
    if (!it.required && !it.pinned && excluded.has(it.key)) it.dropped = true;
  }

  // ── 按预算缩减 ──
  const measure = () => {
    const msgs = render(items, input.mode);
    return msgs.reduce((sum, m) => sum + estimate(m.content) + 4, 0);
  };
  const warnings: string[] = [];
  let total = measure();
  while (total > budget) {
    const candidates = items.filter(
      (i) =>
        !i.required &&
        !i.pinned &&
        !i.dropped &&
        !(i.keepMin && i.variant === i.variants.length - 1),
    );
    if (!candidates.length) {
      const big = items
        .filter((i) => !i.dropped)
        .map((i) => ({ label: i.label, t: estimate(i.variants[i.variant]!) }))
        .sort((a, b) => b.t - a.t)
        .slice(0, 3)
        .map((x) => `${x.label}（约 ${x.t}）`)
        .join('、');
      warnings.push(
        `必带资料已超出预算 ${budget}，最大的几块是：${big}。可以精简它们，或调大上下文预算。`,
      );
      break;
    }
    candidates.sort((a, b) => a.priority - b.priority || b.rank - a.rank);
    const pick = candidates[0]!;
    if (pick.variant < pick.variants.length - 1) pick.variant += 1;
    else pick.dropped = true;
    total = measure();
  }
  if (!items.some((i) => i.key === 'previous') && scene.idx > 1 && input.mode === 'fresh') {
    warnings.push('没有找到上一场的正文，这一场将从头开场。');
  }

  const reportItems: ContextItemReport[] = items.map((i) => ({
    key: i.key,
    section: i.section,
    label: i.label,
    tokens: estimate(i.variants[i.dropped ? 0 : i.variant]!),
    required: i.required,
    pinned: i.pinned,
    dropped: i.dropped,
    shrunk: !i.dropped && i.variant > 0,
  }));

  return {
    messages: render(items, input.mode),
    report: { budget, totalTokens: total, items: reportItems, warnings },
  };
}

function renderSection(items: Item[], section: SectionId, mode: 'fresh' | 'continue'): string {
  const live = items
    .filter((i) => i.section === section && !i.dropped)
    .sort((a, b) => a.order - b.order);
  if (!live.length) return '';
  const heading =
    section === 'previous' && mode === 'continue'
      ? '【上一段原文】（本场已写部分的末尾，从最后一句接着写）'
      : HEADINGS[section];
  let body: string;
  if (section === 'style') {
    const guide = live.filter((i) => i.key === 'style:guide').map((i) => i.variants[i.variant]!);
    const samples = live
      .filter((i) => i.key.startsWith('style:sample:'))
      .map((i) => i.variants[i.variant]!);
    body = [...guide, samples.length ? `${SAMPLE_PREFACE}\n\n${samples.join('\n\n')}` : '']
      .filter(Boolean)
      .join('\n\n');
  } else if (section === 'history') {
    const chap = live
      .filter((i) => !i.key.startsWith('history:scene:'))
      .map((i) => i.variants[i.variant]!);
    const scenes = live
      .filter((i) => i.key.startsWith('history:scene:'))
      .map((i) => i.variants[i.variant]!);
    body = [chap.join('\n'), scenes.length ? `本章已写：\n${scenes.join('\n')}` : '']
      .filter(Boolean)
      .join('\n\n');
  } else {
    body = live
      .map((i) => i.variants[i.variant]!)
      .join(section === 'cast' || section === 'entities' ? '\n\n' : '\n');
  }
  return heading ? `${heading}\n${body}` : body;
}

function render(items: Item[], mode: 'fresh' | 'continue'): ChatMessage[] {
  const system = SYSTEM_SECTIONS.map((s) => renderSection(items, s, mode))
    .filter(Boolean)
    .join('\n\n');
  const user = USER_SECTIONS.map((s) => renderSection(items, s, mode))
    .filter(Boolean)
    .join('\n\n');
  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ];
}
