export interface LedgerEntry {
  result: '过' | '没过';
  fingerprint?: string;
  ownFingerprint?: string;
  coreFingerprint?: string;
  at?: string;
  commit?: string;
}
export interface SplitFingerprints {
  own: Map<string, string>;
  core: string;
  smoke: string[];
}
export interface ManualEntry {
  说明: string;
  覆盖: string[];
  /** 旧账本里的合并指纹，只有这一份的条目照旧当要重测。 */
  fingerprint?: string;
  ownFingerprint?: string;
  coreFingerprint?: string;
  结果: '过' | '没过';
  证据?: string;
  at?: string;
  commit?: string;
}
export interface Ledger {
  specs: Record<string, LedgerEntry>;
  manual?: Record<string, ManualEntry>;
}
export interface Feature {
  功能: string;
  入口: string;
  端到端?: string[];
  手测?: string[];
  单元?: string;
  /** 用户用过点头的日期。 */
  认可?: string;
}
export interface Coverage {
  状态: '过且代码没变' | '要重测' | '没过' | '没测过';
  测试情况: string;
  要不要重测: '是' | '否';
  条数: number;
}
export interface QueryRow {
  类型: '端到端' | '手测' | '功能';
  名称: string;
  状态: string;
  依据: string;
}
export interface LedgerLockOptions {
  now?: () => number;
  timeoutMs?: number;
  sleep?: (ms: number) => void;
}
export function withLock<T>(root: string, fn: () => T, options?: LedgerLockOptions): T;
export function fileHashes(root?: string): Map<string, string>;
export interface CommittedDeclarations {
  declarations: Map<string, string[] | '全部'>;
  problems: string[];
  skipped: string[];
}
export function readCommittedDeclarations(root?: string): CommittedDeclarations;
export function outputDirOf(dir: string, pid?: number): string;
export function outputDirFromLog(text: string): string;
export function copyResultDir(root: string): string;
export function stashCopyResult(
  root: string,
  results: Record<string, LedgerEntry>,
  head: string,
  index: number,
  now?: number,
): string;
export function mergeIntoMain(
  root: string,
  other: Ledger,
  log?: (message: string) => void,
): { merged: string[] };
export function restoreCopyResult(
  root: string,
  path: string,
  log?: (message: string) => void,
): { merged: string[] };
export function fingerprints(
  hashes: ReadonlyMap<string, string>,
  declarations: ReadonlyMap<string, readonly string[] | '全部'>,
): Map<string, string>;
export function splitFingerprints(
  hashes: ReadonlyMap<string, string>,
  declarations: ReadonlyMap<string, readonly string[] | '全部'>,
): SplitFingerprints;
export function smokePassed(split: SplitFingerprints, ledger: Ledger): boolean;
export function readLedger(root?: string): Ledger;
export function readFeatures(root?: string): Feature[];
export function manualFingerprints(
  hashes: ReadonlyMap<string, string>,
  manual: Readonly<Record<string, { 覆盖?: readonly string[] }>> | undefined,
): SplitFingerprints;
export function pendingManual(
  prints: SplitFingerprints,
  ledger: Ledger,
  options?: { smokePassed?: boolean },
): string[];
export function recordManual(root: string, id: string, entry: ManualEntry): void;
export function stateOf(
  result: string | undefined,
  fingerprint: string | undefined,
  current: string | undefined,
): '过且代码没变' | '要重测' | '没过' | '没测过';
export function featureCoverage(
  feature: Feature,
  prints: SplitFingerprints,
  manualPrints: SplitFingerprints,
  ledger: Ledger,
  smokePassed?: boolean,
): Coverage;
export function queryLedger(options: {
  keyword: string;
  prints: SplitFingerprints;
  manualPrints: SplitFingerprints;
  ledger: Ledger;
  declarations: ReadonlyMap<string, readonly string[] | '全部'>;
  features: readonly Feature[];
}): QueryRow[];
export function mergeLedgerEntries(
  mine: Ledger,
  other: Ledger,
): { ledger: Ledger; merged: string[] };
export function pending(
  split: SplitFingerprints,
  ledger: Ledger,
  options?: { all?: boolean; smokePassed?: boolean },
): string[];
/** 回真写进去的套名；onlyNewer 为真时只写本机没有、或本机 at 早于这条的（云端并入用）。 */
export function record(
  root: string,
  results: Record<string, LedgerEntry>,
  options?: { onlyNewer?: boolean },
): string[];
/** 直接跑 Playwright 时逐条 reporter 收尾记账：指纹按 HEAD 算，回记下的条目。 */
export function recordDirectRun(
  root: string,
  jsonlText: string,
  options?: {
    prints?: SplitFingerprints;
    at?: string;
    commit?: string;
    summary?: boolean;
  },
): Record<string, LedgerEntry & { 来源: string }>;
export function jsonReportEnv(reportPath: string): Record<string, string>;
export function ledgerJsonlPath(reportPath: string): string;
export function ledgerReporterEnv(reportPath: string): Record<string, string>;
export interface ResultByFile {
  failed: boolean;
  count: number;
  /** 逐条结果条数不够计划数：没跑完，不记过、要重跑。 */
  incomplete?: boolean;
}
export function resultsFromJsonl(text: string): Map<string, ResultByFile>;
export function mergeResults(
  jsonl: ReadonlyMap<string, ResultByFile>,
  report: ReadonlyMap<string, ResultByFile>,
): Map<string, ResultByFile>;
export function playwrightArgs(specs: readonly string[]): string[];
export function clearReports(reportPath: string): void;
export function resultsFromReport(report: unknown): Map<string, { failed: boolean; count: number }>;
export function summaryMarkdown(
  ledger: Ledger,
  prints: SplitFingerprints,
  options?: {
    manualPrints?: SplitFingerprints;
    features?: readonly Feature[];
    commit?: string;
    generatedAt?: string;
    smokePassed?: boolean;
  },
): string;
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
export interface CopyRunOptions {
  readonly root?: string;
  readonly dir?: string;
  readonly commit?: string;
  readonly names?: readonly string[];
  readonly groupSize?: number;
  readonly deps: {
    git(args: string[], cwd: string): string;
    install(dir: string): void;
    build(dir: string): void;
    mergeIntoMain?(
      root: string,
      other: Ledger,
      log?: (message: string) => void,
    ): { merged: string[] };
    env?: Record<string, string | undefined>;
    runTests(options: {
      dir: string;
      specs: string[];
      reportPath: string;
      workers: string;
    }): number | { status: number; tail?: string };
    log?(message: string): void;
    now?(): number;
  };
}
export interface CopyRunResult {
  readonly dir: string;
  readonly commit: string;
  readonly created: boolean;
  readonly switched: boolean;
  readonly picked: string[];
  readonly groups: number;
  readonly recorded: string[];
  readonly failed: string[];
  readonly exitCode: number;
  readonly elapsedMs: number;
}
export function runCopy(options?: CopyRunOptions): Promise<CopyRunResult>;
export interface E2eGroupOptions {
  readonly deps: {
    readonly env?: Record<string, string | undefined>;
    runTests(options: {
      dir: string;
      specs: string[];
      reportPath: string;
      workers: string;
    }): number | { status: number; tail?: string };
  };
  readonly dir: string;
  readonly specs: string[];
  readonly reportPath: string;
  readonly label: string;
  readonly log?: (message: string) => void;
}
export interface E2eGroupResult {
  readonly status: number;
  readonly tail: string;
  readonly report: string;
  readonly byFile: Map<string, ResultByFile>;
  /** 结果从哪来的：'逐条'（JSONL，优先）/'JSON'（报告）/''（两处都没有）。 */
  readonly source: string;
  readonly retried: boolean;
  readonly workersSeen: string[];
  readonly crashedSpecs?: string[];
  readonly missingAfterRetry?: string[];
}
export function runE2eGroup(options: E2eGroupOptions): E2eGroupResult;
export function runChuKa(options: {
  root: string;
  ledger: Ledger;
  declarations: ReadonlyMap<string, readonly string[] | '全部'>;
  client: TaskClient | null;
  listOnly?: boolean;
  log?: (message: string) => void;
}): Promise<{ cards: RepairCard[]; published: string[]; blocked: number }>;

