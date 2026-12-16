/**
 * 群工作区服务（群插件提供）：群、对话、时间线、在回话的成员，加上发话、停止、翻页。
 * 对话插件必需它；审批插件拿它查群名、成员名，没有也能画。
 */
import { useMemo } from 'react';
import { serviceRef } from '../define';
import { memberColor } from '../kit/format';
import { memberIcon } from '../kit/member-icons';
import type { Attachment } from '../kit/attachments';
import { createStore, useStore, type ReadonlyStore } from '../kit/store';
import type { TimelineItem } from './timeline';

export interface MemberOption {
  readonly id: string;
  readonly label: string;
  readonly onDuty?: boolean;
}

export interface GroupView {
  readonly id: string;
  readonly name: string;
  readonly members: readonly MemberOption[];
  readonly roles: readonly string[];
  readonly createdAt: number;
}

export interface SessionView {
  readonly id: string;
  readonly groupId: string;
  readonly title: string;
  readonly archived: boolean;
  readonly updatedAt: number;
  /** S24：归档时刻；老对话没有这项，退回 updatedAt 排序。 */
  readonly archivedAt?: number;
  /** 进「最近删除」的时刻；没删就没有这项。 */
  readonly deletedAt?: number;
  /** 分叉、旁问分出来的对话：从哪个对话分出来的。 */
  readonly sourceSessionId?: string;
  /** 派活按任务标题起名、标题被截断时的任务全名：左栏悬停显示它；没截断就没有。 */
  readonly fullTitle?: string;
  /** 建对话的时刻：派活起的对话没有「你说的话」，执行条用时从这里起算。 */
  readonly createdAt?: number;
  /** 会话来路（G3）：main 你亲自聊的主会话、dispatched 派出会话、side 侧边会话；老数据没有就按主会话。 */
  readonly origin?: 'main' | 'dispatched' | 'side';
  /** 这个会话里能接话的成员，第一位是新建时接的那位。 */
  readonly members?: readonly string[];
  /** 新建时接的成员；没点名先发给它。 */
  readonly primaryMemberId?: string;
  /** 派出会话：谁派的（成员编号）。 */
  readonly dispatchedBy?: string;
  /** 派出会话：属于哪个主会话。 */
  readonly mainSessionId?: string;
  /** 升级前所在小组的名字，只用来显示和搜索。 */
  readonly legacyGroupName?: string;
  /** 这个会话自己定的权限档（G2）；空串或没有就跟设置里的默认档。 */
  readonly permissionTier?: string;
  /** 这个会话绑的本机文件夹（G2），第一个是成员的工作目录。 */
  readonly workspaces?: readonly string[];
  /** 会话模式（G8）：normal、plan、goal；没有就是普通。 */
  readonly mode?: string;
  /** 目标模式的进度。 */
  readonly goal?: SessionGoalView;
  /** 计划模式里正等你批的计划卡编号；批了或没在等就没有。 */
  readonly planCardId?: string;
  /** 标题来源：first-message、model-summary、app-generated、renamed。 */
  readonly titleSource?: string;
}

/** 目标模式跑到哪了，照 packages/contracts 的 GoalState。 */
export interface SessionGoalView {
  readonly objective: string;
  readonly maxRounds: number;
  readonly rounds: number;
  readonly status: string;
}

/** 新会话还没发第一句前在输入框旁选好的档位、模式和工作区：发第一句时一起交给后端。 */
export interface PendingSessionScope {
  readonly permissionTier: string;
  readonly mode: string;
  readonly objective: string;
  readonly maxRounds: number;
  readonly workspaces: readonly string[];
}

export const EMPTY_PENDING_SCOPE: PendingSessionScope = {
  permissionTier: '',
  mode: 'normal',
  objective: '',
  maxRounds: 0,
  workspaces: [],
};

/** 全文搜索命中的一句：在哪个对话、哪条消息，命中处前后各留一小段原文。 */
export interface MessageMatch {
  readonly sessionId: string;
  readonly messageId: string;
  readonly snippet: string;
  /** G3 搜索：命中词在 snippet 里的位置 [matchStart, matchEnd)，界面高亮；老后端没有就不高亮。 */
  readonly matchStart?: number;
  readonly matchEnd?: number;
  /** 这条消息在会话里是第几条（从 1 数）。 */
  readonly position?: number;
  readonly sessionTitle?: string;
  readonly memberId?: string;
  readonly role?: string;
  readonly at?: number;
  readonly archived?: boolean;
}

export interface TimelineState {
  readonly items: readonly TimelineItem[];
  /** 最近一页已经到了；没到之前显示「正在读取」，不显示「还没有消息」。 */
  readonly loaded: boolean;
  readonly hasMore: boolean;
  readonly nextCursor: string | null;
  readonly loadingOlder: boolean;
}

