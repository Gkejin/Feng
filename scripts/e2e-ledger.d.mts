export interface LedgerEntry {
  result: '过' | '没过';
  fingerprint?: string;
  at?: string;
  commit?: string;
}
export interface Ledger {
  specs: Record<string, LedgerEntry>;
}
export function fileHashes(root?: string): Map<string, string>;
export function fingerprints(
  hashes: ReadonlyMap<string, string>,
  declarations: ReadonlyMap<string, readonly string[] | '全部'>,
): Map<string, string>;
export function readLedger(root?: string): Ledger;
export function pending(prints: ReadonlyMap<string, string>, ledger: Ledger): string[];
export function record(root: string, results: Record<string, LedgerEntry>): void;
export function resultsFromReport(report: unknown): Map<string, { failed: boolean; count: number }>;
export function summaryMarkdown(ledger: Ledger, prints: ReadonlyMap<string, string>): string;
