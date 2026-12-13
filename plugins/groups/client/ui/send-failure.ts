/**
 * 群聊里的命令没成时说人话：程序原始错误（英文、错误码、通道名）换成用户看得懂的原因；
 * 服务端给的已是中文日常话的去掉错误码原样说；认不出的保留原文，不替用户猜。
 */
import { messageOf } from '@host';

/** 原因分几种：等太久、后台没连上、群聊刚被关掉、服务端说了中文原因、认不出。 */
export type FailureKind = 'timeout' | 'offline' | 'unloaded' | 'said' | 'unknown';

/** 一次失败的原因：哪种，和给人看的那句（不带句末句号）。 */
export interface FailureReason {
  readonly kind: FailureKind;
  readonly text: string;
}

const TIMEOUT = /\bCOMMAND_TIMEOUT\b|\bETIMEDOUT\b|timed? ?out|超时|等太久/i;
const OFFLINE =
  /\bBASE_NOT_READY\b|\bBASE_DISCONNECTED\b|\b(?:ECONNREFUSED|ECONNRESET|EPIPE)\b|socket hang up|fetch failed|network error|No handler registered|基座连接|没连上|连不上/i;

/** 去掉通道名、「AppError:」这类前缀和「[错误码]」，只留后面那句。 */
function bareText(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return raw
    .replace(/^Error invoking remote method '[^']+':\s*/, '')
    .replace(/^(?:[A-Za-z]*Error:\s*)+/, '')
    .replace(/^\[[A-Z_]+\]\s*/, '')
    .trim()
    .replace(/[。.]+$/u, '');
}

/** 把命令失败的错误换成一句原因。 */
export function failureReason(error: unknown): FailureReason {
  const raw = error instanceof Error ? error.message : String(error);
  if (TIMEOUT.test(raw)) return { kind: 'timeout', text: '等太久没有回话' };
  if (OFFLINE.test(raw)) return { kind: 'offline', text: '风的后台没连上' };
  if (raw.includes('已经卸下')) {
    return { kind: 'unloaded', text: '群聊功能刚被关掉或正在重新载入' };
  }
  // 没有中文的英文系统报错（找不到文件、没权限这类）先按宿主的对照表换成人话。
  const text = messageOf(bareText(error)).replace(/[。.]+$/u, '');
  if (/[一-鿿]/u.test(text)) return { kind: 'said', text };
  return { kind: 'unknown', text };
}

/** 发出去（send）还是排进队（enqueue）。 */
export type SendAction = 'send' | 'enqueue';

const WORDS: Readonly<
  Record<SendAction, { failed: string; unknown: string; maybe: string; retry: string }>
> = {
  send: {
    failed: '没能发出这条消息',
    unknown: '没发出去',
    maybe: '说不定已经发出去了',
    retry: '点「发送」',
  },
  enqueue: {
    failed: '没能把这条排进队',
    unknown: '没排进队',
    maybe: '说不定已经排上了',
    retry: '发一次',
  },
};

/** 发话或排队没成时输入框上方那句：原因加下一步，消息一直留在输入框里。 */
export function sendFailureText(action: SendAction, error: unknown): string {
  const words = WORDS[action];
  const reason = failureReason(error);
  const kept = '消息还在输入框里，';
  const again = `再${words.retry}试试`;
  switch (reason.kind) {
    case 'timeout':
      return `${words.failed}：等太久没有回话，${words.maybe}。${kept}先看看对话里有没有这句，没有再${words.retry}`;
    case 'offline':
    case 'unloaded':
      return `${words.failed}：${reason.text}，稍等一下。${kept}${again}`;
    case 'unknown': {
      const why = reason.text === '' ? '原因没说清' : `原因是：${reason.text}`;
      return `${words.unknown}，${why}。${kept}${again}`;
    }
    case 'said':
      return `${words.failed}：${reason.text}。${kept}${again}`;
  }
}
