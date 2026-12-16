import type { PermissionTier, ScopeVerdict } from '@feng/contracts';

export interface DriverScope {
  tier: PermissionTier;
  workspaces: string[];
  /** 计划模式计划还没批：写和执行直接拒。 */
  planLocked?: true;
}

export function scopeFromPayload(payload: unknown): DriverScope | null;
export function scopeNeedsAskMode(scope: DriverScope | null): boolean;
export function scopeForRequest(
  scope: DriverScope | null | undefined,
  readOnly: boolean,
): DriverScope | null;
export function scopeDenyText(verdict: ScopeVerdict | null | undefined): string;
export function scopeVerdictFor(
  scope: DriverScope | null | undefined,
  kind: string,
  paths: readonly string[],
  cwd: string,
): ScopeVerdict | null;
export function scopeCardFields(
  scope: DriverScope | null,
  verdict: ScopeVerdict | null,
): { scopeReason?: string; permissionTier?: PermissionTier; scopeNote?: string };
