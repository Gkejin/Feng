/**
 * 左栏会话列表的纯逻辑（界面架构重整：没有小组这一层，左栏直接列会话）。
 * - 主会话（origin 是 main 或老数据没有 origin）在上，最近有动静的在前；
 *   侧边会话（side）挂在分出它的那条主会话下面，原会话不在列表里就单独一行、悬停说从哪分出来。
 * - 派出会话（dispatched）单独一组，能按执行者筛。
 * - 归档（含升级前这次打开里删进老「最近删除」、还没并进归档的）不进上面两组，只在「已归档」里列。
 * 组件只管画，分组、排序、筛选、悬停那几行字都在这里算，单测直接测。
 */
import { BUTLER_GROUP_ID } from '@feng/contracts';
import type { GroupView, SessionView, WorkspaceData } from '@host';

export type SessionOrigin = 'main' | 'dispatched' | 'side';

/** 主会话一屏先列几条，多的收进「其余会话」。 */
export const MAIN_VISIBLE = 15;

/** 会话来路：老数据没有 origin 的按主会话。 */
export function originOf(session: SessionView): SessionOrigin {
  return session.origin ?? 'main';
}

/** 升级前这次打开里删进老「最近删除」、还没并进归档的：恢复和永久删除要走老命令。 */
export function isTrashedOnly(session: SessionView): boolean {
  return session.deletedAt !== undefined && !session.archived;
}

/** 在「已归档」里列的：归档了的，和还没并进归档的老「最近删除」。 */
export function inArchive(session: SessionView): boolean {
  return session.archived || session.deletedAt !== undefined;
}

/**
 * 这个会话的执行者：新建时接的成员，没有就是会话名单第一位，
 * 再没有（老数据没补成员）退到它所在老小组的第一位；都没有是空串。
 */
export function executorOf(session: SessionView, groups: readonly GroupView[] = []): string {
  if (session.primaryMemberId !== undefined && session.primaryMemberId !== '') {
    return session.primaryMemberId;
  }
  const first = session.members?.[0];
  if (first !== undefined && first !== '') return first;
  return groups.find((group) => group.id === session.groupId)?.members[0]?.id ?? '';
}

export interface MainRow {
  readonly session: SessionView;
  /** 从这条分出来的侧边会话，最近的在前。 */
  readonly sides: readonly SessionView[];
}

export interface SidebarModel {
  readonly main: readonly MainRow[];
  /** 按执行者筛过的派出会话，最近的在前。 */
  readonly dispatched: readonly SessionView[];
  /** 没筛之前一共几条派出会话：分组头写这个数。 */
  readonly dispatchedTotal: number;
  /** 派出会话里出现过的执行者，按最近有动静的先后排；分组头一排头像照它画。 */
  readonly executors: readonly string[];
  /** 已归档，最近归档的在前。 */
  readonly archived: readonly SessionView[];
}

const newestFirst = (left: SessionView, right: SessionView): number =>
  right.updatedAt - left.updatedAt;

const archivedFirst = (left: SessionView, right: SessionView): number =>
  (right.archivedAt ?? right.deletedAt ?? right.updatedAt) -
  (left.archivedAt ?? left.deletedAt ?? left.updatedAt);

/** 把会话分成主会话（侧边会话挂在下面）、派出会话、已归档三组；executor 非空时派出会话只留这位执行的。 */
export function buildSidebar(
  data: Pick<WorkspaceData, 'sessions' | 'groups'>,
  executor = '',
): SidebarModel {
  const live = data.sessions.filter((session) => !inArchive(session)).sort(newestFirst);
  const mains = live.filter((session) => originOf(session) === 'main');
  const mainIds = new Set(mains.map((session) => session.id));
  const sidesOf = new Map<string, SessionView[]>();
  const orphans: SessionView[] = [];
  for (const session of live) {
    if (originOf(session) !== 'side') continue;
    const parent = session.sourceSessionId ?? '';
    if (mainIds.has(parent)) {
      const list = sidesOf.get(parent) ?? [];
      list.push(session);
      sidesOf.set(parent, list);
    } else {
      orphans.push(session);
    }
  }
  const main = [...mains, ...orphans]
    .sort(newestFirst)
    .map((session) => ({ session, sides: sidesOf.get(session.id) ?? [] }));
  const allDispatched = live.filter((session) => originOf(session) === 'dispatched');
  const executors: string[] = [];
  for (const session of allDispatched) {
    const who = executorOf(session, data.groups);
    if (who !== '' && !executors.includes(who)) executors.push(who);
  }
  const dispatched =
    executor === ''
      ? allDispatched
      : allDispatched.filter((session) => executorOf(session, data.groups) === executor);
  return {
    main,
    dispatched,
    dispatchedTotal: allDispatched.length,
    executors,
    archived: data.sessions.filter(inArchive).sort(archivedFirst),
  };
}

