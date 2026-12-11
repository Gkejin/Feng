/**
 * 资料库出错时说真实原因：等太久说等太久，后台没连上说没连上，别的照原话说再接上怎么办；
 * 不再一律猜成「资料文件夹读不了」。
 */
import { messageOf } from '@host';

const TIMEOUT = /超时|ETIMEDOUT|timed? ?out|等太久|等得太久|搜得太久/i;
const HAN = /[一-鿿]/u;
const PATHS = /'[^']*'|"[^"]*"|[A-Za-z]:\\\S*/gu;

/**
 * 原因换成人话：去掉引号里的和盘符开头的路径后还有中文的照写；「没能打开：英文报错」这种只换冒号
 * 后面那段；英文报错先认常见的，认不出就写「出了没认出来的错」，不往界面上贴原文。
 */
export function plainReason(raw: unknown, empty = '原因不明'): string {
  const text = messageOf(raw)
    .trim()
    .replace(/[。.！!？?；;，,]+$/u, '');
  if (text === '') return empty;
  const cut = text.indexOf('：');
  if (cut > 0 && HAN.test(text.slice(0, cut).replace(PATHS, ''))) {
    // 冒号前的人话留着，只换后面那段；「（原因：…）」收尾的右括号也留着。
    const tail = text.slice(cut + 1);
    const close = /[）)」]*$/u.exec(tail)?.[0] ?? '';
    return text.slice(0, cut + 1) + plainReason(tail.slice(0, tail.length - close.length)) + close;
  }
  const bare = text.replace(PATHS, '').trim();
  if (HAN.test(bare)) return text;
  const plain = messageOf(bare);
  return HAN.test(plain) ? plain : '出了没认出来的错';
}

const DISCONNECTED =
  /基座连接|没连上|连不上|ECONNREFUSED|ECONNRESET|EPIPE|No handler registered|还没准备好/i;

/**
 * what 是「没能刷新资料」这类开头；hint 是原因说不清时接在后面的下一步；retry 是等太久时说的话，
 * 默认「等太久没有回话，稍后再试」。超时不接 hint：等太久不是资料没扫过，不引人去刷新资料。
 * 英文原文不往界面上贴，经 plainReason 换成人话。
 */
export function knowledgeFailure(
  what: string,
  error: unknown,
  hint: string,
  retry = '等太久没有回话，稍后再试',
): string {
  const raw = messageOf(error);
  if (TIMEOUT.test(raw)) return `${what}：${retry}`;
  if (DISCONNECTED.test(raw)) return `${what}：风的后台没连上，稍后再试`;
  return `${what}：${plainReason(error)}。${hint}`;
}

/** 相关笔记回来时，点开的还是要它的那一篇才显示；连点了别的，晚回的这份丢掉。 */
export function stillShowing(requestedId: string, openId: string | null): boolean {
  return requestedId === openId;
}