export const EMPTY_TIMELINE: TimelineState = {
  items: [],
  loaded: false,
  hasMore: false,
  nextCursor: null,
  loadingOlder: false,
};

export interface MemberPause {
  readonly memberId: string;
  readonly startedAt: number;
  readonly stoppedRounds: number;
  readonly blockedPrompts: number;
}

export interface MemberPauseNotice {
  readonly id: number;
  readonly text: string;
}

/** 排队等发的一句：成员都回完了按顺序自动发。 */
export interface QueuedMessage {
  readonly id: string;
  readonly text: string;
}

/** 输入框里还没发的话：正文和附件，按对话各存一份，重启后还在。 */
export interface ComposerDraft {
  readonly text: string;
  readonly attachments: readonly Attachment[];
}

export const EMPTY_DRAFT: ComposerDraft = { text: '', attachments: [] };

export interface WorkspaceData {
  /** 收到过第一份群状态：之前画骨架，之后才按有没有群画空状态。 */
  readonly ready: boolean;
  readonly groups: readonly GroupView[];
  readonly activeGroupId: string;
  readonly sessions: readonly SessionView[];
  readonly availableMembers: readonly MemberOption[];
  readonly timelines: Readonly<Record<string, TimelineState>>;
  /** 群对话号 → 还在回话的成员。 */
  readonly running: Readonly<Record<string, readonly string[]>>;
  /** 群对话号 → 排队等发的话，先发的在前。 */
  readonly queues: Readonly<Record<string, readonly QueuedMessage[]>>;
  /** 草稿的键（见 draftKeyOf）→ 输入框里没发的话；以界面为准，后端只在界面头一回看到这个键时给存着的那份。 */
  readonly drafts: Readonly<Record<string, ComposerDraft>>;
  /** 全部暂停：输入框下只显示这一条等待说明。 */
  readonly allPaused: boolean;
  /** 成员编号 → 这一轮暂停；后端是权威，左栏只读这份。 */
  readonly memberPauses: Readonly<Record<string, MemberPause>>;
  /** 最近一次恢复提示；不自动消失，由用户关上。 */
  readonly memberNotice: MemberPauseNotice | null;
  readonly sendError: string;
  /** S24：正在看哪个对话（含已归档、临时新对话）；空串表示跟随群内最近未归档对话。 */
  readonly activeSessionId: string;
  /** S24：按标题搜到的对话（含已归档），空数组表示没在搜。 */
  readonly matches: readonly SessionView[];
  /** 同一个搜索词在消息正文里命中的句子，最近的在前；空数组表示没在搜或没命中。 */
  readonly messageMatches: readonly MessageMatch[];
  /** S24：有一行还没发出第一句的临时新对话。 */
  readonly newSessionPending: boolean;
  /** 临时新对话在输入框旁先选好的档位、模式、工作区；发第一句时建会话一起带上。 */
  readonly pendingScope: PendingSessionScope;
}

export const EMPTY_WORKSPACE: WorkspaceData = {
  ready: false,
  groups: [],
  activeGroupId: '',
  sessions: [],
  availableMembers: [],
  timelines: {},
  running: {},
  queues: {},
  drafts: {},
  allPaused: false,
  memberPauses: {},
  memberNotice: null,
  sendError: '',
  activeSessionId: '',
  matches: [],
  messageMatches: [],
  newSessionPending: false,
  pendingScope: EMPTY_PENDING_SCOPE,
};

