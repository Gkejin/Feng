/**
 * 任务中心前端数据：只收 task-board/state，按任务和决策门存下来；不自己编状态。
 * e2e 用 task-board-test-state 造状态，和线上走同一个解析函数。
 */
import {
  APPROVALS,
  asDict,
  count,
  createStore,
  list,
  pendingCards,
  serviceRef,
  text,
  useStore,
  type Dict,
  type PluginHost,
} from '@host';
import { pluginEventOwner } from '@feng/contracts';
import { parseCapacity, type MemberCapacity } from './capacity';
import { mainSessionWording } from './center-view';
import { parseWatchAlert, type WatchAlert } from './watch-alert';
import { runOpenApproval } from './open-approval';

export interface TaskItem {
  readonly id: string;
  readonly title: string;
  readonly groupId: string;
  readonly memberIds: readonly string[];
  readonly memberId: string;
  readonly status: string;
  readonly failureReason: string;
  readonly sessionIds: readonly string[];
  readonly text: string;
  readonly decisionId: string;
  readonly createdAt: number;
  readonly currentStep: number;
  readonly stepIndex: number;
  readonly steps: readonly string[];
  readonly totalSteps: number;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly durationMs: number;
}

export interface DecisionOptionItem {
  readonly id: string;
  readonly label: string;
  readonly files: readonly string[];
  readonly estimateMinutes: number;
  readonly reversible: boolean;
  readonly confidence: string;
  readonly recommended: boolean;
}

export interface DecisionItem {
  readonly id: string;
  readonly taskId: string;
  readonly question: string;
  readonly status: string;
  readonly selectedOptionId: string;
  readonly options: readonly DecisionOptionItem[];
  readonly createdAt: number;
  readonly resolvedAt: number;
  readonly resolvedSeq: number;
}

export interface UsageByGroupItem {
  readonly groupId: string;
  readonly day: string;
  readonly memberId: string;
  readonly used: number;
  readonly size: number;
  readonly cost: number;
  readonly tokenReported: boolean;
  readonly costReported: boolean;
  readonly currency: string;
  readonly estimated: boolean;
}

/** 任务中心的一件任务：界面只读，改任务只有调度能做。 */
export interface CenterTaskItem {
  readonly id: string;
  readonly parentId: string;
  readonly title: string;
  readonly goal: string;
  readonly repoPath: string;
  readonly status: string;
  readonly statusLabel: string;
  readonly version: number;
  readonly versionNote: string;
  readonly writeScope: readonly string[];
  readonly workspacePath: string;
  readonly readOnly: boolean;
  readonly steps: readonly string[];
  readonly verify: string;
  readonly blocked: string;
  /** 界面发的粗任务：只写了标题，等主助手补全步骤和验收再派。 */
  readonly needsSplit: boolean;
  /** 在右栏点过「停下」放回排队的：停在队里不再派，点「派出」才派。 */
  readonly held: boolean;
  /** 有人点名派过（主助手派的，或你点了「派出」）：有空位就派；没有的停在队里等派。 */
  readonly dispatchRequested: boolean;
  /** 风或电脑中途关掉、会话没了放回的：等你选接着做还是丢掉；中断前做到哪写在排队原因里。 */
  readonly interrupted: boolean;
  readonly claimMemberId: string;
  /** 主会话（Claude、Antigravity 这类）自己接的，不是成员经派活领的。 */
  readonly claimBySelf: boolean;
  /** 这一段从什么时候开始做；没人在做时为 0。 */
  readonly claimedAt: number;
  readonly leaseLeftMs: number | null;
  /** 最后一次报的「做到哪」：主会话接活、成员报在做时写的一句；没报过为空。 */
  readonly progressText: string;
  readonly progressAt: number;
  readonly progressBy: string;
  readonly lastMemberId: string;
  /** 交代这件的那段对话的编号（派活方经 task_publish 登记时带的）；不是在对话里登记的、老存档为空串。 */
  readonly sourceConversationId?: string;
  readonly attempt: number;
  readonly submissionSummary: string;
  /** 交回时任务仓库的提交号和分支（风命令行带上的）；只读件、读不到 git 的为空。只在详细里给主助手核对。 */
  readonly submissionCommit: string;
  readonly submissionBranch: string;
  /** 方案并行稿交上来的几份原稿；不是并行稿的为空。 */
  readonly drafts: readonly CenterDraftItem[];
  readonly changedFiles: readonly string[];
  readonly artifacts: readonly CenterArtifactItem[];
  readonly diffs: Readonly<Record<string, string>>;
  readonly reviewVerdict: string;
  readonly reviewNote: string;
  readonly stuckReason: string;
  readonly cancelReason: string;
  /** 通过后并回去走到哪：空串是不用并，pending 在并，merged 并完了，blocked 没并成。 */
  readonly mergeStatus: string;
  readonly mergeError: string;
  readonly updatedAt: number;
  readonly createdAt: number;
  readonly finishedAt: number;
  /** 交回的时刻；没交过为 0。 */
  readonly submittedAt: number;
  /** 只当分组、下面再拆的上级：不领不做，右栏不单列。 */
  readonly container: boolean;
  readonly dependsOn: readonly string[];
  readonly pinnedMember: string;
  /** 成员提出、等主助手点头的方案。 */
  readonly proposal: boolean;
  /** 排队为什么还没开始（后端结构化给的种类和卡住它的那几件）；老后端没有时为空。 */
  readonly blockedKind: string;
  readonly blockedRefs: readonly { readonly id: string; readonly title: string }[];
  /** 在做的那个会话；去对话看用。 */
  readonly claimSessionId: string;
  readonly lastSessionId: string;
  /** 后端标的：90 秒没报平安（疑似卡死）。 */
  readonly claimHung: boolean;
  /** 后端标的：正在做的这一步超时没进展。 */
  readonly claimStalled: boolean;
  /** 成员报平安时说的「正在做」和这一步从几点开始。 */
  readonly claimDoing: string;
  readonly claimDoingSince: number;
  /** 最后一次报平安的时刻；没报过为 0。 */
  readonly claimHeartbeatAt: number;
  /** 看门狗预警（命令久没输出、很久没动静）；没有为 null，手搭的件可以不带。 */
  readonly watchAlert?: WatchAlert | null;
  readonly taskType: string;
  readonly activeMs: number;
  readonly usageInput: number;
  readonly usageCost: number;
  readonly usageCurrency: string;
  readonly tokenReported: boolean;
  readonly costReported: boolean;
}

