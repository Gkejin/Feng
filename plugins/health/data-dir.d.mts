/** 数据目录探针的类型声明。运行时实现见 data-dir.mjs。 */
import type { DataDirProbeResult } from './check.mjs';

export interface DataDirProbeFs {
  readonly writeText: (path: string, text: string) => Promise<void>;
  readonly readText: (path: string) => Promise<string>;
  readonly remove?: (
    path: string,
    options?: { readonly recursive?: boolean; readonly force?: boolean },
  ) => Promise<void>;
}

export interface DataDirProbeContext {
  readonly fs?: () => DataDirProbeFs | null;
}

export interface DataDirProbeResources {
  readonly dataDir?: string;
}

export function createDataDirProbe(
  ctx: DataDirProbeContext,
  resources: DataDirProbeResources,
): () => Promise<DataDirProbeResult>;
