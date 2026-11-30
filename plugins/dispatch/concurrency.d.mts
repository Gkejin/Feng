export declare const CONCURRENCY_KEYS: Readonly<Record<string, string>>;
export declare function concurrencyLimit(
  settings: unknown,
  memberId: string,
  fallback?: number,
): number;
export declare function countRunningSessions(sessions: unknown, memberId: string): number;
export declare function concurrencyMessage(label: string, limit: number): string;
export declare function clockText(at: number, now?: number): string;
export declare function restMessage(label: string, until: number, now?: number): string;
export declare function restBlockedMessage(label: string, until: number, now?: number): string;
export declare function describeChanges(diff: unknown): string[];
export declare function buildDualPlanOptions(options?: Record<string, unknown>): {
  readonly id: string;
  readonly label: string;
  readonly files: readonly string[];
  readonly estimateMinutes: number;
  readonly reversible: boolean;
  readonly confidence: string;
  readonly recommended: boolean;
}[];
