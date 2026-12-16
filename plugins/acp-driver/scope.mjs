/**
 * 会话的权限档和工作区在驱动这一侧怎么落地（G2）。
 *
 * 群服务每次发话都带上这个会话的 permissionTier 和 workspaces；驱动记在会话上，
 * 成员请求权限时按 judgeScope 判：放行就直接回「这一次允许」，要问就照旧出审批卡，卡上写明为什么问。
 * 「禁止改文件」总开关仍然最优先：开着时按原来的只读门走，不看档位。
 * 没带档位的命令（派活、老调用方）不判，保持升级前的样子。
 * 计划模式计划还没批时群服务多带 planLocked：读照常，改文件、跑命令直接拒，不出卡（总开关开着也照样拒）。
 */
import { isPermissionTier, judgeScope, normalizeWorkspaces, SCOPE_ASK_TEXT } from '@feng/contracts';

/** 从命令里取档位和工作区；没带档位回 null（不判）。 */
export function scopeFromPayload(payload) {
  const record = typeof payload === 'object' && payload !== null ? payload : {};
  if (!isPermissionTier(record['permissionTier'])) return null;
  return {
    tier: record['permissionTier'],
    workspaces: normalizeWorkspaces(record['workspaces']),
    ...(record['planLocked'] === true ? { planLocked: true } : {}),
  };
}

/**
 * 要不要把成员切到「每次都问」：仅可查看、或绑了工作区，才需要成员把每一步都报上来由这里判；
 * 不然成员按自己的模式直接动手，工作区边界就拦不住。没绑工作区的另外两档不动成员的模式。
 */
export function scopeNeedsAskMode(scope) {
  return (
    scope !== null &&
    (scope.tier === 'read-only' || scope.workspaces.length > 0 || scope.planLocked === true)
  );
}

/**
 * 这一步按哪份档位判：总开关「禁止改文件」开着时只读门管，不看档位（回 null）；
 * 但计划还没批的锁照样要判，好让写和执行直接拒，而不是出一张只读签条等你批。
 */
export function scopeForRequest(scope, readOnly) {
  if (scope === null || scope === undefined) return null;
  if (!readOnly) return scope;
  return scope.planLocked === true ? scope : null;
}

/** 判一步：回 { decision, reason?, outside? }；没档位回 null。 */
export function scopeVerdictFor(scope, kind, paths, cwd) {
  if (scope === null || scope === undefined) return null;
  return judgeScope({
    tier: scope.tier,
    workspaces: scope.workspaces,
    kind,
    paths,
    cwd,
    ...(scope.planLocked === true ? { planLocked: true } : {}),
  });
}

/** 直接拒的那一步在执行条上留的一句：为什么没做。 */
export function scopeDenyText(verdict) {
  return SCOPE_ASK_TEXT[verdict?.reason ?? 'plan-unapproved'] ?? SCOPE_ASK_TEXT['plan-unapproved'];
}

/** 要问时卡上多写的几项：理由编号、档位，和给人看的一句。 */
export function scopeCardFields(scope, verdict) {
  if (scope === null || verdict === null || verdict.decision !== 'ask') return {};
  const reason = verdict.reason ?? 'unknown-kind';
  // 默认档、没绑工作区：和升级前一样每件都出卡，卡上不多写一句。
  if (reason === 'no-workspace') return {};
  return {
    scopeReason: reason,
    permissionTier: scope.tier,
    scopeNote: SCOPE_ASK_TEXT[reason] ?? '',
  };
}
