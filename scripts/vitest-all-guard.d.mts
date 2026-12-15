export declare const ALL_UNITS_ENV: string;
export declare const ALL_UNITS_HINT: string;
export declare function runsAllUnits(
  args: readonly string[],
  options?: { interactive?: boolean },
): boolean;
export declare function assertUnitFilter(options?: {
  argv?: readonly string[];
  env?: Record<string, string | undefined>;
  interactive?: boolean;
}): void;
