import {
  createStore,
  EMPTY_CHAT_COMPOSER,
  WORKSPACE,
  type Attachment,
  type ChatComposerData,
  type ChatComposerQuote,
  type ChatComposerService,
  type PluginHost,
} from '@host';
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

  /** 右栏文件树、审阅挂引用：和时间线划选同一条路，输入框收走后挂成引用块。 */
  function addQuote(sessionId: string, quote: ChatComposerQuote): boolean {
    if (sessionId === '' || quote.text.trim() === '') return false;
    requestQuote(sessionId, { kind: quote.kind, from: quote.from, text: quote.text });
    return true;
  }

  function addAttachments(sessionId: string, attachments: readonly Attachment[]): boolean {
    if (sessionId === '' || attachments.length === 0) return false;
    requestAttachments(sessionId, attachments);
    return true;
  }

  return { store, setDraft, clearDraft, askButler, addQuote, addAttachments };
}
