export declare const OUTPUT_ROOT_REL: string;
export declare const OUTPUT_DIR_MARKER: string;
export declare const KEEP_OUTPUT_SINCE_ENV: string;
export declare function outputRootOf(root: string): string;
export declare function e2eOutputDir(root: string, pid?: number, now?: Date): string;
export declare function isRunDir(root: string, path: string): boolean;
export declare function staleOutputDirs(root: string, since?: number, keep?: string): string[];
export declare function keepOutputSince(
  env?: Record<string, string | undefined>,
  now?: number,
): number;
export declare function sweepStaleOutputDirs(root: string, since?: number, keep?: string): string[];
export declare function outputDirFromLog(text: string): string;
