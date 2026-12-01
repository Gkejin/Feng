export declare const SMOKE_E2E: readonly string[];
export function e2eUnitOf(file: string): string;
export function selectE2e(
  changed: readonly string[],
  declarations: ReadonlyMap<string, readonly string[] | '全部'>,
): { all: boolean; specs: string[] };
export function needsFullUnit(changed: readonly string[]): boolean;
export function readDeclarations(root: string): {
  declarations: Map<string, string[] | '全部'>;
  problems: string[];
};
