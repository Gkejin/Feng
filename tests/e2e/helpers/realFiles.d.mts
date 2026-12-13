export const REAL_DISPATCH_CONFIG: string;
export const GUARDED_REAL_FILES: readonly string[];
export function fingerprintRealFiles(files?: readonly string[]): Record<string, string>;
export function changedRealFiles(before: Readonly<Record<string, string>>): string[];
export function realFilesChangedMessage(files: readonly string[]): string;
