import type { RepeatedConclusion } from '@feng/contracts';

export interface SessionReviewIssue {
  readonly code: string;
  readonly severity: 'error' | 'warning' | 'info';
  readonly message: string;
  readonly sessionId?: string;
}

export interface SessionReviewReport {
  readonly checkedAt: number;
  readonly sessionsScanned: number;
  /** 这次回看了几天、几个会话说过算反复。 */
  readonly lookbackDays: number;
  readonly repeatMinCount: number;
  readonly issues: readonly SessionReviewIssue[];
  readonly suggestions: readonly RepeatedConclusion[];
}

export interface SessionReviewOptions {
  readonly lookbackDays?: number;
  readonly repeatMinCount?: number;
}

export declare function reviewOptionsFrom(settingsValues: unknown): {
  readonly lookbackDays: number;
  readonly repeatMinCount: number;
};

export declare function msUntilHour(hour: number, now?: number): number;

export declare const REVIEW_FILE_LIMIT: number;

export declare function pickRecentSessionFiles(
  entries: readonly { readonly name: string; readonly modifiedAt: number }[],
  now: number,
  lookbackDays: number,
  limit?: number,
): string[];

export declare function reviewSessions(
  sessions: readonly { readonly id: string; readonly text: string }[],
  now?: number,
  options?: SessionReviewOptions,
): SessionReviewReport;

/** 这句话里有没有自己报的「状态：没做完」；代码块和「」引号里的引文不算。 */
export function reportsUnfinished(answer: string): boolean;
