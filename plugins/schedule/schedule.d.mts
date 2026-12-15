/** 时区写这个值表示按本机时区算。 */
export declare const LOCAL_TIMEZONE: 'local';
/** 本机现在的时区名；取不到按 UTC。 */
export declare function machineTimezone(): string;
/** 'local' 换成本机现在的时区，其余原样返回。 */
export declare function resolveTimezone(timezone: string): string;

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
