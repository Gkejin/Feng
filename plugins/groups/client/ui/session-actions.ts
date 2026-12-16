/**
 * 左栏会话的几件动作（界面架构重整：没有小组这一层）：归档（删除也走这里）、从归档里恢复、
 * 在归档里永久删除、点一个已接入的产品开一个和它的新会话。
 * 中栏正看着的那条被拿走时换到哪一条，按会话模型算（sidebar-model.ts 的 nextShownAfter），不再按小组。
 */
import { shownSessionId } from '@host';
import {
  jumpToSession,
  live,
  newId,
  openSession,
  startNewSession,
  waitForSession,
} from './session';
import { isTrashedOnly, nextShownAfter } from './sidebar-model';

/** 新会话等后端回状态最多等多久；过了还没有就算没开成。 */
const NEW_SESSION_WAIT_MS = 2000;

/** 后端没开出新会话时的说法：调用方接在「没能…：」后面。 */
export const NEW_SESSION_FAILED = '新会话没开成';

/** 这几条里有没有中栏正看着的那条：有回它的编号，没有回空串（撤销时据此跳回去）。 */
function shownAmong(sessionIds: ReadonlySet<string>): string {
  const shown = shownSessionId(live().store.getState());
  return sessionIds.has(shown) ? shown : '';
}

/** 中栏正看着的那条被拿走了：换到剩下的里最近的主会话，一条不剩就进新对话。 */
function moveAwayFrom(sessionIds: ReadonlySet<string>): void {
  const next = nextShownAfter(live().store.getState(), sessionIds);
  if (next === '') startNewSession();
  else void jumpToSession(next);
}

/**
 * 归档几条（删除也走这里，界面上不再有「最近删除」）：在回话的后端跳过并提示。
 * 回归档前中栏正看着、被换走的那条（没有回空串），撤销时跳回它。
 */
export async function archiveSessions(sessionIds: readonly string[]): Promise<string> {
  if (sessionIds.length === 0) return '';
  const batch = new Set(sessionIds);
  const shown = shownAmong(batch);
  await live().command({ op: 'archiveSessions', sessionIds: [...batch] });
  if (shown !== '') moveAwayFrom(batch);
  return shown;
}

/**
 * 从归档里拿回来：已归档的走 restoreSession；升级前这次打开里删进老「最近删除」、还没并进归档的走 untrashSession。
 * 给了 reopenId（归档时正看着的那条）就跳回它。
 */
export async function restoreSessions(sessionIds: readonly string[], reopenId = ''): Promise<void> {
  const { store, command } = live();
  const sessions = store.getState().sessions;
  for (const id of new Set(sessionIds)) {
    const session = sessions.find((item) => item.id === id);
    if (session === undefined) continue;
    if (isTrashedOnly(session)) {
      await command({ op: 'untrashSession', sessionId: id });
    } else {
      if (session.deletedAt !== undefined) await command({ op: 'untrashSession', sessionId: id });
      await command({ op: 'restoreSession', sessionId: id });
    }
  }
  if (reopenId !== '') await jumpToSession(reopenId);
}

/**
 * 在归档里永久删除，连消息一起删，找不回：只在归档里做，后端也只认已归档的（purgeArchived）；
 * 老「最近删除」里还没并进归档的走 purgeSession。中栏正看着的先换走。
 */
export async function purgeArchivedSessions(sessionIds: readonly string[]): Promise<void> {
  if (sessionIds.length === 0) return;
  const { store, command } = live();
  const sessions = store.getState().sessions;
  const batch = new Set(sessionIds);
  if (shownAmong(batch) !== '') moveAwayFrom(batch);
  const archived: string[] = [];
  for (const id of batch) {
    const session = sessions.find((item) => item.id === id);
    if (session === undefined) continue;
    if (isTrashedOnly(session)) await command({ op: 'purgeSession', sessionId: id });
    else archived.push(id);
  }
  if (archived.length > 0) await command({ op: 'purgeArchived', sessionIds: archived });
}

/**
 * 点一个已接入的产品：开一个和它的新会话并停到上面。
 * 新建本身（不点名）走 startNewSession，发第一句时按设置「新会话默认接谁」建；这里是点名了接谁。
 */
export async function startSessionWith(memberId: string): Promise<void> {
  const { store, command } = live();
  const id = newId('s');
  await command({ op: 'newSession', id, memberId });
  if (!(await waitForSession(store, id, NEW_SESSION_WAIT_MS))) throw new Error(NEW_SESSION_FAILED);
  openSession(id);
}
