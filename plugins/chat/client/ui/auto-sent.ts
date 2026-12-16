/**
 * 模式替你发的话（走查 97）：群服务在这句消息的 detail.auto 里标 goal（目标自动接着发）或 plan（计划批了、要改替你回）。
 * 时间线里和你亲手发的分开画：上面一行写是哪个模式发的，气泡换成虚线框，不出改这句、重发这些操作。
 */
import { CHAT_MODE_AUTO_SOURCES, type ChatModeAutoSource } from '@feng/contracts';

export const AUTO_SENT_LABELS: Readonly<Record<ChatModeAutoSource, string>> = Object.freeze({
  goal: '目标模式自动接着发',
  plan: '计划模式替你回',
});

export const AUTO_SENT_ICONS: Readonly<Record<ChatModeAutoSource, 'gauge' | 'list'>> =
  Object.freeze({
    goal: 'gauge',
    plan: 'list',
  });

/** 这句是哪个模式替你发的；你亲手发的、认不出的回 null。 */
export function autoSentBy(detail: Readonly<Record<string, unknown>>): ChatModeAutoSource | null {
  const raw = detail['auto'];
  return (CHAT_MODE_AUTO_SOURCES as readonly unknown[]).includes(raw)
    ? (raw as ChatModeAutoSource)
    : null;
}
