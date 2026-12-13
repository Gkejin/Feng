/**
 * 体检报告落盘与读法的类型声明。运行时实现见 reports.mjs。
 */
import type { HealthReport } from './check.mjs';

/** 写报告、读报告用的受控文件口；基座 ScopedFs 的子集，测试可用内存实现。 */
export interface HealthReportFs {
  readText(path: string): Promise<string>;
  list(path: string): Promise<readonly string[]>;
  writeText?(path: string, text: string): Promise<void>;
  writeTextAtomic?(path: string, text: string): Promise<void>;
  exists?(path: string): Promise<boolean>;
  mkdir?(path: string, options?: { readonly recursive?: boolean }): Promise<void>;
  remove?(
    path: string,
    options?: { readonly recursive?: boolean; readonly force?: boolean },
  ): Promise<void>;
}

export interface SaveHealthReportInput {
  readonly fs: HealthReportFs | null;
  readonly dataDir: string | null;
  readonly report: HealthReport | Record<string, unknown>;
  /** 最多留几份，默认 KEEP_REPORT_COUNT。 */
  readonly keep?: number;
}

export interface SaveHealthReportResult {
  readonly saved: boolean;
  /** 写出的文件名；没写成为 null。 */
  readonly file: string | null;
  readonly path: string | null;
  /** 本次清掉的旧报告文件名。 */
  readonly removed: readonly string[];
  /** 没写成的原因。 */
  readonly reason: string | null;
}

export interface SavedReportProblem {
  readonly id: string;
  readonly label: string;
  readonly line: string;
  readonly fix: string | null;
}

export interface SavedHealthReportSummary {
  readonly file: string;
  readonly checkedAt: number;
  readonly checkedAtText: string;
  readonly durationMs: number;
  readonly summary: {
    readonly total: number;
    readonly ok: number;
    readonly problem: number;
    readonly unknown: number;
  };
  readonly problems: readonly SavedReportProblem[];
}

export interface ReadRecentReportsInput {
  readonly fs: HealthReportFs | null;
  readonly dataDir: string | null;
  readonly limit?: number;
}

export const REPORT_FILE_PREFIX: string;
export const REPORT_FILE_SUFFIX: string;
export const KEEP_REPORT_COUNT: number;
export const DEFAULT_RECENT_REPORT_LIMIT: number;
export const REDACTED: string;

export function reportFileName(checkedAt: number, duplicate?: number): string | null;
export function reportTimeOf(name: string): number | null;
export function formatTimeText(checkedAt: number): string;
export function redactText(value: string): string;
export function redactValue<T>(value: T): T;
export function reportDocument(report: unknown): Record<string, unknown>;
export function summarizeSavedReport(document: unknown, file: string): SavedHealthReportSummary;
export function saveHealthReport(input: SaveHealthReportInput): Promise<SaveHealthReportResult>;
export function readRecentReports(
  input: ReadRecentReportsInput,
): Promise<SavedHealthReportSummary[]>;
