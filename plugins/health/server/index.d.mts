/**
 * 体检插件入口的类型声明。运行时实现见 server/index.mjs。
 */
import type { HealthReport } from '../check.mjs';

export interface HealthPluginContext {
  readonly [name: string]: unknown;
  emit(event: string, payload: Record<string, unknown>): void;
  on(event: string, handler: (payload: Record<string, unknown>) => unknown): () => void;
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
