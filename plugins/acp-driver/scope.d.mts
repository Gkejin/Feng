import type { PermissionTier, ScopeVerdict } from '@feng/contracts';

export interface DriverScope {
  tier: PermissionTier;
  workspaces: string[];
}

export function scopeFromPayload(payload: unknown): DriverScope | null;
export function scopeNeedsAskMode(scope: DriverScope | null): boolean;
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
