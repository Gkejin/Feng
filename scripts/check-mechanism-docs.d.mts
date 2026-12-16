export interface MechanismEntry {
  file: string;
  title: string;
  codePaths: string[];
  commit: string | null;
}
export declare function parseEntry(text: string, file?: string): MechanismEntry;
export declare function collectEntries(root?: string): MechanismEntry[];
export declare function staleWarnings(
  entries: readonly MechanismEntry[],
  gitLogFn: (entry: MechanismEntry) => string | null,
): string[];
export declare function stagedWarnings(
  entries: readonly MechanismEntry[],
  stagedFiles: readonly string[],
): string[];
