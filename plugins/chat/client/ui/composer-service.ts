import {
  createStore,
  EMPTY_CHAT_COMPOSER,
  WORKSPACE,
  type Attachment,
  type ChatComposerData,
  type ChatComposerService,
  type ComposerQuote,
  type PluginHost,
} from '@host';
import { splitQuotes, withQuotes } from './quote';
import { requestAttachments, requestQuote } from './quote-bus';

/** 输入框草稿服务：草稿按对话存，切对话与写入都不经过发送路径。 */
export function createChatComposerService(host: PluginHost): ChatComposerService {
  const store = createStore<ChatComposerData>(() => EMPTY_CHAT_COMPOSER);
  let token = 0;

  function setDraft(sessionId: string, text: string): void {
    if (sessionId === '' || text === '') return;
    token += 1;
    store.setState((data) => ({
      bySession: { ...data.bySession, [sessionId]: { text, token } },
    }));
  }

  function clearDraft(sessionId: string): void {
    store.setState((data) => {
      if (data.bySession[sessionId] === undefined) return data;
      const bySession = { ...data.bySession };
      delete bySession[sessionId];
      return { bySession };
    });
  }

  function askButler(text: string): boolean {
    const workspace = host.services.get(WORKSPACE);
    const data = workspace?.store.getState();
    if (data === undefined) return false;
    const butlerGroups = new Set(
      data.groups
        .filter(
          (group) =>
            group.name.includes('管家') /* 文案检查：放行（旧数据里的群名） */ ||
            group.members.some((member) => member.id === 'feng'),
        )
        .map((group) => group.id),
    );
    const session = data.sessions
      .filter((entry) => !entry.archived && butlerGroups.has(entry.groupId))
      .sort((left, right) => right.updatedAt - left.updatedAt)[0];
    if (session === undefined) return false;
    if (!host.navigation.request('session', { sessionId: session.id })) return false;
    setDraft(session.id, text);
    return true;
  }

  /** 别的插件「添加到会话」：和时间线划选同一条路，交给引用中转，那个对话的输入框收走挂成引用块。 */
  function addQuote(sessionId: string, quote: ComposerQuote): boolean {
    if (sessionId === '' || quote.text.trim() === '') return false;
    requestQuote(sessionId, quote);
    return true;
  }

  /** 草稿里已有的引用块留着，新的接在它们后面，正文仍在最后。 */
  function quoteIntoText(text: string, quote: ComposerQuote): string {
    if (quote.text.trim() === '') return text;
    const { quotes, body } = splitQuotes(text);
    return withQuotes(body, [...quotes, quote]);
  }

  /** 右栏文件树、审阅挂附件：和拖进来的一样，由那个对话的输入框收走。 */
  function addAttachments(sessionId: string, attachments: readonly Attachment[]): boolean {
    if (sessionId === '' || attachments.length === 0) return false;
    requestAttachments(sessionId, attachments);
    return true;
  }

  return { store, setDraft, clearDraft, askButler, addQuote, quoteIntoText, addAttachments };
}
