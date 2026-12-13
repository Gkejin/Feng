export interface MarvisScopedFs {
  exists(path: string): Promise<boolean>;
  readText(path: string): Promise<string>;
  writeText(path: string, text: string): Promise<void>;
  mkdir(path: string, options?: { readonly recursive?: boolean }): Promise<void>;
  rename(from: string, to: string): Promise<void>;
}
export type OpenMarvisFs = (allow: readonly string[]) => MarvisScopedFs;
export interface MarvisSessionStore {
  readonly file: string;
  load(): Promise<{ version: number; sessions: Record<string, string[]> }>;
  save(record: unknown): Promise<{ version: number; sessions: Record<string, string[]> }>;
  all(): Promise<Record<string, string[]>>;
  idsFor(sessionId: string): Promise<string[]>;
  add(
    sessionId: string,
    conversationId: string,
  ): Promise<{ version: number; sessions: Record<string, string[]> }>;
  forgetConversation(conversationId: string): Promise<{
    version: number;
    sessions: Record<string, string[]>;
  }>;
  forgetSession(
    sessionId: string,
  ): Promise<{ version: number; sessions: Record<string, string[]> }>;
}
export declare function createMarvisSessionStore(
  dataDir: string,
  openFs: OpenMarvisFs,
): MarvisSessionStore;
export declare function rememberConversation(
  dataDir: string,
  openFs: OpenMarvisFs,
  sessionId: string,
  conversationId: string,
): Promise<{ version: number; sessions: Record<string, string[]> }>;
export interface DeleteMarvisSessionsOptions {
  driver?: { deleteConversation?(id: string): Promise<unknown> };
  store?: MarvisSessionStore;
  dataDir?: string;
  openFs?: OpenMarvisFs;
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
