import { BUTLER_GROUP_ID, type PortableOpenKind } from '@feng/contracts';

/**
 * 第一次打开、换了电脑时，应用以自己的名义在管家群里说一句、叫体检跑一遍：
 * 这份数据一个群都没有时先建「主助手」群（成员只有风）；同一台电脑再打开什么都不说。
 * 只经群插件和体检插件现有的命令做事，不碰它们的内部数据。
 */

export { BUTLER_GROUP_ID };
export const BUTLER_GROUP_NAME = '主助手';
/** 老版本首启建的群名（G3 起数据里不再用这个名字）：换电脑时照样认得，群插件读库时会改成新名。 */
export const LEGACY_BUTLER_GROUP_NAME = '管家'; // 文案检查：放行 认老数据里的旧群名，必须保留
/** 群插件第一次打开自动建的那个群叫什么（plugins/groups/state.mjs 的 DEFAULT_GROUP_NAME）。 */
export const MAIN_GROUP_NAME = '主对话';
export const BUTLER_MEMBER = { id: 'feng', name: '风', role: '主助手' } as const;
/** 应用自己说的话：role 和 memberId 都写 app，界面左列名字写「风」。 */
export const APP_SPEAKER = 'app';
/** 编号以这个开头的应用消息下面贴体检卡（界面取最近一次体检结果）。 */
export const APP_HEALTH_MESSAGE_PREFIX = 'app-health-';

export function welcomeText(kind: Exclude<PortableOpenKind, 'same-computer'>): string {
  const head = kind === 'first' ? '这台电脑上第一次打开。' : '换了一台电脑。';
  return `${head}我先查一遍这台电脑能不能干活，结果在下面；不用等，现在就能说话。`;
}

