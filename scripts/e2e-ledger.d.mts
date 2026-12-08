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
export function mergeLedgerEntries(
  mine: Ledger,
  other: Ledger,
): { ledger: Ledger; merged: string[] };
export function pending(prints: ReadonlyMap<string, string>, ledger: Ledger): string[];
export function record(root: string, results: Record<string, LedgerEntry>): void;
export function resultsFromReport(report: unknown): Map<string, { failed: boolean; count: number }>;
export function summaryMarkdown(ledger: Ledger, prints: ReadonlyMap<string, string>): string;
export interface BasePipeEnsureOptions {
  dataRoot: string;
  repoRoot: string;
  env: Record<string, string | undefined>;
  timeoutMs: number;
  launch: () => { exitCode: number; kill(): void };
}
export function taskCenterToken(options: {
  dataRoot?: string;
  repoRoot?: string;
  env?: Record<string, string | undefined>;
  ensureBasePipeAddress: (
    options: BasePipeEnsureOptions,
  ) => Promise<{ address: { token: string } } | null>;
}): Promise<string>;
export interface TaskListTask {
  id: string;
  title: string;
  status: string;
  writeScope?: string[] | string;
}
export function listInFlightTasks(
  call: (
    name: string,
    args: Record<string, unknown>,
  ) => Promise<{ tasks?: unknown[]; nextCursor?: string | number }>,
): Promise<TaskListTask[]>;
export interface RepairCard {
  title: string;
  repoPath: string;
  writeScope: string[];
  verify: string;
  goal: string;
  steps: string[];
  pinnedMember: string;
  taskType: string;
  heavy: boolean;
  notes: string;
  stopWhen?: string;
}
export interface TaskClient {
  list(): Promise<Array<{ title: string; status: string }>>;
  publish(card: RepairCard): Promise<unknown>;
}
export function cardsToPublish(
  ledger: Ledger,
  declarations: ReadonlyMap<string, readonly string[] | '全部'>,
  root: string,
  existingTasks?: ReadonlyArray<{
    title?: string;
    status?: string;
    writeScope?: string[] | string;
  }>,
): RepairCard[];
export function runChuKa(options: {
  root: string;
  ledger: Ledger;
  declarations: ReadonlyMap<string, readonly string[] | '全部'>;
  client: TaskClient | null;
  listOnly?: boolean;
  log?: (message: string) => void;
}): Promise<{ cards: RepairCard[]; published: string[]; blocked: number }>;
