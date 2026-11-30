/** 聊天输入框的草稿服务：只写草稿并聚焦，不替用户发消息。 */
import { serviceRef } from '../define';
import type { ReadonlyStore } from '../kit/store';

export interface ChatComposerDraft {
  readonly text: string;
  /** 每次写入自增，输入框据此聚焦并收下这一版草稿。 */
  readonly token: number;
}

export interface ChatComposerData {
  readonly bySession: Readonly<Record<string, ChatComposerDraft>>;
}

export const EMPTY_CHAT_COMPOSER: ChatComposerData = { bySession: {} };

export interface ChatComposerService {
  readonly store: ReadonlyStore<ChatComposerData>;
  setDraft: (sessionId: string, text: string) => void;
  clearDraft: (sessionId: string) => void;
  /** 切到最近一次管家会话并填入草稿；成功返回 true，全程不发消息。 */
  askButler: (text: string) => boolean;
}

export const CHAT_COMPOSER = serviceRef<ChatComposerService>('chat.composer');
