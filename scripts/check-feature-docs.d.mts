/** 功能文件所在目录。 */
export declare const FEATURE_DIR: string;
/** 一条功能，带上所属单元。 */
export interface FeatureEntry {
  readonly 功能: string;
  readonly 入口: string;
  readonly 端到端: readonly string[];
  readonly 手测: readonly string[];
  readonly 为什么?: string;
  readonly 单元: string;
}
/** 根以外的 README。 */
export declare function strayReadmes(root: string): string[];
/** 全部单元。 */
export declare function listUnits(
  root: string,
): { name: string; location: string; plugin: boolean }[];
/** 全部功能文件：文件名 → 内容（坏 JSON 为 null）。 */
export declare function readFeatureFiles(root: string): Map<string, unknown>;
/** 全部功能条目摊平。 */
export declare function readAllFeatures(root: string): FeatureEntry[];
/** 功能文件和单元对不上、条目缺字段。 */
export declare function featureProblems(root: string): string[];
/** 没挂到任何功能上的端到端。 */
export declare function unlistedSpecs(root: string): string[];
/** 根 README 缺两节。 */
export declare function rootReadmeProblems(root: string): string[];
/** 以上全部。 */
export declare function allProblems(root: string): string[];
