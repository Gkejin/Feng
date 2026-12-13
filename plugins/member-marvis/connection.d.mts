export declare const MARVIS_CDP_URL: 'http://127.0.0.1:9222';
export declare const MARVIS_SILENT_ARGS: readonly string[];
export declare const USER_MARVIS_MESSAGE: 'Marvis 已经开着但没带调试端口，先关掉它，再让我来启动';
export declare function findMarvisExe(
  explicitPath?: string | null,
  installDir?: string | null,
  fs?: {
    list(path: string): Promise<string[]>;
    exists(path: string): Promise<boolean>;
  } | null,
): Promise<string | null>;
export interface MarvisConnectionOptions {
  portUp?: boolean;
  hasProcess?: boolean;
  launch?: (args: readonly string[]) => unknown | Promise<unknown>;
  waitForPort?: () => boolean | Promise<boolean>;
  args?: readonly string[];
}
export interface MarvisConnectionResult {
  action: 'reuse' | 'launched';
  launched: boolean;
}
export declare function resolveMarvisConnection(
  options?: MarvisConnectionOptions,
): Promise<MarvisConnectionResult>;
