/**
 * 所有提示词集中在这里，方便在真实模型上试写后统一调整。
 *
 * 原则：
 * - 执笔提示词只写“该怎么做”，不列禁用词清单（列出来反而会把这些词塞进模型注意力里）。
 *   套话靠生成后的本地检测找出来，再局部改写。
 * - 需要结构化结果的活一律要求 JSON，并给出字段说明。
 */
import type { ChatMessage, Entity, Novel, PointOfView } from './types.ts';

/** 中文排版里的全角空格，写成转义免得被当成怪空白。 */
const GAP = '\u3000';

export function povRule(pov: PointOfView): string {
  switch (pov) {
    case 'first':
      return '第一人称，只写“我”能感知和知道的事';
    case 'third_omniscient':
      return '第三人称全知视角，可以进入多个人物的内心，但每一段只跟随一个人物';
    default:
      return '第三人称有限视角，只写视角人物能感知和知道的事，视角人物由场景卡指定';
  }
}

export function writerSystemRules(novel: Pick<Novel, 'pov' | 'tense'>): string {
  const tense = novel.tense.trim() || '过去时叙述';
  return [
    '你是这部长篇小说的执笔者。作者负责方向和取舍，你负责把作者定好的这一场写成正文。',
    '',
    '写作要求：',
    '1. 只写场景卡规定的这一场。从【上一段原文】的最后一句无缝接上；没有上一段时，从画面或动作直接开场。',
    '2. 写到场景卡的“结果”达成就停。最后一句是动作、对白或画面，不写总结、感悟、预告，也不暗示之后会发生什么。',
    '3. 用动作、对白和能看到、听到、摸到的具体细节推进。情绪通过人物的行为、身体反应和说出口的话体现，叙述不替人物说出情绪的名称。',
    '4. 每个人物按【出场人物】里的说话方式说话。对白不负责向读者解释设定，人物之间心照不宣的事不必说破。',
    '5. 人物有私心，会误判，会说错话。对立双方各有自己的道理，叙述不替任何一方下评判。',
    '6. 句子长短交替，段落有长有短。比喻只从视角人物的生活经验里取，一场最多两处。',
    '7. 资料里的数字、时间、距离、能力、伤势、人物关系都以资料为准，不自行更改。不新增资料里没有的重要人物、能力、物品或设定，需要时可以有无名的路人。',
    '8. 标注【读者未知】的内容是只有你知道的真相：可以让它影响人物的言行、留下痕迹，但正文中不得点明。场景卡里“不能揭示”的内容同样处理。',
    `9. 视角：${povRule(novel.pov)}。时态：${tense}。`,
    '10. 只输出小说正文，不加标题、章节号、说明或任何正文以外的文字。',
  ].join('\n');
}

export const SAMPLE_PREFACE =
  '以下片段只用来体会节奏、句式和质感，不得复用其中的情节、人物、意象和句子：';

export function taskInstruction(opts: {
  mode: 'fresh' | 'continue';
  targetWords: number;
  outcome: string;
  partial?: boolean;
}): string {
  const words = Math.max(200, Math.round(opts.targetWords));
  const stop = opts.outcome.trim()
    ? `在“${opts.outcome.trim()}”达成处收住。`
    : '在场景目标有了明确结果时收住。';
  // 分段写时的中间段：只写这一段，停在自然的停顿处，不收尾。
  const hold = opts.outcome.trim() ? `不要写到“${opts.outcome.trim()}”，` : '';
  const partial = `这一场要分几段写，这一段只写约 ${words} 字，写到一个自然的停顿处就停（一个动作做完、一句话说完），${hold}不要收尾，不要总结。`;
  if (opts.mode === 'continue') {
    return opts.partial
      ? `从【上一段原文】的最后一句接着往下写这一场。${partial}不要重复已经写过的内容。`
      : `从【上一段原文】的最后一句接着往下写这一场，再写约 ${words} 字（可上下浮动两成）。${stop}不要重复已经写过的内容。`;
  }
  return opts.partial
    ? `写这一场正文的开头。${partial}`
    : `写这一场的正文，约 ${words} 字（可上下浮动两成）。${stop}`;
}

/** 根据目标字数给出输出上限：中文大约每字 1～1.5 token，再留余量。 */
export function maxTokensForWords(targetWords: number, cap = 8192): number {
  return Math.min(cap, Math.max(512, Math.round(targetWords * 1.6)));
}

// ───────────────────────── 开头备选 ─────────────────────────

