import type { PermissionTier } from '@feng/contracts';
import type { GroupState, SessionRecord } from './state.d.mts';

export interface SessionScope {
  /** 会话自己定的档；'' 是跟设置里的默认档。 */
  permissionTier: PermissionTier | '';
  workspaces: string[];
}

export function sessionScopeOf(session: Partial<SessionRecord> | null | undefined): SessionScope;
/** 侧边会话照抄原会话的档和文件夹（共用工作区）。 */
export function shareSessionScope<T extends Partial<SessionRecord>>(
  fork: T,
  source: Partial<SessionRecord> | null | undefined,
): T;
export function setSessionPermission(
  state: GroupState,
  sessionId: string,
  tier: PermissionTier | '' | null | undefined,
  now?: number,
): SessionRecord | null;
export function setSessionWorkspaces(
  state: GroupState,
  sessionId: string,
  workspaces: unknown,
  now?: number,
): { session: SessionRecord; changed: boolean; restart: string[] } | null;
export function scopePayloadFor(
  session: Partial<SessionRecord> | null | undefined,
  settingValues: Record<string, unknown> | null | undefined,
): { permissionTier: PermissionTier; workspaces: string[]; cwd?: string; planLocked?: true };
export function scopeView(
  session: Partial<SessionRecord> | null | undefined,
  settingValues: Record<string, unknown> | null | undefined,
): {
  permissionTier: PermissionTier | '';
  effectiveTier: PermissionTier;
  tierSource: 'session' | 'default';
  workspaces: string[];
};
export function scopeEntries(state: GroupState): [string, SessionScope][];
export function restoreScope(
  session: Partial<SessionRecord> | null | undefined,
  payload: unknown,
): void;
