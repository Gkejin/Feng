/**
 * 回答里划选的那段交给输入框：时间线上点「添加到会话」「回复」放进这里，那个对话的输入框收走、挂成引用块。
 * 右栏文件树、审阅送来的引用和附件也走这里（经输入框服务的 addQuote、addAttachments）。
 * 只在界面里转一手，不存盘；输入框收下后进草稿，存不存由草稿管。
 */
import { createStore, type Attachment } from '@host';
import type { Quote } from './quote';

interface QuoteBusData {
  readonly pending: Readonly<Record<string, readonly Quote[]>>;
  /** 对话号 → 还没收走的附件。 */
  readonly files: Readonly<Record<string, readonly Attachment[]>>;
}

export const quoteBus = createStore<QuoteBusData>(() => ({ pending: {}, files: {} }));

const NONE: readonly Quote[] = [];

/** 往这个对话的输入框送一段引用。 */
export function requestQuote(sessionId: string, quote: Quote): void {
  if (sessionId === '' || quote.text.trim() === '') return;
  quoteBus.setState((data) => ({
    ...data,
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
    return { ...data, pending };
  });
  return taken;
}

const NO_FILES: readonly Attachment[] = [];

/** 往这个对话的输入框送附件。 */
export function requestAttachments(sessionId: string, attachments: readonly Attachment[]): void {
  if (sessionId === '' || attachments.length === 0) return;
  quoteBus.setState((data) => ({
    ...data,
    files: { ...data.files, [sessionId]: [...(data.files[sessionId] ?? NO_FILES), ...attachments] },
  }));
}

/** 这个对话还没收走的附件。 */
export function pendingAttachments(data: QuoteBusData, sessionId: string): readonly Attachment[] {
  return data.files[sessionId] ?? NO_FILES;
}

/** 输入框收走这个对话送来的附件。 */
export function takeAttachments(sessionId: string): readonly Attachment[] {
  const taken = pendingAttachments(quoteBus.getState(), sessionId);
  if (taken.length === 0) return NO_FILES;
  quoteBus.setState((data) => {
    const files = { ...data.files };
    delete files[sessionId];
    return { ...data, files };
  });
  return taken;
}

/** 插件关掉时清空：没收走的引用不留到下次。 */
export function resetQuoteBus(): void {
  quoteBus.setState({ pending: {}, files: {} });
}
