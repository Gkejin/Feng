/**
 * 界面和插件后端之间的约定，两头共用。
 *
 * - 界面发 novel/command：{op:'novel.call', requestId, method, params}；
 *   太大的请求（超过 PART_BYTES）切成几段，每段 {op:'novel.part', requestId, index, total, data}，
 *   最后一段收齐后后端按 novel.call 处理。
 * - 后端回 novel/state：{type, pluginId, state:{requestId, op, ok, result | error}}；
 *   太大的回执同样切段：state 里带 part:{index, total, data}，界面收齐后再解析。
 * - 生成过程中的流式片段走 novel/event：{type, pluginId, event}。
 *
 * 切段是因为风的基座连接单条消息上限 64 KB（超了直接断开）。
 */
export const PLUGIN_ID = 'novel';
export const COMMAND_EVENT = 'novel/command';
export const STATE_EVENT = 'novel/state';
export const STREAM_EVENT = 'novel/event';
export const LOG_EVENT = 'plugin/log';

export const OP_CALL = 'novel.call';
export const OP_PART = 'novel.part';
export const COMMAND_OPS = [OP_CALL, OP_PART] as const;

/** 每段正文最多这么多字节（UTF-8，转义后）；给信封留足余量，远低于 64 KB。 */
export const PART_BYTES = 32 * 1024;
/** 一次请求或回执最多切这么多段（约 8 MB），再大就是出错了。 */
export const MAX_PARTS = 256;

const encoder = new TextEncoder();

/** 一段字符串放进 JSON 后大约占多少字节。 */
export function jsonBytes(value: unknown): number {
  return encoder.encode(JSON.stringify(value)).length;
}

/**
 * 把一段文本切成若干块，每块 JSON 编码后不超过 limit 字节。
 * 按码点切，不会把一个汉字或表情劈成两半。
 */
export function splitText(text: string, limit = PART_BYTES): string[] {
  const parts: string[] = [];
  const chars = Array.from(text);
  let start = 0;
  while (start < chars.length) {
    // 先按最坏情况（每个字 6 字节）估一个长度，再往上加到刚好不超。
    let size = Math.max(1, Math.floor(limit / 6));
    let end = Math.min(chars.length, start + size);
    for (;;) {
      const next = Math.min(chars.length, start + size * 2);
      if (next === end || jsonBytes(chars.slice(start, next).join('')) > limit) break;
      size *= 2;
      end = next;
    }
    parts.push(chars.slice(start, end).join(''));
    start = end;
  }
  return parts.length > 0 ? parts : [''];
}

/** 收段的缓冲：按 requestId 攒齐，攒齐后交出整段文本。超时没收齐的丢掉。 */
export class PartBuffer {
  private readonly pending = new Map<
    string,
    { parts: (string | undefined)[]; got: number; at: number }
  >();
  private readonly ttlMs: number;
  private readonly now: () => number;

  constructor(ttlMs = 5 * 60_000, now: () => number = Date.now) {
    this.ttlMs = ttlMs;
    this.now = now;
  }

  /** 收一段；收齐返回整段文本，没收齐返回 null。格式不对抛错。 */
  add(requestId: string, index: number, total: number, data: string): string | null {
    this.sweep();
    if (!Number.isInteger(total) || total < 1 || total > MAX_PARTS) throw new Error('分段数不对');
    if (!Number.isInteger(index) || index < 0 || index >= total) throw new Error('分段序号不对');
    let entry = this.pending.get(requestId);
    if (!entry) {
      entry = {
        parts: new Array<string | undefined>(total).fill(undefined),
        got: 0,
        at: this.now(),
      };
      this.pending.set(requestId, entry);
    }
    if (entry.parts.length !== total) throw new Error('分段数前后不一致');
    if (entry.parts[index] === undefined) {
      entry.parts[index] = data;
      entry.got += 1;
    }
    if (entry.got < total) return null;
    this.pending.delete(requestId);
    return entry.parts.join('');
  }

  drop(requestId: string): void {
    this.pending.delete(requestId);
  }

  get size(): number {
    return this.pending.size;
  }

  private sweep(): void {
    const limit = this.now() - this.ttlMs;
    for (const [id, entry] of this.pending) if (entry.at < limit) this.pending.delete(id);
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** requestId 只认短的字母数字串，别的不接。 */
export function validRequestId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,100}$/u.test(value);
}
