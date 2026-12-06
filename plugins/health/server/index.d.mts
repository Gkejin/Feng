/**
 * 体检插件入口的类型声明。运行时实现见 server/index.mjs。
 */
import type { HealthReport } from '../check.mjs';

export interface HealthPluginContext {
  readonly [name: string]: unknown;
  emit(event: string, payload: Record<string, unknown>): void;
  on(event: string, handler: (payload: Record<string, unknown>) => unknown): () => void;
  /** 基座服务口：没 inject 时直接取属性会抛，取不到再走 reflect.get；应用本体探针据此要设置快照。 */
  readonly reflect?: { get(name: string, required?: boolean): unknown };
}

export interface HealthService {
  runHealthCheck(overrides?: Record<string, unknown>): Promise<HealthReport>;
}

export interface HealthPluginResources {
  provide(name: string, value: HealthService): { dispose(): void };
}

export default function apply(
  ctx: HealthPluginContext,
  resources: HealthPluginResources,
): () => void;
