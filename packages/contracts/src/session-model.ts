/**
 * 会话模型（走查 12、13、14、16、29、69、72、95 的后端和数据部分）。
 *
 * 去掉「帮手小组」这一层：会话直接挂在用户名下，每个会话自己记着和谁在聊（members），
 * 新建就开一个和默认成员的会话。老数据里的小组不删：库表照旧存着，升级时把小组的成员名单
 * 抄进它名下每个会话，会话从此按自己的名单定收件人；小组名留在 legacyGroupName 里，界面可以显示「原来在哪个小组」。
 *
 * 会话分三种来路：
 * - main：用户亲自聊的主会话；
 * - dispatched：风或别的成员派出去执行的会话，记下派出方（dispatchedBy）和所属主会话（mainSessionId）；
 * - side：侧边会话，从某个会话旁边开出来（sourceSessionId 指回原会话）。
 *
 * 删除统一先进「归档」：归档里能找回，永久删除只在归档里做；老的「最近删除」升级时整批挪进归档，
 * 不再按 7 天自动删，一段都不丢。
 *
 * 标题：用户第一句先截成临时标题，第一轮回完后由模型总结成短标题（见 buildTitleRequest / cleanModelTitle）；
 * 用户自己改过名的不再动。
 */

/** 会话来路。 */
export const SESSION_ORIGINS = ['main', 'dispatched', 'side'] as const;
export type SessionOrigin = (typeof SESSION_ORIGINS)[number];

export function isSessionOrigin(value: unknown): value is SessionOrigin {
  return typeof value === 'string' && (SESSION_ORIGINS as readonly string[]).includes(value);
}

/** 设置：新建会话默认接谁（成员编号）。成员是动态的，取值由设置页的成员选择写入。 */
export const DEFAULT_SESSION_MEMBER_SETTING_KEY = 'sessions.defaultMember';
/** 没设或设的成员不在岗时接风。 */
export const DEFAULT_SESSION_MEMBER = 'feng';

/** 标题来源：first-message 是首句截出的临时名，model-summary 是模型总结的，renamed 是人改的。 */
export const SESSION_TITLE_SOURCES = [
  'first-message',
  'model-summary',
  'app-generated',
  'renamed',
] as const;
export type SessionTitleSource = (typeof SESSION_TITLE_SOURCES)[number];

/** 模型总结的标题最多几个字（字形簇）。 */
export const MODEL_TITLE_MAX = 20;
/** 喂给模型总结的对话最多多少字：只看第一问第一答，够起名。 */
export const TITLE_SOURCE_LIMIT = 2000;

/** 界面和后端共用的会话视图字段（groups 插件推的 sessions 数组里每条都带）。 */
export interface SessionModelFields {
  readonly id: string;
  readonly title: string;
  readonly titleSource?: string;
  readonly origin: SessionOrigin;
  /** 这个会话里能接话的成员编号，第一位是新建时接的那位。 */
  readonly members: readonly string[];
  /** 新建时接的成员；按这个会话没点名时默认发给它。 */
  readonly primaryMemberId?: string;
  /** 派出会话：谁派的（成员编号）。 */
  readonly dispatchedBy?: string;
  /** 派出会话：属于哪个主会话。 */
  readonly mainSessionId?: string;
  /** 升级前所在小组的名字，只用来显示和搜索。 */
  readonly legacyGroupName?: string;
  readonly archived: boolean;
  readonly archivedAt?: number;
  readonly createdAt: number;
  readonly updatedAt: number;
}

/**
 * 请模型起标题的请求体（OpenAI 兼容的 /chat/completions）。
 * 只给第一问和第一答，要求只回标题本身；回包用 cleanModelTitle 收拾。
 */
export function buildTitleRequest(
  model: string,
  userText: string,
  replyText: string,
): Record<string, unknown> {
  const clip = (text: string) =>
    text.length > TITLE_SOURCE_LIMIT ? `${text.slice(0, TITLE_SOURCE_LIMIT)}…` : text;
  return {
    model,
    max_tokens: 60,
    temperature: 0.2,
    messages: [
      {
        role: 'system',
        content:
          `给下面这段对话起一个不超过 ${MODEL_TITLE_MAX} 个字的中文标题，说清在做什么事。` +
          '只回标题本身：不加引号、书名号、句号，不写「标题：」，不用表情。',
      },
      { role: 'user', content: `用户：${clip(userText)}\n\n回答：${clip(replyText)}` },
    ],
  };
}

/**
 * 按服务类型给出起标题的接口路径和请求体：OpenAI 兼容走 /chat/completions，
 * Anthropic 走 /messages（system 单独放，消息里只留用户那一条）。都由外壳代发。
 */