/** 方案并行稿的一份原稿：谁出的、出没出成、原文。 */
export interface CenterDraftItem {
  readonly memberId: string;
  readonly ok: boolean;
  readonly text: string;
}

export interface CenterArtifactItem {
  readonly path: string;
  readonly absolutePath: string;
  readonly type: string;
  readonly description: string;
}

export interface CenterEventItem {
  readonly taskId: string;
  readonly actor: string;
  readonly kind: string;
  readonly text: string;
  readonly at: number;
}

export interface CenterData {
  readonly tasks: readonly CenterTaskItem[];
  readonly events: readonly CenterEventItem[];
  /** 已结束的件一共多少；后端只发未结束的件时靠它显示件数，没给时为 -1。 */
  readonly finishedTotal: number;
  readonly schedulerAway: boolean;
  readonly storeProblem: string;
  /** 工作统计：三份全文不随状态发，点导出时才按 kind 向任务中心要（见 center-actions 的 fetchReport）。 */
  readonly reports: {
    readonly stats: {
      readonly byMember: readonly {
        name: string;
        tasks: number;
        accepted: number;
        duration: string;
        tokenReported: boolean;
        input: number;
        costReported: boolean;
        cost: number;
        currency: string;
      }[];
      readonly byType: readonly {
        name: string;
        tasks: number;
        accepted: number;
        duration: string;
        tokenReported: boolean;
        input: number;
        costReported: boolean;
        cost: number;
        currency: string;
      }[];
    };
  };
}

export interface TaskBoardData {
  /** 收到过后端的第一份状态；之前界面显示「正在读取」，不把空数据当成「还没有任务」。 */
  readonly loaded: boolean;
  readonly tasks: readonly TaskItem[];
  readonly decisions: readonly DecisionItem[];
  readonly usageByGroup: readonly UsageByGroupItem[];
  readonly center: CenterData;
  /** 派活给的逐成员名额，组头「空 M」「已满」和没开动的原因靠它。 */
  readonly capacity: readonly MemberCapacity[];
}

const EMPTY_CENTER: CenterData = {
  tasks: [],
  events: [],
  finishedTotal: -1,
  schedulerAway: false,
  storeProblem: '',
  reports: { stats: { byMember: [], byType: [] } },
};

