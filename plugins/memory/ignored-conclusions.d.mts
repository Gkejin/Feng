import type { RepeatedConclusion } from '@feng/contracts';

export declare const IGNORED_CONCLUSIONS_FILE: string;

export declare function parseIgnoredConclusions(text: string): string[];

interface IgnoredReadFs {
  readonly exists: (path: string) => Promise<boolean>;
  readonly readText: (path: string) => Promise<string>;
}

interface IgnoredWriteFs extends IgnoredReadFs {
  readonly mkdir: (path: string, options?: { readonly recursive?: boolean }) => Promise<void>;
  readonly writeTextAtomic: (path: string, text: string) => Promise<void>;
}

export declare function readIgnoredConclusions(
  fs: IgnoredReadFs,
  dataDir: string,
): Promise<string[]>;

export declare function ignoreConclusions(
  fs: IgnoredWriteFs,
  dataDir: string,
  ids: readonly (string | undefined)[] | string | undefined,
): Promise<string[]>;

export declare function filterIgnoredSuggestions(
  suggestions: readonly RepeatedConclusion[],
  ignoredIds: readonly (string | undefined)[],
): readonly RepeatedConclusion[];
