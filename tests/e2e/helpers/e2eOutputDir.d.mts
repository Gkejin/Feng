export declare const OUTPUT_ROOT_REL: string;
export declare const OUTPUT_DIR_MARKER: string;
export declare const STALE_OUTPUT_MS: number;
export declare function outputRootOf(root: string): string;
export declare function e2eOutputDir(root: string, pid?: number, now?: Date): string;
export declare function isRunDir(root: string, path: string): boolean;
export declare function staleOutputDirs(root: string, now?: number): string[];
export declare function sweepStaleOutputDirs(root: string, now?: number): string[];
export declare function outputDirFromLog(text: string): string;
