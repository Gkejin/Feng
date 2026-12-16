/**
 * 输入框底栏的权限档、模式和输入框下方的工作区：此刻显示什么、选了交给谁。纯逻辑，界面照着画（走查 19、20、97）。
 * - 会话还没发第一句（sessionId 空串）时读 pendingScope，选了也记在那里，发第一句时群插件一起交给后端。
 * - 名字、说明、上限都取 @feng/contracts 里的那一份，不在这里另写。
 */
import {
  CHAT_MODE_DESCRIPTIONS,
  CHAT_MODE_LABELS,
  CHAT_MODES,
  DEFAULT_GOAL_MAX_ROUNDS,
  DEFAULT_PERMISSION_TIER_SETTING_KEY,
  GOAL_MAX_ROUNDS_LIMIT,
  GOAL_MAX_ROUNDS_SETTING_KEY,
  GOAL_OBJECTIVE_LIMIT,
  isPermissionTier,
  MAX_SESSION_WORKSPACES,
  normalizeChatMode,
  normalizeGoalMaxRounds,
  normalizeScopePath,
  PERMISSION_TIER_DESCRIPTIONS,
  PERMISSION_TIER_LABELS,
  PERMISSION_TIERS,
  resolveSessionTier,
  type ChatMode,
  type PermissionTier,
} from '@feng/contracts';
import type { PendingSessionScope, SessionGoalView, SessionView, WorkspaceService } from '@host';

export {
  CHAT_MODE_DESCRIPTIONS,
  CHAT_MODE_LABELS,
  CHAT_MODES,
  GOAL_MAX_ROUNDS_LIMIT,
  GOAL_OBJECTIVE_LIMIT,
  MAX_SESSION_WORKSPACES,
  PERMISSION_TIER_DESCRIPTIONS,
  PERMISSION_TIER_LABELS,
  PERMISSION_TIERS,
  type ChatMode,
  type PermissionTier,
};

/** 设置里要读的两项：默认档、目标模式默认最多几轮。 */
export const SCOPE_SETTING_KEYS = [
  DEFAULT_PERMISSION_TIER_SETTING_KEY,
  GOAL_MAX_ROUNDS_SETTING_KEY,
] as const;

/** 这个会话（或临时新对话）此刻的档位、模式和工作区。 */
export interface ComposerScope {
  /** 会话自己定的档；空串是跟设置里的默认档。 */
  readonly tier: string;
  readonly mode: ChatMode;
  readonly workspaces: readonly string[];
  readonly goal: SessionGoalView | null;
  readonly planCardId: string;
  /** 临时新对话上先填的目标和最多几轮（0 是跟设置）；已建好的会话看 goal。 */
  readonly pendingObjective: string;
  readonly pendingMaxRounds: number;
}

const NO_FOLDERS: readonly string[] = [];

/** session 是 sessionId 那条会话（还没建好就是 undefined）；sessionId 空串时读 pending。 */
export function scopeOf(
  sessionId: string,
  session: SessionView | undefined,
  pending: PendingSessionScope,
): ComposerScope {
  if (sessionId === '') {
    return {
      tier: pending.permissionTier,
      mode: normalizeChatMode(pending.mode),
      workspaces: pending.workspaces,
      goal: null,
      planCardId: '',
      pendingObjective: pending.objective,
      pendingMaxRounds: pending.maxRounds,
    };
  }
  return {
    tier: session?.permissionTier ?? '',
    mode: normalizeChatMode(session?.mode),
    workspaces: session?.workspaces ?? NO_FOLDERS,
    goal: session?.goal ?? null,
    planCardId: session?.planCardId ?? '',
    pendingObjective: '',
    pendingMaxRounds: 0,
  };
}

/** 设置读到哪了：没读回来之前不拿默认档的名字去猜。 */
export type SettingsRead =
  | { readonly phase: 'loading' }
  | { readonly phase: 'ready'; readonly values: Readonly<Record<string, unknown>> }
  | { readonly phase: 'error'; readonly message: string };

/**
 * 底栏档位按钮写什么：会话定过就是它的档；没定跟默认档，默认档要等设置读回来才知道。
 * label 空串表示还不知道（读设置中或没读到），按钮只写「权限档」。
 */
export interface TierView {
  readonly tier: PermissionTier | null;
  readonly source: 'session' | 'default';
  readonly label: string;
  readonly description: string;
}

export function tierView(sessionTier: string, settings: SettingsRead): TierView {
  if (isPermissionTier(sessionTier)) {
    return {
      tier: sessionTier,
      source: 'session',
      label: PERMISSION_TIER_LABELS[sessionTier],
      description: PERMISSION_TIER_DESCRIPTIONS[sessionTier],
    };
  }
  if (settings.phase !== 'ready') {
    return { tier: null, source: 'default', label: '', description: '' };
  }
  const resolved = resolveSessionTier('', settings.values[DEFAULT_PERMISSION_TIER_SETTING_KEY]);
  return {
    tier: resolved.tier,
    source: 'default',
    label: PERMISSION_TIER_LABELS[resolved.tier],
    description: PERMISSION_TIER_DESCRIPTIONS[resolved.tier],
  };
}

