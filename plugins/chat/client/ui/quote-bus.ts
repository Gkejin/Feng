/**
 * 回答里划选的那段交给输入框：时间线上点「添加到会话」「回复」放进这里，那个对话的输入框收走、挂成引用块。
 * 只在界面里转一手，不存盘；输入框收下后进草稿，存不存由草稿管。
 */
import { createStore } from '@host';
import type { Quote } from './quote';

interface QuoteBusData {
  readonly pending: Readonly<Record<string, readonly Quote[]>>;
}

export const quoteBus = createStore<QuoteBusData>(() => ({ pending: {} }));

const NONE: readonly Quote[] = [];

/** 往这个对话的输入框送一段引用。 */
export function requestQuote(sessionId: string, quote: Quote): void {
  if (sessionId === '' || quote.text.trim() === '') return;
  quoteBus.setState((data) => ({
    pending: { ...data.pending, [sessionId]: [...(data.pending[sessionId] ?? NONE), quote] },
  }));
}

/** 这个对话还没收走的引用。 */
export function pendingQuotes(data: QuoteBusData, sessionId: string): readonly Quote[] {
  return data.pending[sessionId] ?? NONE;
}

/** 输入框收走这个对话送来的引用，交回收走的那几段。 */
export function takeQuotes(sessionId: string): readonly Quote[] {
  const taken = pendingQuotes(quoteBus.getState(), sessionId);
  if (taken.length === 0) return NONE;
  quoteBus.setState((data) => {
    const pending = { ...data.pending };
    delete pending[sessionId];
    return { pending };
  });
  return taken;
}

/** 插件关掉时清空：没收走的引用不留到下次。 */
export function resetQuoteBus(): void {
  quoteBus.setState({ pending: {} });
}
