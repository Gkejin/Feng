/** 运行期才用到、静态追不到的随包资源清单。 */
export declare const RUNTIME_RESOURCES: readonly string[];
export declare function normalizePackagedPath(path: string): string;
export declare function importSpecifiers(source: string): string[];
export declare function resolveRelativeImport(
  fromFile: string,
  specifier: string,
  sources: Readonly<Record<string, string>>,
): string | null;
export declare function findMissingPluginFiles(
  entries: readonly string[],
  sources: Readonly<Record<string, string>>,
  packagedFiles: readonly string[],
): string[];
export declare function bundleUrlReferences(
  source: string,
): Array<{ specifier: string; afterEnvVar: boolean }>;
export declare function findMissingBundleResources(
  bundleSources: Readonly<Record<string, string>>,
  packagedFiles: readonly string[],
): string[];
