/**
 * 体检插件入口的类型声明。运行时实现见 server/index.mjs。
 */
import type { HealthReport } from '../check.mjs';
import type { SavedHealthReportSummary } from '../reports.mjs';

export interface HealthPluginContext {
  readonly [name: string]: unknown;
  emit(event: string, payload: Record<string, unknown>): void;
  on(event: string, handler: (payload: Record<string, unknown>) => unknown): () => void;
  /** 基座服务口：没 inject 时直接取属性会抛，取不到再走 reflect.get；应用本体探针据此要设置快照。 */
  readonly reflect?: { get(name: string, required?: boolean): unknown };
}

export interface HealthService {
  runHealthCheck(overrides?: Record<string, unknown>): Promise<HealthReport>;
  /** 最近几次体检的报告摘要，按时间倒序；默认取 5 份。 */
  recentReports(limit?: number): Promise<SavedHealthReportSummary[]>;
}

export interface HealthPluginResources {
  provide(name: string, value: HealthService): { dispose(): void };
  /** 插件自己的数据目录（基座下发，如 数据/设置/插件数据/health）；体检报告写在这里。 */
  readonly dataDir?: string;
}

/** 预热用的只读文件接口，由基座受控 fs 提供。 */
export interface HealthPrewarmFs {
  list(path: string): Promise<readonly string[]>;
  exists(path: string): Promise<boolean>;
}

/** 预热结果：目录清单给 Marvis 版本比较，文件缓存给 PATH 解析。 */
export interface HealthPrewarmResult {
  readonly cache: ReadonlyMap<string, readonly string[]>;
  readonly fileCache: ReadonlyMap<string, boolean>;
}

/** 预热要探的命令：传入的这批成员在体检表里的命令，外加 Git。 */
/** 没装上的插件体检行：按基座状态服务里的编号、原因、时间生成。 */
export function failedPluginRows(status: unknown): readonly {
  readonly id: string;
  readonly label: string;
  readonly reason: string;
  readonly at: number;
}[];
export function pluginStatusRows(status: unknown): readonly Record<string, unknown>[];

export function prewarmCommands(members?: readonly { readonly id: string }[]): readonly string[];
export function prewarmInstallDirectories(
  fs: HealthPrewarmFs | null,
  env: Record<string, string | undefined>,
  members?: readonly { readonly id: string }[],
): Promise<HealthPrewarmResult>;

export default function apply(
  ctx: HealthPluginContext,
  resources: HealthPluginResources,
): () => void;