export interface WorkspaceService {
  readonly store: ReadonlyStore<WorkspaceData>;
  /** 在中栏正在看的对话里说一句话（临时新对话就新开一个）；发不出去时原因记进 sendError，返回 false。 */
  readonly send: (body: string) => Promise<boolean>;
  /** 有成员在回话时排一句，成员都回完了按顺序自动发；排的那一刻没人在回话就直接发。 */
  readonly enqueue: (body: string) => Promise<boolean>;
  /** 排着的一句：现在就发、改、删、挪到第几位（从 0 数）。发不出去时抛错，由排队条就地说。 */
  readonly sendQueued: (sessionId: string, id: string) => Promise<void>;
  readonly editQueued: (sessionId: string, id: string, text: string) => Promise<void>;
  readonly removeQueued: (sessionId: string, id: string) => Promise<void>;
  readonly moveQueued: (sessionId: string, id: string, to: number) => Promise<void>;
  /** 记下输入框里没发的话：界面里马上生效，再交后端存起来；正文和附件都空就是清掉。 */
  readonly saveDraft: (key: string, draft: ComposerDraft) => void;
  /** 改了输入框就收起上次「没发出去」的提示。 */
  readonly clearSendError: () => void;
  readonly stop: (sessionId: string) => Promise<void>;
  /** S29c：只暂停这个成员；恢复不自动重启，提示由后端带回来。 */
  readonly pauseMember: (memberId: string) => Promise<void>;
  readonly resumeMember: (memberId: string) => Promise<void>;
  /** 从这句（含）往前的对话复制出一个新对话，停到新对话上；成员头一句话会带上这段前情。返回新对话编号。 */
  readonly fork: (sessionId: string, fromMessageId: string) => Promise<string>;
  /** 旁问：分出一个新对话去问这一句，这个对话不动；停到新对话上。 */
  readonly askAside: (sessionId: string, question: string) => Promise<boolean>;
  /** 往上翻：按游标要更早的一页。 */
  readonly loadOlder: (sessionId: string) => Promise<void>;
  /**
   * G2：定这个会话的权限档（空串回到跟设置里的默认档）；sessionId 空串时记在临时新对话上，发第一句时带过去。
   * 后端拒了抛错，原因是一句中文。
   */
  readonly setPermissionTier: (sessionId: string, tier: string) => Promise<void>;
  /** G2：换这个会话绑的文件夹（整份替换，空数组是不绑）；sessionId 空串同上。 */
  readonly setWorkspaces: (sessionId: string, workspaces: readonly string[]) => Promise<void>;
  /** G8：切模式；目标模式可带目标和最大轮数（0 用设置里的默认）。sessionId 空串同上。 */
  readonly setMode: (
    sessionId: string,
    mode: string,
    goal?: { readonly objective?: string; readonly maxRounds?: number },
  ) => Promise<void>;
}

export const WORKSPACE = serviceRef<WorkspaceService>('groups.workspace');

/** 服务没接上时用的空仓库：用法和真仓库一样，永远是空状态。 */
export const EMPTY_WORKSPACE_STORE: ReadonlyStore<WorkspaceData> = createStore(
  () => EMPTY_WORKSPACE,
);

/** 群当前的对话：没归档的里面最近有动静的那个；还没说过话就是空串，第一句话会新开一个。 */
export function currentSessionId(data: WorkspaceData, groupId: string): string {
  let best: SessionView | null = null;
  for (const session of data.sessions) {
    // 进了「最近删除」的不算当前对话：小组预览、中栏跟随都该落到剩下的里最新那条（真机复测第 6 条）。
    if (session.groupId !== groupId || session.archived || session.deletedAt !== undefined) {
      continue;
    }
    if (best === null || session.updatedAt >= best.updatedAt) {
      best = session;
    }
  }
  return best?.id ?? '';
}

/** 草稿的键：有对话号用对话号；还没发第一句的新对话用「new:群编号」，和群后端同一个写法。 */
export function draftKeyOf(sessionId: string, groupId: string): string {
  if (sessionId !== '') return sessionId;
  return groupId === '' ? '' : 'new:' + groupId;
}

/** S24：中栏正在看哪个对话。临时新对话返回空串；否则用显式选中的，没选中就跟随群内最近未归档对话。 */
export function shownSessionId(data: WorkspaceData): string {
  if (data.newSessionPending) {
    return '';
  }
  if (data.activeSessionId !== '') {
    return data.activeSessionId;
  }
  return currentSessionId(data, data.activeGroupId);
}

export function runningInGroup(data: WorkspaceData, groupId: string): readonly string[] {
  const members = new Set<string>();
  for (const session of data.sessions) {
    if (session.groupId === groupId) {
      for (const memberId of data.running[session.id] ?? []) {
        members.add(memberId);
      }
    }
  }
  return [...members];
}

export interface MemberLook {
  readonly label: string;
  readonly color: string;
  /** 官方图标地址；没有就是空串，界面只显示名字。 */
  readonly icon: string;
}

/** 成员编号 → 显示名和颜色：名字先看注册表，再看各群名单；颜色按注册表里的先后固定。服务没接上时名字就是编号。 */
export function useMemberLook(
  service: WorkspaceService | undefined,
): (memberId: string) => MemberLook {
  const store = service?.store ?? EMPTY_WORKSPACE_STORE;
  const members = useStore(store, (data) => data.availableMembers);
  const groups = useStore(store, (data) => data.groups);
  return useMemo(() => {
    const labels = new Map<string, string>();
    for (const group of groups) {
      for (const member of group.members) {
        labels.set(member.id, member.label);
      }
    }
    for (const member of members) {
      labels.set(member.id, member.label);
    }
    const catalog = members.map((member) => member.id);
    return (memberId: string) => ({
      label: labels.get(memberId) ?? memberId,
      color: memberColor(memberId, catalog),
      icon: memberIcon(memberId),
    });
  }, [members, groups]);
}