/**
 * 中栏正看着的会话被拿走（归档、永久删除）后换到哪一条：剩下的里最近有动静的主会话或侧边会话；
 * 一条不剩回空串（调用方进新对话）。派出会话不当落脚处：那是成员在干的活，不是你在聊的。
 */
export function nextShownAfter(
  data: Pick<WorkspaceData, 'sessions'>,
  leaving: ReadonlySet<string>,
): string {
  return (
    data.sessions
      .filter(
        (session) =>
          !inArchive(session) && !leaving.has(session.id) && originOf(session) !== 'dispatched',
      )
      .sort(newestFirst)[0]?.id ?? ''
  );
}

/** 悬停提示要用的几样：成员显示名、按编号找会话标题、最近时刻的写法。 */
export interface TipContext {
  readonly labelOf: (memberId: string) => string;
  readonly titleOf: (sessionId: string) => string;
  readonly whenOf: (at: number) => string;
}

/**
 * 会话行的悬停提示，一行一句：全名；派出会话写谁派的、属于哪个主会话；侧边会话写从哪分出来；
 * 老数据写原来在哪个小组（只给人认，不当分组）；最后是最近一次动静。
 */
export function sessionTipLines(session: SessionView, context: TipContext): readonly string[] {
  const lines = [session.fullTitle ?? session.title];
  const executor = session.primaryMemberId ?? session.members?.[0] ?? '';
  if (originOf(session) === 'dispatched') {
    if (session.dispatchedBy !== undefined && session.dispatchedBy !== '') {
      lines.push(`由 ${context.labelOf(session.dispatchedBy)} 派出`);
    }
    if (executor !== '') lines.push(`执行：${context.labelOf(executor)}`);
    const main = session.mainSessionId === undefined ? '' : context.titleOf(session.mainSessionId);
    if (main !== '') lines.push(`属于主会话「${main}」`);
  } else if (executor !== '') {
    lines.push(`接话：${context.labelOf(executor)}`);
  }
  if (originOf(session) === 'side' && session.sourceSessionId !== undefined) {
    const source = context.titleOf(session.sourceSessionId);
    if (source !== '') lines.push(`从「${source}」分出`);
  }
  // 首启自动建的那个群不是你起的名字（库里存的是旧叫法），不当「原来在哪」报。
  if (
    session.legacyGroupName !== undefined &&
    session.legacyGroupName !== '' &&
    session.groupId !== BUTLER_GROUP_ID
  ) {
    lines.push(`原来在「${session.legacyGroupName}」里`);
  }
  if (session.updatedAt > 0) lines.push(`最近 ${context.whenOf(session.updatedAt)}`);
  return lines;
}

/**
 * 按标题搜到的会话：后端搜标题的结果在前，再补上老小组名里有这个词的（悬停和搜索时还用得上老小组名）；
 * 同一条只出一次。
 */
export function titleMatches(
  data: Pick<WorkspaceData, 'sessions' | 'matches'>,
  needle: string,
): readonly SessionView[] {
  const word = needle.trim().toLowerCase();
  if (word === '') return [];
  const seen = new Set(data.matches.map((session) => session.id));
  const byGroupName = data.sessions.filter(
    (session) =>
      !seen.has(session.id) && (session.legacyGroupName ?? '').toLowerCase().includes(word),
  );
  return [...data.matches, ...byGroupName.sort(newestFirst)];
}
