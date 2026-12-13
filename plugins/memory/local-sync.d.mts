/** 本机同步辅助模块的最小声明，供插件边界检查与测试类型解析使用。 */
export interface LocalSyncClient {
  readonly id: string;
  readonly label: string;
  readonly installed: boolean;
  readonly selected: boolean;
  readonly path: string;
  error?: string;
  hint?: string;
}
export function detectClients(
  ctx: unknown,
  settings: Readonly<Record<string, unknown>>,
): Promise<LocalSyncClient[]>;
export function disabledSync(directory?: string): {
  enabled: false;
  status: 'disabled';
  path: string;
};
export function buildSyncContent(blocks: readonly Record<string, unknown>[]): string;
export function syncMemory(
  ctx: unknown,
  store: unknown,
  settings: Readonly<Record<string, unknown>>,
): Promise<Record<string, unknown>>;
