/**
 * @ 一个会话：把那个会话的记录拼成 Markdown（群插件 exportMarkdown，和「导出对话」同一份拼法），
 * 挂成一段引用随下一句话发给成员。太长只留最近一段，免得一句话撑爆成员的对话容量。
 */
import { asDict, groupsCommand, onPluginEvent, text } from '@host';
import type { Quote } from './quote';

/** 一段会话记录最多带这么多字，多了只留末尾（最近的）。 */
export const SESSION_QUOTE_LIMIT = 8000;
const WAIT_MS = 15_000;

/** 会话记录收成一段引用：超长留末尾，摘自写明是哪个会话、是不是只取了最近一段。 */
export function sessionQuote(title: string, markdown: string, limit = SESSION_QUOTE_LIMIT): Quote {
  const name = title.trim() === '' ? '会话' : `会话「${title.trim()}」`;
  const chars = Array.from(markdown.trim());
  const cut = chars.length > limit;
  return {
    kind: 'add',
    from: cut ? `${name}（最近一段）` : name,
    text: cut ? chars.slice(chars.length - limit).join('') : chars.join(''),
  };
}

/** 从群状态事件里认出这一次要的记录；不是这一次的回 null。 */
export function exportedMarkdownOf(
  event: Record<string, unknown>,
  requestId: string,
): string | null {
  if (event['type'] !== 'groups/state' || event['pluginId'] !== 'groups') return null;
  const reply = asDict(asDict(event['state'])['export']);
  if (reply['requestId'] !== requestId) return null;
  return text(reply['markdown']);
}

let sequence = 0;

/** 要一个会话的整段记录；没回话或出错时抛出原因。 */
export function fetchSessionMarkdown(sessionId: string): Promise<string> {
  sequence += 1;
  const requestId = `mention-session-${Date.now().toString(36)}-${String(sequence)}`;
  return new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const off = onPluginEvent((event) => {
      const markdown = exportedMarkdownOf(event, requestId);
      if (markdown === null) return;
      if (timer !== null) clearTimeout(timer);
      off();
      resolve(markdown);
    });
    timer = setTimeout(() => {
      off();
      reject(new Error('会话记录一直没拿到，再 @ 一次试试'));
    }, WAIT_MS);
    groupsCommand({ op: 'exportMarkdown', sessionId, requestId }).catch((error: unknown) => {
      if (timer !== null) clearTimeout(timer);
      off();
      reject(error instanceof Error ? error : new Error(String(error)));
    });
  });
}
