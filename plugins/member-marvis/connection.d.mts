export declare const MARVIS_CDP_URL: 'http://127.0.0.1:9222';
export declare const MARVIS_SILENT_ARGS: readonly string[];
export declare const USER_MARVIS_MESSAGE: 'Marvis 开着但没带调试端口，请退出 Marvis 后再用风打开';
export type MarvisPortState = 'marvis' | 'occupied' | 'down';
export declare const MARVIS_PORT_STATE: Readonly<{
  marvis: 'marvis';
  occupied: 'occupied';
  down: 'down';
}>;
export declare const MARVIS_PORT_OCCUPIED_CODE: 'marvis_port_occupied';
export declare const MARVIS_PORT_DOWN_CODE: 'marvis_port_down';
export declare const MARVIS_PORT_OCCUPIED_MESSAGE: string;
export declare const MARVIS_PORT_DOWN_MESSAGE: string;
export declare function marvisPortWaitNotice(totalMs: number): string;
export declare function marvisPortError(code: string, message: string): Error & { code: string };
export declare function isMarvisVersionInfo(info: unknown): boolean;
export declare function probeMarvisPort(
  fetchImpl: (url: string) => Promise<{ ok: boolean; json?: () => Promise<unknown> }>,
  baseUrl?: string,
): Promise<{ state: MarvisPortState; browser: string }>;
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
  portState?: MarvisPortState;
  hasProcess?: boolean;
  launch?: (args: readonly string[]) => unknown | Promise<unknown>;
  waitForPort?: () => boolean | MarvisPortState | Promise<boolean | MarvisPortState>;
  args?: readonly string[];
}
export interface MarvisConnectionResult {
  action: 'reuse' | 'launched';
  launched: boolean;
}
export declare function resolveMarvisConnection(
  options?: MarvisConnectionOptions,
): Promise<MarvisConnectionResult>;
