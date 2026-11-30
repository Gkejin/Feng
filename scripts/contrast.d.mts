export function themeFile(packageId: string): string;
export interface ContrastPair {
  readonly fg: string;
  readonly bg: string;
  readonly min: number;
  readonly kind: string;
}
export interface ContrastRow extends ContrastPair {
  readonly ratio: number;
  readonly ok: boolean;
  readonly note?: string;
}
export const PAIRS: readonly ContrastPair[];
export function readTheme(
  cssText: string,
  theme?: 'light' | 'dark',
): Map<string, string | undefined>;
export function contrastRatio(left: string, right: string): number;
export function checkTheme(
  cssText: string,
  theme?: 'light' | 'dark',
): { rows: ContrastRow[]; failures: ContrastRow[] };
