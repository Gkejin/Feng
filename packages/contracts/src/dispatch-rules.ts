/** 派活规则插件：命令、状态快照与规则存档服务契约。 */

export const DISPATCH_RULES_COMMAND_EVENT = 'dispatch-rules/command';
export const DISPATCH_RULES_STATE_EVENT = 'dispatch-rules/state';
export const DISPATCH_RULES_SERVICE = 'dispatch-rules:service';
export const DISPATCH_RULES_STORE_SERVICE = 'dispatch-rules:store';

export type DispatchRulesOp = 'get' | 'set' | 'plan' | 'preflight';

export interface DispatchRulesSkipped {
  readonly id: string;
  readonly reason: string;
}

export interface DispatchRulesCommandPayload {
  readonly op: DispatchRulesOp;
  readonly data?: unknown;
  readonly request?: unknown;
  readonly running?: unknown;
}

export interface DispatchRulesStateEvent {
  readonly type: typeof DISPATCH_RULES_STATE_EVENT;
  readonly pluginId: string;
  readonly state: {
    readonly op: string;
    readonly rules?: Record<string, unknown>;
    readonly plan?: Record<string, unknown>;
    readonly preflight?: Record<string, unknown>;
    readonly skipped?: readonly DispatchRulesSkipped[];
    readonly reasons?: readonly string[];
    readonly error?: string;
  };
}

export interface DispatchRulesRecord {
  readonly version: number;
  readonly data: unknown;
}

export interface DispatchRulesStore {
  get(): DispatchRulesRecord | null;
  set(record: DispatchRulesRecord): void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

function isSkipped(value: unknown): value is DispatchRulesSkipped {
  return isRecord(value) && isNonEmptyString(value['id']) && isNonEmptyString(value['reason']);
}

function isStringArray(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

export function parseDispatchRulesStateEvent(value: unknown): DispatchRulesStateEvent | null {
  if (
    !isRecord(value) ||
    value['type'] !== DISPATCH_RULES_STATE_EVENT ||
    !isNonEmptyString(value['pluginId'])
  ) {
    return null;
  }
  const state = value['state'];
  if (!isRecord(state) || !isNonEmptyString(state['op'])) {
    return null;
  }
  const { rules, plan, preflight, skipped, reasons, error } = state;
  if (rules !== undefined && !isRecord(rules)) {
    return null;
  }
  if (plan !== undefined && !isRecord(plan)) {
    return null;
  }
  if (preflight !== undefined && !isRecord(preflight)) {
    return null;
  }
  if (skipped !== undefined && (!Array.isArray(skipped) || !skipped.every(isSkipped))) {
    return null;
  }
  if (reasons !== undefined && !isStringArray(reasons)) {
    return null;
  }
  if (error !== undefined && typeof error !== 'string') {
    return null;
  }
  return {
    type: DISPATCH_RULES_STATE_EVENT,
    pluginId: value['pluginId'],
    state: {
      op: state['op'],
      ...(isRecord(rules) ? { rules } : {}),
      ...(isRecord(plan) ? { plan } : {}),
      ...(isRecord(preflight) ? { preflight } : {}),
      ...(Array.isArray(skipped) && skipped.every(isSkipped) ? { skipped } : {}),
      ...(isStringArray(reasons) ? { reasons } : {}),
      ...(typeof error === 'string' ? { error } : {}),
    },
  };
}

export function parseDispatchRulesCommandPayload(
  value: unknown,
): DispatchRulesCommandPayload | null {
  if (!isRecord(value)) {
    return null;
  }
  const op = value['op'];
  if (op !== 'get' && op !== 'set' && op !== 'plan' && op !== 'preflight') {
    return null;
  }
  return {
    op,
    ...(value['data'] !== undefined ? { data: value['data'] } : {}),
    ...(value['request'] !== undefined ? { request: value['request'] } : {}),
    ...(value['running'] !== undefined ? { running: value['running'] } : {}),
  };
}
