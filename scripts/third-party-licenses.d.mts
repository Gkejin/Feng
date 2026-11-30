/** 第三方许可证清单：从依赖树生成、比对 THIRD_PARTY_LICENSES.md，拦限制性许可。 */
export const MANIFEST_PATH: string;
export function isRestrictive(license: string): boolean;
export function normalizeEntries(raw: unknown): unknown[];
export function buildMarkdown(entries: readonly unknown[]): string;
export function extractSnapshot(markdown: string): unknown;
export function diffEntries(
  oldEntries: readonly unknown[],
  newEntries: readonly unknown[],
): unknown;
export function checkManifest(input: {
  readonly currentEntries: readonly unknown[];
  readonly manifestText: string;
}): unknown;
export function run(argv?: readonly string[], deps?: Record<string, unknown>): number;
