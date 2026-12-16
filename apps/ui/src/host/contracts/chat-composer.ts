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

export const EMPTY_CHAT_COMPOSER: ChatComposerData = { bySession: {} };

/**
 * 挂到输入框上面的一段引用：和时间线上划选后点「添加到会话」是同一种东西。
 * add 写成「摘自 某某：」，reply 写成「回复 某某：」，下面是引的原文。
 */
export interface ComposerQuote {
  readonly kind: 'add' | 'reply';
  /** 原话出自哪里：成员名，或「画布「名字」」这样的出处。 */
  readonly from: string;
  readonly text: string;
}

export interface ChatComposerService {
  readonly store: ReadonlyStore<ChatComposerData>;
  setDraft: (sessionId: string, text: string) => void;
  clearDraft: (sessionId: string) => void;
  /** 切到最近一次管家对话并填入草稿；成功返回 true，全程不发消息。 */
  askButler: (text: string) => boolean;
  /**
   * 「添加到会话」：把一段引用挂到这个对话的输入框上，走时间线划选同一条路，只挂不发。
   * 还没发第一句的新对话没有会话编号、引用是空的，都返回 false，由调用方改用 quoteIntoText 存草稿。
   */
  addQuote: (sessionId: string, quote: ComposerQuote) => boolean;
  /** 引用块接在草稿正文前面的写法（和输入框存草稿的写法一样），输入框打开时照样拆成引用块。 */
  quoteIntoText: (text: string, quote: ComposerQuote) => string;
  /** 往这个对话的输入框挂附件（文件、文件夹），和拖进来、点回形针选的一样；不发消息。对话号空、没有附件时回 false。 */
  addAttachments: (sessionId: string, attachments: readonly Attachment[]) => boolean;
}

export const CHAT_COMPOSER = serviceRef<ChatComposerService>('chat.composer');