export function openingsInstruction(count: number): string {
  return [
    `先不写全文。给出 ${count} 个写法明显不同的开头，每个约 200 字，都要能直接接上【上一段原文】。`,
    '三个开头的切入点要不同，例如分别从一个动作、一句对白、环境里的一个具体细节切入。',
    '只返回 JSON：{"openings":["开头一","开头二","开头三"]}',
  ].join('\n');
}

// ───────────────────────── 记录员（定稿回写） ─────────────────────────

export interface ExtractionInput {
  novelTitle: string;
  chapterIdx: number;
  chapterTitle: string;
  chapterText: string;
  /** 本章涉及的条目及其当前状态。 */
  entities: { name: string; kind: string; state: { attribute: string; value: string }[] }[];
  openThreads: { id: string; title: string; description: string }[];
}

export function extractionMessages(input: ExtractionInput): ChatMessage[] {
  const system = [
    '你是这部小说的记录员。你的工作是读完一章定稿，记下这一章让故事状态发生了哪些变化，供作者确认后写入设定集。',
    '',
    '规则：',
    '- 只记录正文里明确写出来的变化，不推测，不补充。拿不准的不记。',
    '- 属性名尽量沿用条目现有的属性名（例如已有“伤势”就不要新起“受伤情况”）。',
    '- 人物的生死、所在位置请用属性名“状态”和“位置”。',
    '- 如果某个事实是读者还不知道的真相（只有个别人物知道），secret 填 true。',
    '- 新条目只记录有名字、之后可能再次出现的人物、地点、势力、物品、概念。',
    '- 伏笔：本章新埋下的悬念或承诺记入 threadsPlanted；已有伏笔有进展记入 threadsAdvanced；被揭晓或兑现记入 threadsResolved。已有伏笔用给出的 id。',
    '- 摘要 200～400 字，按发生顺序写清谁做了什么、结果如何、留下了什么悬念。不评价，不抒情。',
    '',
    '只返回 JSON，格式如下：',
    '{"summary":"...","facts":[{"entity":"条目名","attribute":"属性","value":"新值","replaces":"被取代的旧值，没有则为空字符串","secret":false}],"newEntities":[{"kind":"character|location|faction|item|concept","name":"","summary":"一句话介绍"}],"threadsPlanted":[{"title":"","description":"","kind":"foreshadow|mystery|promise|subplot"}],"threadsAdvanced":[{"id":"","note":""}],"threadsResolved":[{"id":"","note":""}]}',
  ].join('\n');

  const entityLines = input.entities.length
    ? input.entities
        .map((e) => {
          const st = e.state.length
            ? e.state.map((s) => `${s.attribute}：${s.value}`).join('；')
            : '（暂无记录）';
          return `- ${e.name}（${e.kind}）：${st}`;
        })
        .join('\n')
    : '（无）';
  const threadLines = input.openThreads.length
    ? input.openThreads.map((t) => `- id=${t.id}｜${t.title}：${t.description}`).join('\n')
    : '（无）';

  const user = [
    `【作品】${input.novelTitle}`,
    `【章节】第 ${input.chapterIdx} 章 ${input.chapterTitle}`,
    '',
    '【本章开始前的条目状态】',
    entityLines,
    '',
    '【未回收的伏笔】',
    threadLines,
    '',
    '【本章定稿】',
    input.chapterText,
  ].join('\n');
  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ];
}

export interface ExtractionResult {
  summary: string;
  facts: { entity: string; attribute: string; value: string; replaces: string; secret: boolean }[];
  newEntities: { kind: string; name: string; summary: string }[];
  threadsPlanted: { title: string; description: string; kind: string }[];
  threadsAdvanced: { id: string; note: string }[];
  threadsResolved: { id: string; note: string }[];
}

// ───────────────────────── 审稿 ─────────────────────────

export interface ReviewInput {
  hardRules: string[];
  castStates: string;
  sceneCard: string;
  storySoFar: string;
  previousTail: string;
  draft: string;
}

