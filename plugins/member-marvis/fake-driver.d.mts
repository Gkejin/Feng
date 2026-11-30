export interface MarvisDriver {
  connect(): Promise<unknown>;
  createConversation(text: string): Promise<{ sessionId?: string }>;
  listConversations(): Promise<ReadonlyArray<Record<string, unknown>>>;
  getReply(sessionId: string): Promise<string>;
  stop(sessionId: string): Promise<unknown>;
  listPendingCards(sessionId: string): Promise<ReadonlyArray<Record<string, unknown>>>;
  clickCard(sessionId: string, cardId: string, choice: 'confirm' | 'cancel'): Promise<unknown>;
  dispose?(): unknown | Promise<unknown>;
}
export interface FakeMarvisDriver extends MarvisDriver {
  readonly clicks: Array<{ sessionId: string; cardId: string; choice: 'confirm' | 'cancel' }>;
  readonly actions: Array<Record<string, unknown>>;
}
export declare function createFakeMarvisDriver(options?: Record<string, unknown>): FakeMarvisDriver;