const EMPTY: TaskBoardData = {
  loaded: false,
  tasks: [],
  decisions: [],
  usageByGroup: [],
  center: EMPTY_CENTER,
  capacity: [],
};

function parseUsage(value: unknown): UsageByGroupItem | null {
  const record = asDict(value);
  const groupId = str(record['groupId']);
  const day = str(record['day']);
  const memberId = str(record['memberId']);
  if (groupId === '' || day === '' || memberId === '') return null;
  return {
    groupId,
    day,
    memberId,
    used: num(record['used']),
    size: num(record['size']),
    cost: num(record['cost']),
    tokenReported: record['tokenReported'] !== false,
    costReported: record['costReported'] !== false,
    currency: str(record['currency']),
    estimated: record['estimated'] === true,
  };
}

function str(value: unknown): string {
  return text(value);
}

function num(value: unknown): number {
  return count(value);
}

function parseTask(value: unknown): TaskItem | null {
  const record = asDict(value);
  const id = str(record['id']);
  if (id === '') {
    return null;
  }
  return {
    id,
    title: str(record['title']) || '未命名任务',
    groupId: str(record['groupId']),
    memberIds: list(record['memberIds']).filter((item): item is string => typeof item === 'string'),
    memberId: str(record['memberId']),
    status: str(record['status']) || 'queued',
    failureReason: str(record['failureReason']),
    sessionIds: list(record['sessionIds']).filter(
      (item): item is string => typeof item === 'string',
    ),
    text: str(record['text']),
    decisionId: str(record['decisionId']),
    createdAt: num(record['createdAt']),
    currentStep: num(record['currentStep']),
    stepIndex: record['stepIndex'] === undefined ? -1 : num(record['stepIndex']),
    steps: list(record['steps']).filter((step): step is string => typeof step === 'string'),
    totalSteps: num(record['totalSteps']),
    startedAt: num(record['startedAt']),
    finishedAt: num(record['finishedAt']),
    durationMs: num(record['durationMs']),
  };
}

function parseDecision(value: unknown): DecisionItem | null {
  const record = asDict(value);
  const id = str(record['id']);
  if (id === '') {
    return null;
  }
  return {
    id,
    taskId: str(record['taskId']),
    question: str(record['question']) || '请选择怎么处理',
    status: str(record['status']) || 'open',
    selectedOptionId: str(record['selectedOptionId']),
    createdAt: num(record['createdAt']),
    resolvedAt: num(record['resolvedAt']),
    resolvedSeq: num(record['resolvedSeq']),
    options: list(record['options']).map((item) => {
      const option = asDict(item);
      return {
        id: str(option['id']),
        label: str(option['label']) || '未命名选项',
        files: list(option['files']).filter((file): file is string => typeof file === 'string'),
        estimateMinutes: num(option['estimateMinutes']),
        reversible: option['reversible'] === true,
        confidence: str(option['confidence']),
        recommended: option['recommended'] === true,
      };
    }),
  };
}

function strings(value: unknown): string[] {
  return list(value).filter((item): item is string => typeof item === 'string');
}

function parseDrafts(value: unknown): CenterDraftItem[] {
  return list(value)
    .map(asDict)
    .map((item) => ({
      memberId: str(item['memberId']),
      ok: item['ok'] === true,
      text: str(item['text']),
    }))
    .filter((item) => item.memberId !== '');
}

function parseArtifacts(value: unknown): CenterArtifactItem[] {
  return list(value).flatMap((item) => {
    const row = asDict(item);
    const path = str(row['path']);
    if (path === '') return [];
    return [
      {
        path,
        absolutePath: str(row['absolutePath']),
        type: str(row['type']) || '文件',
        description: str(row['description']),
      },
    ];
  });
}

function parseDiffs(value: unknown): Record<string, string> {
  const record = asDict(value);
  return Object.fromEntries(
    Object.entries(record).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string',
    ),
  );
}