export function reviewMessages(input: ReviewInput): ChatMessage[] {
  const system = [
    '你是严格的小说审稿编辑。只找会让读者出戏的硬伤，不评价文笔好坏，不提风格偏好。',
    '',
    '要找的问题类型：',
    '- contradiction：与设定或人物当前状态矛盾（伤势、能力、关系、物品归属、已知信息）。',
    '- rule：违反世界硬规则。',
    '- timeline：时间、距离、先后顺序说不通。',
    '- character：人物言行与其性格、动机明显不符，且正文没有给出理由。',
    '- pov：视角越界，写了视角人物不可能知道的事。',
    '- reveal：提前点明了“读者未知”或场景卡“不能揭示”的内容。',
    '- pacing：场景卡要求的冲突被轻易化解，或该发生的事没有发生。',
    '',
    '要求：',
    '- quote 必须从【待审正文】里逐字复制，不超过 60 字，能让作者直接定位。',
    '- 没有硬伤就返回空数组，不要为了凑数挑问题。',
    '',
    '只返回 JSON：{"issues":[{"type":"contradiction|rule|timeline|character|pov|reveal|pacing|other","severity":"error|warn|info","quote":"原句","problem":"问题是什么","suggestion":"怎么改"}]}',
  ].join('\n');
  const user = [
    '【世界硬规则】',
    input.hardRules.length ? input.hardRules.map((r) => `- ${r}`).join('\n') : '（无）',
    '',
    '【出场人物当前状态】',
    input.castStates || '（无）',
    '',
    '【前情】',
    input.storySoFar || '（无）',
    '',
    '【场景卡】',
    input.sceneCard,
    '',
    '【上一段原文】',
    input.previousTail || '（无）',
    '',
    '【待审正文】',
    input.draft,
  ].join('\n');
  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ];
}

// ───────────────────────── 局部改写 ─────────────────────────

export interface RewriteItem {
  id: number;
  text: string;
  problems: string[];
  before: string;
  after: string;
}

export function rewriteMessages(opts: {
  styleGuide: string;
  povVoice: string;
  items: RewriteItem[];
}): ChatMessage[] {
  const system = [
    '你是这部小说的执笔者，现在只做局部修改。',
    '对每一条原文：保持原意、信息量和人物说话方式，只修正列出的问题；长度与原文相近；能自然接上前后文。',
    '套话、模板句、直接说出情绪的句子，改成这个场景里具体的动作、细节或对白。',
    '只返回 JSON：{"rewrites":[{"id":1,"text":"改写后的文字"}]}',
  ].join('\n');
  const body = opts.items
    .map((it) =>
      [
        `#${it.id}`,
        `前文：${it.before || '（无）'}`,
        `原文：${it.text}`,
        `后文：${it.after || '（无）'}`,
        `问题：${it.problems.join('；')}`,
      ].join('\n'),
    )
    .join('\n\n');
  const user = [
    '【文风说明】',
    opts.styleGuide.trim() || '（无）',
    opts.povVoice ? `\n【视角人物说话方式】\n${opts.povVoice}` : '',
    '',
    '【需要修改的地方】',
    body,
  ].join('\n');
  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ];
}

// ───────────────────────── 策划 ─────────────────────────

const PLANNER_SYSTEM = [
  '你是一位经验丰富的长篇小说策划编辑，帮一位第一次写长篇的作者把想法变成能写下去的结构。',
  '给出的方案要具体：有人物，有欲望，有阻碍，有代价，有能落到场景里的事件。避免空泛的形容词和“命运”“成长”“救赎”这类大词。',
  '方案之间要有真正的差别，而不是换个说法。',
  '只返回要求的 JSON。',
].join('\n');

function bibleBrief(novel: Novel, entities: Entity[], rules: string[]): string {
  const chars = entities
    .filter((e) => e.kind === 'character')
    .slice(0, 12)
    .map((e) => `- ${e.name}：${e.summary}`)
    .join('\n');
  return [
    `【作品】${novel.title || '未命名'}`,
    `【一句话故事】${novel.logline || '（未填）'}`,
    `【类型】${novel.genre || '（未填）'}${GAP}【基调】${novel.tone || '（未填）'}${GAP}【目标字数】${novel.targetWords || '未定'}`,
    novel.comps.length ? `【对标作品】${novel.comps.join('、')}` : '',
    '【主要人物】',
    chars || '（暂无）',
    '【世界规则】',
    rules.length ? rules.map((r) => `- ${r}`).join('\n') : '（暂无）',
  ]
    .filter(Boolean)
    .join('\n');
}

export function premiseMessages(idea: string, count: number): ChatMessage[] {
  return [
    { role: 'system', content: PLANNER_SYSTEM },
    {
      role: 'user',
      content: [
        `作者的想法：${idea}`,
        '',
        `请给出 ${count} 个不同方向的立意。每个包含：一句话故事（谁、想要什么、被什么挡住、代价是什么）、类型、基调、这个故事最吸引读者的钩子。`,
        '只返回 JSON：{"options":[{"logline":"","genre":"","tone":"","hook":""}]}',
      ].join('\n'),
    },
  ];
}

