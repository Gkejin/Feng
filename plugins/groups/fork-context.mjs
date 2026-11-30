/**
 * 分出去的会话（分叉、旁问、从摘要新开）里，成员那边是一条全新的会话，不知道分出来之前说过什么。
 * 给每个成员发头一句话时，把分出来之前的对话按「谁：说了什么」拼在前面，成员接着往下说。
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
  if (lines.length === 0) return '';
  let text = lines.join('\n\n');
  if (text.length > FORK_CONTEXT_MAX_CHARS) {
    text = '（更早的省略了）\n\n' + text.slice(text.length - FORK_CONTEXT_MAX_CHARS);
  }
  return text;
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