function parseCenterTask(value: unknown): CenterTaskItem | null {
  const record = asDict(value);
  const id = str(record['id']);
  if (id === '') return null;
  const claim = asDict(record['claim']);
  const submission = asDict(record['submission']);
  const review = asDict(record['review']);
  const merge = asDict(record['merge']);
  const usage = asDict(record['usage']);
  const lease = record['leaseLeftMs'];
  const progress = asDict(record['progress']);
  return {
    id,
    parentId: str(record['parentId']),
    title: str(record['title']) || '未命名任务',
    goal: str(record['goal']),
    repoPath: str(record['repoPath']),
    status: str(record['status']) || 'open',
    statusLabel: str(record['statusLabel']) || '排队中',
    version: num(record['version']),
    versionNote: str(record['versionNote']),
    writeScope: strings(record['writeScope']),
    workspacePath: str(asDict(record['workspace'])['path']),
    readOnly: record['readOnly'] === true,
    steps: strings(record['steps']),
    verify: str(record['verify']),
    blocked: str(record['blocked']),
    needsSplit: record['needsSplit'] === true,
    held: record['held'] === true,
    dispatchRequested: record['dispatchRequested'] === true,
    interrupted: typeof record['interrupted'] === 'object' && record['interrupted'] !== null,
    claimMemberId: str(claim['memberId']),
    claimBySelf: claim['bySelf'] === true,
    claimedAt: num(claim['claimedAt']),
    progressText: str(progress['text']),
    progressAt: num(progress['at']),
    progressBy: str(progress['by']),
    leaseLeftMs: typeof lease === 'number' && Number.isFinite(lease) ? lease : null,
    lastMemberId: str(record['lastMemberId']),
    sourceConversationId: str(record['sourceConversationId']),
    attempt: num(record['attempt']),
    submissionSummary: str(submission['summary']),
    submissionCommit: str(submission['commit']),
    submissionBranch: str(submission['branch']),
    drafts: parseDrafts(submission['drafts']),
    changedFiles: strings(submission['changedFiles']),
    artifacts: parseArtifacts(submission['artifacts']),
    diffs: parseDiffs(submission['diffs']),
    reviewVerdict: str(review['verdict']),
    reviewNote: mainSessionWording(str(review['note'])),
    stuckReason: mainSessionWording(str(record['stuckReason'])),
    cancelReason: mainSessionWording(str(record['cancelReason'])),
    mergeStatus: str(merge['status']),
    mergeError: mainSessionWording(str(merge['error'])),
    updatedAt: num(record['updatedAt']),
    createdAt: num(record['createdAt']),
    finishedAt: num(record['finishedAt']),
    submittedAt: num(submission['at']),
    container: record['container'] === true || strings(record['children']).length > 0,
    dependsOn: strings(record['dependsOn']),
    pinnedMember: str(record['pinnedMember']),
    proposal: Object.keys(asDict(record['proposal'])).length > 0,
    blockedKind: str(record['blockedKind']),
    blockedRefs: list(record['blockedRefs']).flatMap((item) => {
      const ref = asDict(item);
      const refId = str(ref['id']);
      return refId === '' ? [] : [{ id: refId, title: str(ref['title']) }];
    }),
    claimSessionId: str(claim['sessionId']),
    lastSessionId: str(record['lastSessionId']),
    claimHung: claim['hung'] === true,
    claimStalled: str(claim['noProgressKey']) !== '',
    claimDoing: str(claim['doing']),
    claimDoingSince: num(claim['doingSince']),
    claimHeartbeatAt: num(claim['heartbeatAt']),
    watchAlert: parseWatchAlert(claim),
    taskType: str(record['taskType']),
    activeMs: num(record['activeMs']),
    usageInput: num(usage['input']),
    usageCost: num(usage['cost']),
    usageCurrency: str(usage['currency']),
    tokenReported: usage['tokenReported'] === true,
    costReported: usage['costReported'] === true,
  };
}

/** 一串任务原样数据转成界面用的；翻已结束时回执里带的那一页也走这里。 */
export function parseCenterTaskList(value: unknown): CenterTaskItem[] {
  return list(value)
    .map(parseCenterTask)
    .filter((task): task is CenterTaskItem => task !== null);
}

function parseStats(value: unknown) {
  const record = asDict(value);
  const parse = (raw: unknown) =>
    list(raw).map((item) => {
      const row = asDict(item);
      return {
        name: str(row['name']),
        tasks: num(row['tasks']),
        accepted: num(row['accepted']),
        duration: str(row['duration']),
        tokenReported: row['tokenReported'] === true,
        input: num(row['input']),
        costReported: row['costReported'] === true,
        cost: num(row['cost']),
        currency: str(row['currency']),
      };
    });
  return { byMember: parse(record['byMember']), byType: parse(record['byType']) };
}