/** 设置里的默认档名字：浮层底部「跟默认档」后面写它；没读到是空串。 */
export function defaultTierLabel(settings: SettingsRead): string {
  return tierView('', settings).label;
}

/** 目标模式默认最多几轮：设置没读回来时按契约默认，输入框里照样能改。 */
export function defaultMaxRounds(settings: SettingsRead): number {
  return normalizeGoalMaxRounds(
    settings.phase === 'ready' ? settings.values[GOAL_MAX_ROUNDS_SETTING_KEY] : undefined,
    DEFAULT_GOAL_MAX_ROUNDS,
  );
}

/** 输入框里填的轮数：空着或认不出按 fallback，超出范围收进 1 到上限。 */
export function parseMaxRounds(raw: string, fallback: number): number {
  const trimmed = raw.trim();
  const value = trimmed === '' ? Number.NaN : Number(trimmed);
  return normalizeGoalMaxRounds(Number.isFinite(value) ? value : undefined, fallback);
}

/** 选一档：交给群工作区服务；sessionId 空串时它记在临时新对话上。 */
export function chooseTier(
  service: Pick<WorkspaceService, 'setPermissionTier'>,
  sessionId: string,
  tier: PermissionTier | '',
): Promise<void> {
  return service.setPermissionTier(sessionId, tier);
}

/** 切模式：目标模式带目标正文（可空，空着就拿发的第一句当目标）和最多几轮。 */
export function chooseMode(
  service: Pick<WorkspaceService, 'setMode'>,
  sessionId: string,
  mode: ChatMode,
  goal?: { readonly objective: string; readonly maxRounds: number },
): Promise<void> {
  if (mode !== 'goal' || goal === undefined) return service.setMode(sessionId, mode);
  const objective = [...goal.objective.trim()].slice(0, GOAL_OBJECTIVE_LIMIT).join('');
  return service.setMode(sessionId, mode, { objective, maxRounds: goal.maxRounds });
}

/** 目标跑到哪的一句。还没定目标（切到目标模式、等第一句当目标）时没有这一句。 */
export const GOAL_STATUS_TEXT: Readonly<Record<string, string>> = Object.freeze({
  running: '在跑',
  achieved: '已达成',
  exhausted: '用完轮数',
  blocked: '要你决定',
  stopped: '已停',
});

export interface GoalProgressView {
  readonly text: string;
  readonly status: string;
  readonly objective: string;
  /** 要你动手的状态（要你决定、用完轮数）画成提醒色。 */
  readonly attention: boolean;
}

export function goalProgress(
  mode: ChatMode,
  goal: SessionGoalView | null,
): GoalProgressView | null {
  if (mode !== 'goal' || goal === null) return null;
  if (goal.objective === '' && goal.rounds === 0 && goal.status !== 'running') return null;
  const status = GOAL_STATUS_TEXT[goal.status] ?? '';
  if (status === '') return null;
  const max = goal.maxRounds > 0 ? goal.maxRounds : DEFAULT_GOAL_MAX_ROUNDS;
  const round = Math.min(Math.max(goal.rounds, 0), max);
  return {
    text: `目标第 ${round} / ${max} 轮 · ${status}`,
    status: goal.status,
    objective: goal.objective,
    attention: goal.status === 'blocked' || goal.status === 'exhausted',
  };
}

/** 文件夹的名字：路径最后一段；整个盘符就写盘符。 */
export function folderName(path: string): string {
  const parts = path.split(/[\\/]+/u).filter((part) => part !== '');
  return parts.at(-1) ?? path;
}

/** 工作区那一行的字：一个写名字，两个写两个名字，再多写前两个加「等 N 个」。 */
export function workspaceSummary(workspaces: readonly string[]): string {
  const names = workspaces.map(folderName);
  if (names.length <= 2) return names.join('、');
  return `${names.slice(0, 2).join('、')} 等 ${names.length} 个`;
}

export type WorkspaceAdd =
  | { readonly kind: 'added'; readonly next: readonly string[] }
  | { readonly kind: 'duplicate' }
  | { readonly kind: 'full' }
  | { readonly kind: 'cancel' };

/** 加一个文件夹：取消、已经在里面（按规整后的路径比）、满了各回一种。 */
export function addWorkspace(current: readonly string[], picked: string): WorkspaceAdd {
  const path = picked.trim();
  if (path === '') return { kind: 'cancel' };
  const key = normalizeScopePath(path);
  if (current.some((item) => normalizeScopePath(item) === key)) return { kind: 'duplicate' };
  if (current.length >= MAX_SESSION_WORKSPACES) return { kind: 'full' };
  return { kind: 'added', next: [...current, path] };
}

export function removeWorkspace(current: readonly string[], path: string): readonly string[] {
  return current.filter((item) => item !== path);
}
