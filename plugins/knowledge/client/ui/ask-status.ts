/**
 * 资料库问答搜索框下那一行：现在按什么方式找。进页用只查状态的那一问（不读资料、不调模型）加上设置里的
 * 「资料库主力模型」写出来；搜完换成这次回包里实际走了哪几路：字面和标题索引、主力模型补词重排、按意思找。
 * 确知没接资料库主力模型时带「去设置 > 模型服务」，点了打开设置、定位到「资料库主力模型」那一行并闪一下；
 * 按意思找是可选的，没开不催。原规格见记忆仓库 项目/风/调研/界面参考/资料库问答/资料库问答.md 第 4 节①。
 */

/** 按意思找那一路的状态，跟回包里的 semantic 一一对应。 */
type VectorStatus =
  | { readonly state: 'off' }
  | { readonly state: 'ready'; readonly total: number }
  | { readonly state: 'indexing'; readonly done: number; readonly total: number }
  | { readonly state: 'failed'; readonly reason: string };

/** 这次找原文实际走了哪几路：回包里的 mode，只认这四种。 */
export type SearchMode = 'literal' | 'chat' | 'vector' | 'chat+vector';

/**
 * 按意思找的状态，搜过的再带上这次实际走了哪几路（mode）。mode 跟着状态一起存进问答会话，
 * 跳去管家、记忆再回来，这一行照样写得出这次是怎么找的。
 */
export type SemanticStatus = VectorStatus & { readonly mode?: SearchMode };

const SEARCH_MODES: readonly SearchMode[] = ['literal', 'chat', 'vector', 'chat+vector'];

/** 从回包里取这次走了哪几路：认得的才收，旧版没带或写了别的就当没有。 */
export function searchModeOf(reply: unknown): SearchMode | undefined {
  const mode =
    typeof reply === 'object' && reply !== null
      ? (reply as { readonly mode?: unknown }).mode
      : undefined;
  return SEARCH_MODES.find((item) => item === mode);
}

/** 设置里「资料库主力模型」那一项的键。 */
export const CHAT_MODEL_SETTING = 'knowledge.chatModel';

/**
 * 设置里接没接资料库主力模型：跟服务端同一口径，不是文字或是空串都算没接，其余（默认 feng 是和风一样）都算接了。
 * 设置读不到（null）就是不知道，那一行不提主力模型。
 */
export function chatModelOn(values: Readonly<Record<string, unknown>> | null): boolean | null {
  if (values === null) return null;
  const raw = values[CHAT_MODEL_SETTING];
  return typeof raw === 'string' && raw.trim() !== '';
}

/** 这次按意思找用没用上，一句话告诉用户。 */
export function semanticNote(status: SemanticStatus | null): string {
  if (status === null || status.state === 'off') {
    return '现在只按字面找。想按意思找，到设置的「模型服务」里选好「资料库按意思找用的模型」。';
  }
  if (status.state === 'ready') {
    return `按字面和按意思一起找的（${status.total} 段笔记都整理好了）。`;
  }
  if (status.state === 'indexing') {
    return `正在整理笔记，好按意思找（已整理 ${status.done}/${status.total} 段），这次先用整理好的部分。`;
  }
  // 原因里各自带着下一步（检查网络、重新保存密钥这类），这里只补一句这次是怎么找的。
  return `没能按意思找：${status.reason}。这次先按字面找了。`;
}

/** 没接资料库主力模型时那颗按钮：落点是设置「模型服务」一节里的「资料库主力模型」那一行。 */
export const MODEL_SERVICES_TARGET = {
  label: '去设置 > 模型服务',
  targetId: CHAT_MODEL_SETTING,
} as const;

/** 按意思找没成时那颗按钮：落点是设置「模型服务」一节里的「资料库按意思找用的模型」那一行。 */
export const EMBEDDING_MODEL_TARGET = {
  label: '去设置 > 资料库按意思找用的模型',
  targetId: 'knowledge.embeddingModel',
} as const;

export interface AskStatusLine {
  readonly text: string;
  /** 要不要带「去设置 > 模型服务」：只有确知没接资料库主力模型时带；按意思找是可选的，没开不催。 */
  readonly toSettings: boolean;
  /** 要不要带直达「资料库按意思找用的模型」的按钮：开了按意思找却没能用上（failed）时带。 */
  readonly toEmbedding?: boolean;
}

const CHAT = '请资料库主力模型补词、重排';
const NO_CHAT = '没接资料库主力模型。';

/** 按意思找还在整理或没用上时补的那句；整理好了、没开都不补。 */
function vectorNote(status: VectorStatus): string {
  if (status.state === 'indexing') return semanticNote(status);
  if (status.state === 'failed') return `没能按意思找：${status.reason}。`;
  return '';
}

/**
 * 那一行写什么：searched 为 false 是进页时问到的（按意思找的状态加上设置里接没接主力模型），
 * true 是这次搜完回包里的（照回包的 mode 写实际走了哪几路，旧版没带 mode 时按按意思找的状态推）。
 * chat 是设置里接没接资料库主力模型，null 是不知道；还没问到状态（status 为 null）不出这一行。
 */
export function askStatusLine(
  status: SemanticStatus | null,
  searched: boolean,
  chat: boolean | null = null,
): AskStatusLine | null {
  if (status === null) return null;
  const tail = (chat === false ? NO_CHAT : '') + vectorNote(status);
  const ready = status.state === 'ready' ? status.total : null;
  if (!searched) {
    const extras = [
      ...(chat === true ? [`命中少时${CHAT}`] : []),
      ...(ready === null ? [] : ['再叠加按意思找']),
    ];
    const head =
      extras.length > 0
        ? '现在先查字面和标题索引'
        : chat === false
          ? '现在只查字面和标题索引'
          : '现在查字面和标题索引';
    return {
      text: [head, ...extras].join('，') + '。' + tail,
      toSettings: chat === false,
      ...(status.state === 'failed' ? { toEmbedding: true } : {}),
    };
  }
  const mode = status.mode ?? (status.state === 'off' ? 'literal' : 'vector');
  const usedChat = mode === 'chat' || mode === 'chat+vector';
  // 还在整理时也用了整理好的那部分：算叠加了按意思找，不写「只查了」，免得和后半句「先用整理好的部分」打架。
  const vectorMode = mode === 'vector' || mode === 'chat+vector';
  const usedVector = vectorMode && (ready !== null || status.state === 'indexing');
  const extras = [
    ...(usedChat ? [CHAT] : []),
    ...(usedVector
      ? [ready === null ? '叠加了按意思找' : `叠加了按意思找（${ready} 段笔记都整理好了）`]
      : []),
  ].map((part, index) => (index === 0 ? '又' : '还') + part);
  const head = extras.length > 0 ? '这次查了字面和标题索引' : '这次只查了字面和标题索引';
  return {
    text: [head, ...extras].join('，') + '。' + tail,
    toSettings: chat === false,
    ...(status.state === 'failed' ? { toEmbedding: true } : {}),
  };
}