/** reports 是状态里和 center 平级的那份（后端一直这样发），这里只取统计。 */
function parseCenter(value: unknown, reportsValue: unknown): CenterData {
  const record = asDict(value);
  const reports = asDict(reportsValue);
  return {
    tasks: parseCenterTaskList(record['tasks']),
    events: list(record['events']).map((item) => {
      const event = asDict(item);
      return {
        taskId: str(event['taskId']),
        actor: str(event['actor']),
        kind: str(event['kind']),
        // 后端记的动静里还有旧叫法，界面一律说「主会话」。
        text: mainSessionWording(str(event['text'])),
        at: num(event['at']),
      };
    }),
    finishedTotal:
      typeof record['finishedTotal'] === 'number' && Number.isFinite(record['finishedTotal'])
        ? record['finishedTotal']
        : -1,
    schedulerAway: record['schedulerAway'] === true,
    storeProblem: str(record['storeProblem']),
    reports: { stats: parseStats(reports['stats']) },
  };
}

export function parseTaskBoardState(value: unknown): TaskBoardData {
  const state = asDict(value);
  return {
    loaded: true,
    center: parseCenter(state['center'], state['reports']),
    tasks: list(state['tasks'])
      .map(parseTask)
      .filter((task): task is TaskItem => task !== null),
    decisions: list(state['decisions'])
      .map(parseDecision)
      .filter((decision): decision is DecisionItem => decision !== null),
    usageByGroup: list(state['usageByGroup'])
      .map(parseUsage)
      .filter((usage): usage is UsageByGroupItem => usage !== null),
    capacity: parseCapacity(state['members']),
  };
}

const store = createStore<TaskBoardData>(() => EMPTY);

/** 顶栏用量浮层经服务读同一份任务中心账，不 import 插件内部文件。 */
export const TASK_BOARD_USAGE = serviceRef<{ readonly store: typeof store }>('task-board.usage');

/** 对外口子：叫任务中心定位某张审批卡；回 false 是任务中心整页开不了。 */
export const TASK_BOARD_OPEN_APPROVAL = serviceRef<{
  readonly open: (approvalId: string) => boolean;
}>('task-board.open-approval');

export function useTaskBoard(): TaskBoardData {
  return useStore(store);
}

export function startTaskBoard(host: PluginHost): () => void {
  const refresh = (): void => {
    host.backend.command({ op: 'state' }).catch(() => undefined);
  };
  host.events.on('task-board/state', (event: Dict) => {
    const record = asDict(event);
    const type = str(record['type']);
    const owner = pluginEventOwner(type);
    if (type !== 'task-board/state' || owner === undefined || str(record['pluginId']) !== owner) {
      return;
    }
    store.setState(() => parseTaskBoardState(record['state']));
  });
  const onTest = (event: Event): void => {
    const detail = (event as CustomEvent<unknown>).detail;
    store.setState(() => parseTaskBoardState(detail));
  };
  // 命令面板的「打开任务中心」由整页贡献自动生成，这里不再另登记命令。
  window.addEventListener('task-board-test-state', onTest);
  host.connection.on((connected) => {
    if (connected) {
      refresh();
    }
  });
  // 对外的口子：别的插件按名字叫任务中心定位某张审批卡（名字和形状见 open-approval.ts 开头）。
  const stopOpenApproval = host.services.provide(TASK_BOARD_OPEN_APPROVAL, {
    open: (approvalId: string) => {
      const approvals = host.services.get(APPROVALS)?.store.getState();
      return runOpenApproval(
        {
          openPage: () => host.layout.openPage('main'),
          focus: (target) => host.focus.request(target),
          jump: (card) => {
            host.navigation.request('session', { sessionId: card.conversationId });
            host.focus.request(`approval:${card.approvalId}`);
            host.layout.show('center');
          },
        },
        approvals === undefined ? [] : pendingCards(approvals),
        approvalId,
      );
    },
  });
  // 用量那份放在最后提供：会话单测的假宿主只记最后一次提供的服务。
  const stopUsage = host.services.provide(TASK_BOARD_USAGE, { store });
  refresh();
  return () => {
    stopOpenApproval();
    stopUsage();
    window.removeEventListener('task-board-test-state', onTest);
  };
}
