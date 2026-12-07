export interface MarvisSessionStore {
  readonly file: string;
  load(): { version: number; sessions: Record<string, string[]> };
  save(record: unknown): { version: number; sessions: Record<string, string[]> };
  all(): Record<string, string[]>;
  idsFor(sessionId: string): string[];
  add(
    sessionId: string,
    conversationId: string,
  ): { version: number; sessions: Record<string, string[]> };
  forgetConversation(conversationId: string): {
    version: number;
    sessions: Record<string, string[]>;
  };
  forgetSession(sessionId: string): { version: number; sessions: Record<string, string[]> };
}
export declare function createMarvisSessionStore(dataDir: string): MarvisSessionStore;
export declare function rememberConversation(
  dataDir: string,
  sessionId: string,
  conversationId: string,
): { version: number; sessions: Record<string, string[]> };
export interface DeleteMarvisSessionsOptions {
  driver?: { deleteConversation?(id: string): Promise<unknown> };
  store?: MarvisSessionStore;
  dataDir?: string;
}
export interface DeleteMarvisSessionResult {
  id: string;
  ok: boolean;
  error: string;
}
export declare function deleteMarvisSessions(
  items: ReadonlyArray<unknown>,
  options?: DeleteMarvisSessionsOptions,
): Promise<DeleteMarvisSessionResult[]>;