export interface GroupsSnapshot {
  readonly groups: readonly { readonly id: string; readonly name: string }[];
  readonly sessions: readonly {
    readonly id: string;
    readonly groupId: string;
    readonly updatedAt: number;
    readonly archived: boolean;
  }[];
  readonly activeGroupId: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** 从 groups/state 事件的 state 里取这里要用的几样；格式不对给 null。 */
export function readGroupsSnapshot(state: unknown): GroupsSnapshot | null {
  if (!isRecord(state) || !Array.isArray(state['groups'])) {
    return null;
  }
  const groups = state['groups']
    .filter(isRecord)
    .map((group) => ({ id: text(group['id']), name: text(group['name']) }))
    .filter((group) => group.id !== '');
  const sessions = (Array.isArray(state['sessions']) ? state['sessions'] : [])
    .filter(isRecord)
    .map((session) => ({
      id: text(session['id']),
      groupId: text(session['groupId']),
      updatedAt: typeof session['updatedAt'] === 'number' ? session['updatedAt'] : 0,
      archived: session['archived'] === true,
    }))
    .filter((session) => session.id !== '');
  return { groups, sessions, activeGroupId: text(state['activeGroupId']) };
}

/** 等下一份群状态：壳收到 groups/state 就交给 notify，first-run 拿 next 等。 */
export interface StateWaiter<T> {
  notify(value: T): void;
  next(timeoutMs: number): Promise<T | null>;
}

export function createStateWaiter<T>(): StateWaiter<T> {
  let waiters: ((value: T | null) => void)[] = [];
  return {
    notify(value) {
      const pending = waiters;
      waiters = [];
      for (const resolve of pending) {
        resolve(value);
      }
    },
    next(timeoutMs) {
      return new Promise<T | null>((resolve) => {
        const timer = setTimeout(() => {
          waiters = waiters.filter((item) => item !== settle);
          resolve(null);
        }, timeoutMs);
        const settle = (value: T | null): void => {
          clearTimeout(timer);
          resolve(value);
        };
        waiters.push(settle);
      });
    },
  };
}

export interface FirstRunDeps {
  /** 发一条 groups/command。 */
  readonly sendGroups: (payload: Record<string, unknown>) => Promise<unknown>;
  /** 要一份群状态：先挂好等待再发 state 命令，免得回得太快漏掉；等不到给 null。 */
  readonly requestGroupsState: () => Promise<GroupsSnapshot | null>;
  /** 叫体检插件跑一遍。 */
  readonly runHealthCheck: () => Promise<unknown>;
  readonly now: () => number;
}

export interface FirstRunResult {
  /** 管家群建好、第一句说过：记进打开记录，下次同一台电脑不再说。 */
  readonly welcomed: boolean;
  /** 这次在群里说了话。 */
  readonly spoke: boolean;
}

/** 首启那个群：先找固定编号，再找按名字认（新名或老名），都没有就用当前群。 */
function butlerGroupId(snapshot: GroupsSnapshot): string {
  const byId = snapshot.groups.find((group) => group.id === BUTLER_GROUP_ID);
  const byName = snapshot.groups.find(
    (group) => group.name === BUTLER_GROUP_NAME || group.name === LEGACY_BUTLER_GROUP_NAME,
  );
  return byId?.id ?? byName?.id ?? snapshot.activeGroupId;
}

function latestSessionId(snapshot: GroupsSnapshot, groupId: string): string {
  const sessions = snapshot.sessions
    .filter((session) => session.groupId === groupId && !session.archived)
    .sort((left, right) => right.updatedAt - left.updatedAt);
  return sessions[0]?.id ?? '';
}

async function speak(
  deps: FirstRunDeps,
  groupId: string,
  sessionId: string,
  kind: Exclude<PortableOpenKind, 'same-computer'>,
): Promise<void> {
  let target = sessionId;
  if (target === '') {
    target = `session-butler-${deps.now().toString(36)}`;
    await deps.sendGroups({ op: 'createSession', id: target, groupId });
  }
  await deps.sendGroups({
    op: 'message',
    id: `${APP_HEALTH_MESSAGE_PREFIX}${deps.now().toString(36)}`,
    groupId,
    sessionId: target,
    role: APP_SPEAKER,
    memberId: APP_SPEAKER,
    text: welcomeText(kind),
  });
  await deps.runHealthCheck();
}

/**
 * 这次打开该说什么就说什么：
 * - 还没欢迎过、群插件已经自动建好「主对话」：欢迎和体检发进「主对话」；
 * - 还没欢迎过且一个群都没有：建管家群，说「第一次打开」，跑体检；
 * - 还没欢迎过但只有用户自己的群（老数据）：不建群不说话，只记作欢迎过；
 * - 换了电脑：在管家群说「换了一台电脑」，跑体检；
 * - 同一台电脑：什么都不做。
 * 是不是第一次打开只看落盘的欢迎标记（便携状态.json 的 welcomed），不看有没有群：
 * 群插件在名单第一次到达时就建好了「主对话」，那时候库里已经有群了。
 * 拿不到群状态（群插件没装好）就什么都不做，下次打开再试。
 */
export async function runFirstOpen(
  kind: PortableOpenKind,
  welcomed: boolean,
  deps: FirstRunDeps,
): Promise<FirstRunResult> {
  if (welcomed && kind === 'same-computer') {
    return { welcomed: true, spoke: false };
  }
  const snapshot = await deps.requestGroupsState();
  if (snapshot === null) {
    return { welcomed, spoke: false };
  }
  if (!welcomed) {
    // 自动建好的「主对话」：欢迎和体检就发进这里，不另建群。
    const main = snapshot.groups.find((group) => group.name === MAIN_GROUP_NAME);
    if (main !== undefined) {
      await speak(deps, main.id, latestSessionId(snapshot, main.id), 'first');
      return { welcomed: true, spoke: true };
    }
    // 只有用户自己的群（老数据）：不往人家的群里塞话，只记作欢迎过。
    if (snapshot.groups.length > 0) {
      return { welcomed: true, spoke: false };
    }
    await deps.sendGroups({
      op: 'createGroup',
      id: BUTLER_GROUP_ID,
      name: BUTLER_GROUP_NAME,
      members: [BUTLER_MEMBER],
      roles: [BUTLER_MEMBER.role],
    });
    await speak(deps, BUTLER_GROUP_ID, '', 'first');
    return { welcomed: true, spoke: true };
  }
  if (kind === 'new-computer') {
    const groupId = butlerGroupId(snapshot);
    if (groupId === '') {
      return { welcomed: true, spoke: false };
    }
    await speak(deps, groupId, latestSessionId(snapshot, groupId), 'new-computer');
    return { welcomed: true, spoke: true };
  }
  return { welcomed: true, spoke: false };
}
