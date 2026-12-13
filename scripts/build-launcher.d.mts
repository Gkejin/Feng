export declare const LAUNCHER_SOURCE: string;
export declare const LAUNCHER_ICON: string;
export declare const DEFAULT_LAUNCHER_OUT: string;
export declare const LAUNCHER_MAX_BYTES: number;
export declare function findCsc(env?: NodeJS.ProcessEnv): string | null;
export declare function fileVersionOf(version: string): string;
export declare function compileCSharp(options: {
  readonly sources: readonly string[];
  readonly out: string;
  readonly target?: 'winexe' | 'exe';
  readonly icon?: string;
  readonly references?: readonly string[];
  readonly csc?: string | null;
}): string;
export declare function buildLauncher(options?: {
  readonly out?: string;
  readonly version?: string;
  readonly csc?: string | null;
}): { readonly out: string; readonly size: number; readonly version: string };