/** 云端逐条结果 → 账本条目（按那次提交的指纹）。 */
export function cloudResults(input: {
  jsonlTexts: readonly string[];
  prints: SplitFingerprints;
  headSha: string;
  at: string;
}): Record<string, LedgerEntry & { 来源: string }>;
/** 下载最近一次云端全量检查的逐条结果并进账本；返回记了几套。 */
export function mergeCloudRun(root: string, runId?: string, log?: (line: string) => void): number;
/** 界面写在 apps/ui 里的单元 → 那些界面路径（前缀）。 */
export const UNIT_UI_PATHS: Readonly<Record<string, readonly string[]>>;
/** 这条功能在这期间改到了没有：单元目录、写在 apps/ui 里的界面、挂着的端到端文件任一改了都算。 */
export function featureTouched(feature: Feature, touched: readonly string[]): boolean;
/** 这版要在界面上手测的功能。 */
export function manualChecklist(input: {
  features: readonly Feature[];
  ledger: Ledger;
  prints: SplitFingerprints;
  manualPrints: SplitFingerprints;
  smokeOk: boolean;
  touched: readonly string[] | null;
}): { 功能: string; 入口: string; 单元: string; 手测: string[]; 档: FeatureTier }[];
export type FeatureTier = '没测过或要重测' | '自动过' | '真机过' | '你认可';
export const FEATURE_TIERS: readonly FeatureTier[];
export function featureTier(
  feature: Feature,
  prints: SplitFingerprints,
  manualPrints: SplitFingerprints,
  ledger: Ledger,
  smokeOk?: boolean,
): FeatureTier;