export function titleCallFor(
  type: string,
  model: string,
  userText: string,
  replyText: string,
): { readonly path: '/chat/completions' | '/messages'; readonly body: Record<string, unknown> } {
  const body = buildTitleRequest(model, userText, replyText);
  if (type !== 'anthropic') return { path: '/chat/completions', body };
  const messages = body['messages'] as { role: string; content: string }[];
  return {
    path: '/messages',
    body: {
      model,
      max_tokens: body['max_tokens'],
      temperature: body['temperature'],
      system: messages.find((item) => item.role === 'system')?.content ?? '',
      messages: messages.filter((item) => item.role !== 'system'),
    },
  };
}

/** 从 /chat/completions 或 /messages 的回包里取出正文。 */
export function titleTextFromResponse(body: unknown): string {
  if (typeof body !== 'object' || body === null) return '';
  const record = body as Record<string, unknown>;
  const choices = record['choices'];
  if (Array.isArray(choices)) {
    const first = choices[0] as Record<string, unknown> | undefined;
    const message = first?.['message'] as Record<string, unknown> | undefined;
    if (typeof message?.['content'] === 'string') return message['content'];
  }
  const content = record['content'];
  if (Array.isArray(content)) {
    const block = content.find(
      (item: unknown) =>
        typeof item === 'object' &&
        item !== null &&
        (item as Record<string, unknown>)['type'] === 'text',
    ) as Record<string, unknown> | undefined;
    if (typeof block?.['text'] === 'string') return block['text'];
  }
  return '';
}

const TITLE_SEGMENTER = new Intl.Segmenter('zh-CN', { granularity: 'grapheme' });

/**
 * 收拾模型回的标题：只取第一行，去掉「标题：」、引号、书名号、结尾标点和思考段，
 * 截到 MODEL_TITLE_MAX 个字；收拾完是空串就当没起成，调用方保留临时标题。
 */
export function cleanModelTitle(raw: string): string {
  const withoutThinking = raw.replace(/<think>[\s\S]*?<\/think>/giu, '');
  const line =
    withoutThinking
      .split(/\r?\n/u)
      .map((item) => item.trim())
      .find((item) => item !== '') ?? '';
  let title = line
    .replace(/^(标题|题目|title)\s*[:：]\s*/iu, '')
    .replace(/^[#*\s]+/u, '')
    .replace(/^["'“”‘’「」『』《》【】]+|["'“”‘’「」『』《》【】]+$/gu, '')
    .replace(/[。．.!！?？,，;；:：、\s]+$/u, '')
    .trim();
  const parts = [...TITLE_SEGMENTER.segment(title)].map((part) => part.segment);
  if (parts.length > MODEL_TITLE_MAX) title = parts.slice(0, MODEL_TITLE_MAX).join('');
  return title;
}

/** 搜索命中一句：带前后文和位置，界面高亮 [matchStart, matchEnd)（相对 snippet）。 */
export interface SessionSearchHit {
  readonly sessionId: string;
  readonly sessionTitle: string;
  readonly messageId: string;
  readonly memberId: string;
  readonly role: string;
  readonly at: number;
  /** 命中那句和前后各一小段原文。 */
  readonly snippet: string;
  readonly matchStart: number;
  readonly matchEnd: number;
  /** 命中在这条消息正文里的起点（字符下标），界面跳过去后按它滚动高亮。 */
  readonly offset: number;
  /** 这条消息在会话里是第几条（从 1 数）。 */
  readonly position: number;
  readonly archived: boolean;
}

/** 搜索前后文各留多少字。 */
export const SEARCH_CONTEXT_CHARS = 30;
/** 一次搜索最多回多少条。 */
export const SEARCH_RESULT_LIMIT = 200;

/**
 * 在一条正文里找关键词，给出带前后文的片段和高亮位置；大小写不敏感。没命中回 null。
 * 片段尽量从句首开始：往前找到句号、问号、换行就从那里切，不在半个词中间断开。
 */
export function searchSnippet(
  text: string,
  keyword: string,
  context = SEARCH_CONTEXT_CHARS,
): { snippet: string; matchStart: number; matchEnd: number; offset: number } | null {
  const needle = keyword.trim();
  if (needle === '') return null;
  const index = text.toLowerCase().indexOf(needle.toLowerCase());
  if (index === -1) return null;
  let from = Math.max(0, index - context);
  const sentenceStart = Math.max(
    text.lastIndexOf('\n', index - 1),
    text.lastIndexOf('。', index - 1),
    text.lastIndexOf('？', index - 1),
    text.lastIndexOf('！', index - 1),
    text.lastIndexOf('. ', index - 1),
  );
  if (sentenceStart >= from) from = sentenceStart + 1;
  const to = Math.min(text.length, index + needle.length + context);
  const head = from > 0 ? '…' : '';
  const body = text.slice(from, to).replace(/\s+/gu, ' ');
  // 正文里的连续空白收成一个，高亮位置跟着重算。
  const before = text.slice(from, index).replace(/\s+/gu, ' ');
  const matchStart = head.length + before.length;
  return {
    snippet: `${head}${body}${to < text.length ? '…' : ''}`,
    matchStart,
    matchEnd: matchStart + needle.length,
    offset: index,
  };
}
