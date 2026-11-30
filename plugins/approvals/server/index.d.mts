export interface ApprovalsPluginContext {
  on(event: string, listener: (payload: Record<string, unknown>) => void): unknown;
  emit(event: string, payload: Record<string, unknown>): void;
  effect(callback: () => (() => void) | void, label?: string): unknown;
}

export default function apply(ctx: ApprovalsPluginContext): Promise<undefined>;
