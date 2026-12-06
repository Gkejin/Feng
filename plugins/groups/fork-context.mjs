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

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 消息先后：先比时刻、再比入库先后，和 state.mjs 发请求时的排序一样。 */
function rank(message) {
  return `${String(message.at).padStart(16, '0')}|${String(message.seq).padStart(12, '0')}`;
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

/**
 * 前情按行拼成一段；太长只留最近的一段，前面标一句省略。没有行时给空串。
 * head 是要一直留着的第一行（摘要）：截掉尾巴时最不能丢的就是它。
 */
function joinTranscript(lines, head = '') {
  if (lines.length === 0) return '';
  let text = lines.join('\n\n');
  if (text.length > FORK_CONTEXT_MAX_CHARS) {
    const keepHead = head !== '' && lines[0] === head;
    const rest = keepHead ? lines.slice(1).join('\n\n') : text;
    const room = Math.max(0, FORK_CONTEXT_MAX_CHARS - (keepHead ? head.length + 2 : 0));
    text = '（更早的省略了）\n\n' + rest.slice(Math.max(0, rest.length - room));
    if (keepHead) {
      text = `${head}\n\n${text}`;
    }
  }
  return text;
}

/**
 * 分出来之前的对话，拼成一段给成员看的文字；不是分出去的会话、没有可带的话返回空串。
 * skipMessageId 是正要说的这句：它已经记进会话了，不能再当前情带一遍。
 */
export function forkTranscript(state, session, labelOf, skipMessageId = '') {
  if (session === null || session === undefined) return '';
  const skip = str(skipMessageId);
  const rows = state.messages
    .filter(
      (message) =>
        message.sessionId === session.id &&
        message.at <= session.createdAt &&
        message.id !== skip &&
        SPOKEN_ROLES.has(message.role) &&
        str(message.text).trim() !== '',
    )
    .sort((left, right) => rank(left).localeCompare(rank(right)))
    .map((message) => ({
      role: message.role,
      line: `${speakerOf(message, labelOf)}：${str(message.text).trim()}`,
    }));
  // 排在最前面的那条摘要单独留着：前情太长要截尾巴时，摘要是最不能丢的一句。
  const head = rows.length > 0 && rows[0].role === 'system' ? rows[0].line : '';
  return joinTranscript(
    rows.map((row) => row.line),
    head,
  );
}

/** 原会话里的全部消息，顺序和它发请求时一致：先比时刻，再比入库先后。 */
function orderedOf(state, sessionId) {
  return state.messages
    .filter((message) => message.sessionId === sessionId)
    .sort((left, right) => rank(left).localeCompare(rank(right)));
}

/**
 * 原会话最近一条压缩摘要：时间线里那条压缩条目带了位置，压缩记录表里只有时刻。
 * 返回 { summary, at, index }：index 是「摘要之后第一句」在这个会话里的下标；一条摘要都没有给 null。
 */
function lastCompaction(state, sessionId, ordered) {
  for (let index = ordered.length - 1; index >= 0; index -= 1) {
    const message = ordered[index];
    if (message.role !== 'compaction') continue;
    const summary = str(message.text).trim();
    if (summary === '') continue;
    return { summary, at: message.at, index };
  }
  const rows = Array.isArray(state.context) ? state.context : [];
  let latest = null;
  for (const row of rows) {
    if (!isRecord(row) || str(row['sessionId']) !== sessionId) continue;
    const summary = str(row['summary']).trim();
    if (summary === '') continue;
    const at = typeof row['at'] === 'number' && Number.isFinite(row['at']) ? row['at'] : 0;
    if (latest === null || at >= latest['at']) latest = { summary, at };
  }
  if (latest === null) return null;
  return {
    summary: str(latest['summary']),
    at: latest['at'],
    index: ordered.filter((message) => message.at <= latest['at']).length,
  };
}

/**
 * 侧边分叉要带走的前情：原会话最近一条压缩摘要（没有就从头）起、到分叉点（含）的全部对话，
 * 顺序和原会话发请求时一致，侧边会话的请求前缀因此和原会话逐字相同。
 * summary 由调用方放成一条「摘要」系统消息，messages 原样复制进侧边会话；
 * 收起的条目不进来（和 rewindTranscript 一个道理：那几句原会话自己也不再往下带）。
 * options.toMessageId 是分叉点那句；找不到给 null。
 */
export function sideForkSource(state, session, options = {}) {
  const record = isRecord(options) ? options : {};
  if (session === null || session === undefined) return null;
  const ordered = orderedOf(state, session.id);
  const toMessageId = str(record['toMessageId']);
  let end = ordered.length - 1;
  if (toMessageId !== '') {
    end = ordered.findIndex((message) => message.id === toMessageId);
    if (end < 0) return null;
  }
  const compaction = lastCompaction(state, session.id, ordered);
  // 分叉点在摘要之前、或者根本没有摘要：从头带，摘要那一条不算前情。
  const kept = compaction !== null && compaction['index'] <= end ? compaction : null;
  const given = str(record['summary']);
  const summary = given !== '' ? given : kept === null ? '' : str(kept['summary']);
  const start = kept === null ? 0 : Number(kept['index']);
  const messages = ordered
    .slice(start, end + 1)
    .filter(
      (message) =>
        SPOKEN_ROLES.has(message.role) &&
        message.rewound !== true &&
        str(message.text).trim() !== '',
    );
  return { summary, at: kept === null ? null : kept['at'], messages };
}

/**
 * 发给这个成员的那句话：会话是分出来的、成员在这里还没回过话，就在前面带上分出来之前的对话；否则原样。
 * skipMessageId 是正要说的这句，前情里不带它。
 */
export function withForkContext(
  state,
  conversationId,
  memberId,
  text,
  labelOf,
  skipMessageId = '',
) {
  const session = state.sessions.find((item) => item.id === conversationId);
  if (session === undefined || typeof session.sourceSessionId !== 'string') return text;
  if (!stillFresh(state, session, memberId)) return text;
  const transcript = forkTranscript(state, session, labelOf, skipMessageId);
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
