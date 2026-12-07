/**
 * 资料库出错时说真实原因：等太久说等太久，后台没连上说没连上，别的照原话说再接上怎么办；
 * 不再一律猜成「资料文件夹读不了」。
 */
import { messageOf } from '@host';

const TIMEOUT = /超时|ETIMEDOUT|timed? ?out|等太久/i;
const DISCONNECTED =
  /基座连接|没连上|连不上|ECONNREFUSED|ECONNRESET|EPIPE|No handler registered|还没准备好/i;

/** what 是「没能刷新资料」这类开头；hint 是原因说不清时接在后面的下一步。 */
export function knowledgeFailure(what: string, error: unknown, hint: string): string {
  const reason = messageOf(error);
  if (TIMEOUT.test(reason)) return `${what}：等太久没有回话，稍后再试`;
  if (DISCONNECTED.test(reason)) return `${what}：风的后台没连上，稍后再试`;
  return `${what}：${reason.replace(/[。.]$/u, '')}。${hint}`;
}

/** 相关笔记回来时，点开的还是要它的那一篇才显示；连点了别的，晚回的这份丢掉。 */
export function stillShowing(requestedId: string, openId: string | null): boolean {
  return requestedId === openId;
}
