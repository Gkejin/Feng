export interface RepeatedConclusionSource {
  /** 来源会话编号；同一会话里反复说同一条结论只算一个来源。 */
  readonly sessionId: string;
  /** 该会话里第一次提出这条结论的时间。 */
  readonly at: number;
}

export interface RepeatedConclusionInput {
  readonly text: string;
  readonly at: number;
  /** 出现时所在的会话；缺省时每次出现都按独立会话计。 */
  readonly sessionId?: string;
}

export interface RepeatedConclusion {
  id: string;
  text: string;
  /** 命中的不同会话数，等于 sessions.length。 */
  count: number;
  /** 命中窗口内每个来源会话与其中首次出现的时间，按时间升序。 */
  sessions: readonly RepeatedConclusionSource[];
  firstSeenAt: number;
  lastSeenAt: number;
  suggestedLabel: string;
}

export interface RepeatedConclusionOptions {
  /** 至少跨多少个不同会话才提议，默认 3。 */
  minCount?: number;
  windowMs?: number;
  maxResults?: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;

function positiveInteger(value: number | undefined, fallback: number, minimum = 1): number {
  return value !== undefined && Number.isFinite(value) && value >= minimum
    ? Math.floor(value)
    : fallback;
}

/** 空白和标点不参与匹配；大小写和全角半角也不影响结论相同。 */
function normalize(text: string): string {
  return text
    .normalize('NFKC')
    .toLocaleLowerCase('en-US')
    .replace(/[^\p{L}\p{N}]+/gu, '')
    .trim();
}

function isToolOutput(text: string): boolean {
  const value = text.trim();
  return (
    /^<(?:tool_use|tool_result|function_calls|function_results)\b/i.test(value) ||
    /^(?:\[?(?:tool|stdout|stderr)\]?\s*(?:output|result)?|tool\s+(?:output|result)|工具(?:输出|调用结果)|调用结果)\s*[:：]/i.test(
      value,
    ) ||
    /^\{\s*"(?:tool_use_id|tool_call_id|type)"\s*:\s*"(?:tool_result|function_call_output)"/i.test(
      value,
    )
  );
}

function containsSensitiveValue(text: string): boolean {
  if (
    /(?:api[\s_-]*key|access[\s_-]*key|secret|token|password|passwd|pwd|bearer|私钥|密钥|密码|口令|令牌|凭证)/i.test(
      text,
    ) ||
    /-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(text) ||
    /(?:https?:\/\/)[^\s/]+:[^\s/@]+@/i.test(text) ||
    /(?:[?&](?:key|token|secret|password)=)[^\s&]+/i.test(text)
  ) {
    return true;
  }
  // 长随机串即使没有关键字也按疑似凭据处理。
  return /(?=[a-z\d_-]{24,64}(?:\s|$))(?=[a-z\d_-]*\d)(?=[a-z\d_-]*[a-z])[a-z\d_-]{24,64}/i.test(
    text,
  );
}

function hash(text: string): string {
  let value = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    value ^= text.charCodeAt(index);
    value = Math.imul(value, 0x01000193);
  }
  return (value >>> 0).toString(16).padStart(8, '0');
}

function suggestedLabel(text: string): string {
  const characters = Array.from(text);
  const limit = 24;
  return characters.length > limit ? `${characters.slice(0, limit).join('')}…` : text;
}

/**
 * 找出同一时间窗口内、至少跨 minCount 个不同会话重复出现的自然语言结论。
 * 每个归一化文本取命中会话最多的窗口；会话数相同则取最近结束的窗口。
 * 同一会话里刷屏只算一个会话，不会把重复刷屏当成多次确认。
 */
export function findRepeatedConclusions(
  items: readonly RepeatedConclusionInput[],
  options: RepeatedConclusionOptions = {},
): readonly RepeatedConclusion[] {
  const minCount = positiveInteger(options.minCount, 3);
  const windowMs = positiveInteger(options.windowMs, 7 * DAY_MS);
  const maxResults = positiveInteger(options.maxResults, 10, 0);
  if (maxResults === 0) return [];

  const groups = new Map<
    string,
    { text: string; sessions: Map<string, { firstAt: number; lastAt: number }> }
  >();
  for (const [index, item] of items.entries()) {
    if (!Number.isFinite(item.at)) continue;
    const text = item.text.trim().replace(/\s+/gu, ' ');
    if (!text || isToolOutput(text) || containsSensitiveValue(text)) continue;
    const key = normalize(text);
    if (Array.from(key.replace(/ /gu, '')).length < 6) continue;

    const sessionId =
      typeof item.sessionId === 'string' && item.sessionId.trim() !== ''
        ? item.sessionId
        : `#${index}`;
    const group = groups.get(key);
    if (group) {
      const seen = group.sessions.get(sessionId);
      if (seen) seen.lastAt = Math.max(seen.lastAt, item.at);
      else group.sessions.set(sessionId, { firstAt: item.at, lastAt: item.at });
    } else {
      groups.set(key, {
        text,
        sessions: new Map([[sessionId, { firstAt: item.at, lastAt: item.at }]]),
      });
    }
  }

  const results: RepeatedConclusion[] = [];
  for (const [key, group] of groups) {
    const sources = Array.from(group.sessions, ([sessionId, seen]) => ({
      sessionId,
      firstAt: seen.firstAt,
      lastAt: seen.lastAt,
    })).sort((left, right) => left.firstAt - right.firstAt);
    let left = 0;
    let best:
      | { count: number; firstSeenAt: number; lastSeenAt: number; from: number; to: number }
      | undefined;
    for (let right = 0; right < sources.length; right += 1) {
      while (sources[right]!.firstAt - sources[left]!.firstAt > windowMs) left += 1;
      let lastSeenAt = sources[left]!.lastAt;
      for (let windowIndex = left + 1; windowIndex <= right; windowIndex += 1) {
        lastSeenAt = Math.max(lastSeenAt, sources[windowIndex]!.lastAt);
      }
      const candidate = {
        count: right - left + 1,
        firstSeenAt: sources[left]!.firstAt,
        lastSeenAt,
        from: left,
        to: right,
      };
      if (
        !best ||
        candidate.count > best.count ||
        (candidate.count === best.count && candidate.lastSeenAt > best.lastSeenAt)
      ) {
        best = candidate;
      }
    }
    if (best && best.count >= minCount) {
      results.push({
        id: `rc-${hash(key)}`,
        text: group.text,
        count: best.count,
        sessions: sources
          .slice(best.from, best.to + 1)
          .map((source) => ({ sessionId: source.sessionId, at: source.firstAt })),
        firstSeenAt: best.firstSeenAt,
        lastSeenAt: best.lastSeenAt,
        suggestedLabel: suggestedLabel(group.text),
      });
    }
  }

  return results
    .sort(
      (left, right) =>
        right.count - left.count ||
        right.lastSeenAt - left.lastSeenAt ||
        left.id.localeCompare(right.id),
    )
    .slice(0, maxResults);
}
