export declare function nextRuns(
  pattern: string,
  options: {
    timezone: string;
    from: Date;
    count: number;
  },
): string[];

export declare function missedRuns(
  pattern: string,
  options: {
    timezone: string;
    lastRun: Date;
    now: Date;
    policy: 'skip' | 'latest';
  },
): string[];
