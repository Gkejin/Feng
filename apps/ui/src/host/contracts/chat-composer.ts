/** 聊天输入框的草稿服务：只写草稿并聚焦，不替用户发消息。 */
import { serviceRef } from '../define';
import type { Attachment } from '../kit/attachments';
import type { ReadonlyStore } from '../kit/store';

export interface ChatComposerDraft {
  readonly text: string;
  /** 每次写入自增，输入框据此聚焦并收下这一版草稿。 */
  readonly token: number;
}

export interface ChatComposerData {
  readonly bySession: Readonly<Record<string, ChatComposerDraft>>;
}

/**
 * 送进输入框的一段引用：add 记成「摘自 from：」，reply 记成「回复 from：」，下面逐行引原文。
 * 和时间线上划选「添加到会话」「回复」同一个样子，由聊天插件的输入框挂成引用块。
 */
export interface ChatComposerQuote {
  readonly kind: 'add' | 'reply';
  /** 引的是哪里：成员名，或文件名加行号。 */
  readonly from: string;
  readonly text: string;
}

export const EMPTY_CHAT_COMPOSER: ChatComposerData = { bySession: {} };

export interface ChatComposerService {
  readonly store: ReadonlyStore<ChatComposerData>;
  setDraft: (sessionId: string, text: string) => void;
  clearDraft: (sessionId: string) => void;
  /** 切到最近一次管家对话并填入草稿；成功返回 true，全程不发消息。 */
  askButler: (text: string) => boolean;
  /**
   * 往这个对话的输入框挂一段引用（不发消息），光标进框接着写；对话号空、正文空时回 false。
   * 老版本聊天插件没有这一项，调用方要先看在不在。
   */
  addQuote?: (sessionId: string, quote: ChatComposerQuote) => boolean;
  /** 往这个对话的输入框挂附件（文件、文件夹），和拖进来、点回形针选的一样；不发消息。 */
  addAttachments?: (sessionId: string, attachments: readonly Attachment[]) => boolean;
}

export const CHAT_COMPOSER = serviceRef<ChatComposerService>('chat.composer');
