/**
 * 分出去的会话（分叉、旁问、从摘要新开）里，成员那边是一条全新的会话，不知道分出来之前说过什么。
 * 给每个成员发头一句话时，把分出来之前的对话按「谁：说了什么」拼在前面，成员接着往下说。
 * 「回到这句之前」（收起）也一样：成员那边重开会话，头一回收到的话前面带上没被收起的历史。
 * 只带你说的、成员回的和摘要；工具调用、思考、计划不带。太长只留最近的一段。
 * 纯逻辑：不发事件。
 */

/** 前情最多带这么多字：再长成员读着费劲，也挤占它的上下文。 */
export const FORK_CONTEXT_MAX_CHARS = 20_000;

const SPOKEN_ROLES = new Set(['user', 'message', 'system']);

function str(value) {
  return typeof value === 'string' ? value : '';
}

function speakerOf(message, labelOf) {
  if (message.role === 'user') return '你';
  if (message.role === 'system') return '摘要';
  return labelOf(message.memberId);
}

/** 这个成员在分出去的会话里还没回过话：分出来以后它的消息一条都没有。 */
function stillFresh(state, session, memberId) {
  return !state.messages.some(
    (message) =>
      message.sessionId === session.id &&
      message.memberId === memberId &&
      message.role !== 'user' &&
      message.at > session.createdAt,
  );
}

/** 前情按行拼成一段；太长只留最近的一段，前面标一句省略。没有行时给空串。 */
function joinTranscript(lines) {
  if (lines.length === 0) return '';
  let text = lines.join('\n\n');
  if (text.length > FORK_CONTEXT_MAX_CHARS) {
    text = '（更早的省略了）\n\n' + text.slice(text.length - FORK_CONTEXT_MAX_CHARS);
  }
  return text;
}

/** 分出来之前的对话，拼成一段给成员看的文字；不是分出去的会话、没有可带的话返回空串。 */
export function forkTranscript(state, session, labelOf) {
  if (session === null || session === undefined) return '';
  const lines = state.messages
    .filter(
      (message) =>
        message.sessionId === session.id &&
        message.at <= session.createdAt &&
        SPOKEN_ROLES.has(message.role) &&
        str(message.text).trim() !== '',
    )
    .map((message) => `${speakerOf(message, labelOf)}：${str(message.text).trim()}`);
  return joinTranscript(lines);
}

/**
 * 发给这个成员的那句话：会话是分出来的、成员在这里还没回过话，就在前面带上分出来之前的对话；否则原样。
 */
export function withForkContext(state, conversationId, memberId, text, labelOf) {
  const session = state.sessions.find((item) => item.id === conversationId);
  if (session === undefined || typeof session.sourceSessionId !== 'string') return text;
  if (!stillFresh(state, session, memberId)) return text;
  const transcript = forkTranscript(state, session, labelOf);
  if (transcript === '') return text;
  const source = state.sessions.find((item) => item.id === session.sourceSessionId);
  const from = source === undefined ? '另一个会话' : `「${source.title}」`;
  return [
    `【这个会话是从${from}分出来的。下面是分出来之前的对话，接着它往下说。】`,
    transcript,
    '【以上是分出来之前的对话。这次要说的是：】',
    text,
  ].join('\n\n');
}

/**
 * 收起（回到这句之前）之后还会带上的历史：这个会话里没被收起的话，按「谁：说了什么」拼成一段。
 * 收起的条目和正要说的这句都不进来；一句都没留下（比如从第一句收起）返回空串。
 */
export function rewindTranscript(state, session, labelOf, skipMessageId = '') {
  if (session === null || session === undefined) return '';
  const skip = str(skipMessageId);
  const lines = state.messages
    .filter(
      (message) =>
        message.sessionId === session.id &&
        message.rewound !== true &&
        message.id !== skip &&
        SPOKEN_ROLES.has(message.role) &&
        str(message.text).trim() !== '',
    )
    .map((message) => `${speakerOf(message, labelOf)}：${str(message.text).trim()}`);
  return joinTranscript(lines);
}

/**
 * 收起之后头一回发给这个成员的话：前面带上没收起的历史，收起的条目不带；
 * 没有可带的历史就原样发（成员的旧会话照旧要关掉，那句由调用方发）。
 */
export function withRewindContext(state, conversationId, text, labelOf, skipMessageId = '') {
  const session = state.sessions.find((item) => item.id === conversationId);
  if (session === undefined) return text;
  const transcript = rewindTranscript(state, session, labelOf, skipMessageId);
  if (transcript === '') return text;
  return [
    '【这个会话已经回到之前某句话重新说。下面是那之前的对话，接着它往下说。】',
    transcript,
    '【以上是那之前的对话。这次要说的是：】',
    text,
  ].join('\n\n');
}
