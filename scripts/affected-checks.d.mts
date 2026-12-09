export declare const SMOKE_E2E: readonly string[];

export interface SelectOptions {
  root?: string;
  exists?: (file: string) => boolean;
}

export interface TestBuildCheckPlan {
  eslintFiles: string[];
  prettierFiles: string[];
  tsconfigs: string[];
  unitTargets: string[];
  e2eSpecs: string[];
  /** 改到泄漏检查装卸的插件后端、插件宿主或检查脚本时为真，测试版出包加跑 verify-leak。 */
  leakCheck: boolean;
}

export type TestBuildUnitCommand =
  | { mode: 'skip' }
  | { mode: 'changed'; command: 'vitest'; args: string[] }
  | { mode: 'related'; command: 'vitest'; files: string[] };

export function e2eUnitOf(file: string): string;
export function selectE2e(
  changed: readonly string[],
  declarations: ReadonlyMap<string, readonly string[] | '全部'>,
): { all: boolean; specs: string[] };
export function needsFullUnit(changed: readonly string[]): boolean;
export function selectEslintFiles(changed: readonly string[], options?: SelectOptions): string[];
export function selectPrettierFiles(changed: readonly string[], options?: SelectOptions): string[];
export function selectTsconfigs(changed: readonly string[], options?: SelectOptions): string[];
export function selectUnitTargets(changed: readonly string[], options?: SelectOptions): string[];
export function selectTestBuildE2e(changed: readonly string[]): string[];
export function needsLeakCheck(changed: readonly string[]): boolean;
export function planTestBuildChecks(
  changed: readonly string[],
  options?: SelectOptions,
): TestBuildCheckPlan;
export function planTestBuildUnitCommand(
  base: string | null,
  unitTargets: readonly string[],
): TestBuildUnitCommand;
export function readDeclarations(root: string): {
  declarations: Map<string, string[] | '全部'>;
  problems: string[];
};
