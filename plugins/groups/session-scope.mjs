/**
 * 会话的权限档和工作区（G2）：存在会话上，发话时连同工作目录一起交给驱动。
 *
 * - permissionTier：没定（undefined）就跟设置里的默认档；定过就是这个会话自己的。
 * - workspaces：会话绑的本机文件夹，第一个是成员的工作目录。改了工作区，
 *   已经在这个会话里说过话的成员下次发话先关掉旧会话、在新文件夹里重开，并带上前情接着聊。
 * 会话表没有这两列，落盘走 group_extras 的 sessionScope（见 persist.mjs），老数据读回来就是「跟默认、没绑」。
 */
import {
  DEFAULT_PERMISSION_TIER_SETTING_KEY,
  isPermissionTier,
  normalizeScopePath,
  normalizeWorkspaces,
  resolveSessionTier,
} from '@feng/contracts';
import { planLockedOf } from './session-mode.mjs';
import { lastRound } from './timeline.mjs';

function findSession(state, sessionId) {
  return state.sessions.find((item) => item.id === sessionId) ?? null;
}

/**
 * 侧边会话和原会话共用工作区（界面架构重整：侧边会话「共用工作区」）：分出来时照抄原会话的档和文件夹。
 * 原会话没定档、没绑文件夹的，侧边会话也照样跟默认。
 */
export function shareSessionScope(fork, source) {
  const scope = sessionScopeOf(source);
  if (scope.permissionTier !== '') fork.permissionTier = scope.permissionTier;
  if (scope.workspaces.length > 0) fork.workspaces = [...scope.workspaces];
  return fork;
}

/** 会话自己的档（没定回 ''）和工作区。 */
export function sessionScopeOf(session) {
  return {
    permissionTier: isPermissionTier(session?.permissionTier) ? session.permissionTier : '',
    workspaces: normalizeWorkspaces(session?.workspaces),
  };
}

/** 定这个会话的档；传 '' / null 回到「跟默认」。认不出的档不改，回 null。 */
export function setSessionPermission(state, sessionId, tier, now = Date.now()) {
  const session = findSession(state, sessionId);
  if (session === null) return null;
  if (tier === '' || tier === null || tier === undefined) {
    delete session.permissionTier;
  } else if (isPermissionTier(tier)) {
    session.permissionTier = tier;
  } else {
    return null;
  }
  session.updatedAt = now;
  return session;
}

/**
 * 换这个会话的工作区。回 { session, changed, restart }：restart 是要在新文件夹里重开的成员。
 * 清单原样（规整后）一样就不算改，不重开。
 */
export function setSessionWorkspaces(state, sessionId, workspaces, now = Date.now()) {
  const session = findSession(state, sessionId);
  if (session === null) return null;
  const next = normalizeWorkspaces(workspaces);
  const before = normalizeWorkspaces(session.workspaces);
  const keys = (list) => JSON.stringify(list.map((path) => normalizeScopePath(path)));
  // 按规整后的路径比：只是写法不同（大小写、结尾斜杠）不算换了工作区。
  const changed = keys(next) !== keys(before);
  if (!changed) return { session, changed: false, restart: [] };
  if (next.length === 0) delete session.workspaces;
  else session.workspaces = next;
  session.updatedAt = now;
  // 工作目录只在成员开会话时定：说过话的成员下次发话前关掉重开，前情照收起后接上的办法补回去。
  const talked = new Set(
    state.messages
      .filter((message) => message.sessionId === sessionId && typeof message.memberId === 'string')
      .map((message) => message.memberId)
      .filter((memberId) => memberId !== 'user' && lastRound(state, sessionId, memberId) > 0),
  );
  const pending = Array.isArray(session.rewindPending) ? session.rewindPending : [];
  const restart = [...talked].filter((memberId) => !pending.includes(memberId));
  if (restart.length > 0) session.rewindPending = [...pending, ...restart];
  return { session, changed: true, restart };
}

/**
 * 发话时带给驱动的三项：实际档位（会话的，或设置里的默认）、工作区、工作目录（第一个工作区）。
 * 没绑工作区不带 cwd，驱动照旧每个会话一个自己的文件夹。
 * 计划模式计划还没批时多带 planLocked: true（见 session-mode.mjs 的 planLockedOf），档位照旧带会话原来的，
 * 批准后下一句不带这一项就回到原来的档。
 */
export function scopePayloadFor(session, settingValues) {
  const scope = sessionScopeOf(session);
  const values = typeof settingValues === 'object' && settingValues !== null ? settingValues : {};
  const { tier } = resolveSessionTier(
    scope.permissionTier,
    values[DEFAULT_PERMISSION_TIER_SETTING_KEY],
  );
  return {
    permissionTier: tier,
    workspaces: scope.workspaces,
    ...(scope.workspaces.length > 0 ? { cwd: scope.workspaces[0] } : {}),
    ...(planLockedOf(session) ? { planLocked: true } : {}),
  };
}

/** 界面要的视图：会话自己的档、实际生效的档和来源、工作区。 */
export function scopeView(session, settingValues) {
  const scope = sessionScopeOf(session);
  const values = typeof settingValues === 'object' && settingValues !== null ? settingValues : {};
  const resolved = resolveSessionTier(
    scope.permissionTier,
    values[DEFAULT_PERMISSION_TIER_SETTING_KEY],
  );
  return {
    permissionTier: scope.permissionTier,
    effectiveTier: resolved.tier,
    tierSource: resolved.source,
    workspaces: scope.workspaces,
  };
}

/** 落盘用：没定档也没绑工作区的会话不存。 */
export function scopeEntries(state) {
  return state.sessions
    .filter((session) => {
      const scope = sessionScopeOf(session);
      return scope.permissionTier !== '' || scope.workspaces.length > 0;
    })
    .map((session) => [session.id, sessionScopeOf(session)]);
}

/** 读回：会话还在、形状对得上才补回内存。 */
export function restoreScope(session, payload) {
  if (session === undefined || session === null) return;
  if (typeof payload !== 'object' || payload === null) return;
  if (isPermissionTier(payload['permissionTier']))
    session.permissionTier = payload['permissionTier'];
  const workspaces = normalizeWorkspaces(payload['workspaces']);
  if (workspaces.length > 0) session.workspaces = workspaces;
}