export function styleGuideMessages(samples: { title: string; text: string }[]): ChatMessage[] {
  const body = samples
    .map((s, i) => `【样本${i + 1}${s.title ? `：${s.title}` : ''}】\n${s.text}`)
    .join('\n\n');
  return [
    {
      role: 'system',
      content: [
        '你是文学编辑，擅长把一种文风拆解成写作者能照着执行的说明。',
        '分析样本共同的写法，写一份文风说明，分条写清：叙述距离与视角习惯、句子长短与节奏、描写的密度和偏好的感官、对白的写法、用词的层次（口语/书面/古雅）、段落习惯、这种文风刻意避免的写法。',
        '每条都要具体到能照做，例如“对白后很少加‘他说’之外的说话动词”，而不是“对白自然”。不要引用样本原句。',
        '只返回 JSON：{"styleGuide":"分条的文风说明"}',
      ].join('\n'),
    },
    { role: 'user', content: body },
  ];
}

export function arcsMessages(
  novel: Novel,
  entities: Entity[],
  rules: string[],
  count: number,
): ChatMessage[] {
  return [
    { role: 'system', content: PLANNER_SYSTEM },
    {
      role: 'user',
      content: [
        bibleBrief(novel, entities, rules),
        '',
        `请把全书分成 ${count} 卷。每卷写：卷名、本卷的核心冲突和结局走向（goal）、本卷梗概（summary，150 字内）。各卷的冲突要逐步升级，最后一卷收束一句话故事里的核心冲突。`,
        '只返回 JSON：{"arcs":[{"title":"","goal":"","summary":""}]}',
      ].join('\n'),
    },
  ];
}

export function chaptersMessages(opts: {
  novel: Novel;
  entities: Entity[];
  rules: string[];
  arc: { title: string; goal: string; summary: string } | null;
  previous: string;
  count: number;
}): ChatMessage[] {
  return [
    { role: 'system', content: PLANNER_SYSTEM },
    {
      role: 'user',
      content: [
        bibleBrief(opts.novel, opts.entities, opts.rules),
        opts.arc
          ? `\n【本卷】${opts.arc.title}\n冲突与走向：${opts.arc.goal}\n梗概：${opts.arc.summary}`
          : '',
        '\n【已有章节】',
        opts.previous || '（尚无）',
        '',
        `请接着写 ${opts.count} 章的章纲。每章写：标题、本章目的（这一章结束时故事状态发生了什么变化，一句话）、3～6 个节拍（按顺序发生的事件，每个一句话）。`,
        '每章至少有一个让主角处境变得更难或更复杂的转折；不要让冲突在同一章里出现又解决。',
        '只返回 JSON：{"chapters":[{"title":"","goal":"","beats":["节拍 1","节拍 2"]}]}',
      ].join('\n'),
    },
  ];
}

export function scenesMessages(opts: {
  novel: Novel;
  entities: Entity[];
  chapter: { idx: number; title: string; goal: string; beats: string };
  previousSummary: string;
  defaultWords: number;
}): ChatMessage[] {
  const names = opts.entities.map((e) => `${e.name}（${e.kind}）`).join('、');
  return [
    { role: 'system', content: PLANNER_SYSTEM },
    {
      role: 'user',
      content: [
        `【作品】${opts.novel.title}${GAP}【一句话故事】${opts.novel.logline}`,
        `【设定集条目】${names || '（暂无）'}`,
        `【上一章摘要】${opts.previousSummary || '（无）'}`,
        `【本章】第 ${opts.chapter.idx} 章 ${opts.chapter.title}`,
        `本章目的：${opts.chapter.goal}`,
        `节拍：\n${opts.chapter.beats}`,
        '',
        `把本章拆成 2～5 个场景。每个场景写：标题、视角人物名、地点名、时间、目标（视角人物这一场想要什么）、阻碍、结果（写到哪里收住）、必须出现的信息、此时不能揭示的信息、出场人物名、目标字数（默认 ${opts.defaultWords}）。`,
        '人物名和地点名尽量用设定集里已有的名字。',
        '只返回 JSON：{"scenes":[{"title":"","pov":"","location":"","time":"","goal":"","conflict":"","outcome":"","mustInclude":[],"mustAvoid":[],"cast":[],"targetWords":2000}]}',
      ].join('\n'),
    },
  ];
}

export function styleTrialMessages(novel: Novel, brief: string): ChatMessage[] {
  const samples = novel.styleSamples
    .filter((s) => s.useInContext)
    .slice(0, 2)
    .map((s) => s.text.slice(0, 600))
    .join('\n\n');
  return [
    {
      role: 'system',
      content: [
        writerSystemRules(novel),
        '',
        '【文风】',
        novel.styleGuide || '（未填写）',
        samples ? `\n${SAMPLE_PREFACE}\n${samples}` : '',
      ].join('\n'),
    },
    {
      role: 'user',
      content: `按上面的文风写一段约 300 字的试笔，内容：${brief || '一个人在雨夜等一个不会来的人'}`,
    },
  ];
}
