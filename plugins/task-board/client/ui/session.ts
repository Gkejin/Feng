/**
 * 任务清单前端数据：只收 task-board/state，按任务和决策门存下来；不自己编状态。
 * e2e 用 task-board-test-state 造状态，和线上走同一个解析函数。
 */
import {
  asDict,
  count,
  createStore,
  list,
  serviceRef,
  text,
  useStore,
  type Dict,
  type PluginHost,
} from '@host';
import { pluginEventOwner } from '@feng/contracts';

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
  readonly attempt: number;
  readonly submissionSummary: string;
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
  readonly paused: boolean;
  readonly schedulerAway: boolean;
  readonly storeProblem: string;
  readonly reports: {
    readonly handoff: string;
    readonly changes: string;
    readonly diary: {
      readonly date: string;
      readonly filename: string;
      readonly text: string;
    };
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
  readonly tasks: readonly TaskItem[];
  readonly decisions: readonly DecisionItem[];
  readonly usageByGroup: readonly UsageByGroupItem[];
  readonly center: CenterData;
}

const EMPTY_CENTER: CenterData = {
  tasks: [],
  events: [],
  paused: false,
  schedulerAway: false,
  storeProblem: '',
  reports: {
    handoff: '',
    changes: '',
    diary: { date: '', filename: '风-今日日记.md', text: '' },
    stats: { byMember: [], byType: [] },
  },
};

const EMPTY: TaskBoardData = { tasks: [], decisions: [], usageByGroup: [], center: EMPTY_CENTER };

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
    statusLabel: str(record['statusLabel']) || '待接手',
    version: num(record['version']),
    versionNote: str(record['versionNote']),
    writeScope: strings(record['writeScope']),
    workspacePath: str(asDict(record['workspace'])['path']),
    readOnly: record['readOnly'] === true,
    steps: strings(record['steps']),
    verify: str(record['verify']),
    blocked: str(record['blocked']),
    needsSplit: record['needsSplit'] === true,
    claimMemberId: str(claim['memberId']),
    claimBySelf: claim['bySelf'] === true,
    claimedAt: num(claim['claimedAt']),
    progressText: str(progress['text']),
    progressAt: num(progress['at']),
    progressBy: str(progress['by']),
    leaseLeftMs: typeof lease === 'number' && Number.isFinite(lease) ? lease : null,
    lastMemberId: str(record['lastMemberId']),
    attempt: num(record['attempt']),
    submissionSummary: str(submission['summary']),
    drafts: parseDrafts(submission['drafts']),
    changedFiles: strings(submission['changedFiles']),
    artifacts: parseArtifacts(submission['artifacts']),
    diffs: parseDiffs(submission['diffs']),
    reviewVerdict: str(review['verdict']),
    reviewNote: str(review['note']),
    stuckReason: str(record['stuckReason']),
    cancelReason: str(record['cancelReason']),
    mergeStatus: str(merge['status']),
    mergeError: str(merge['error']),
    updatedAt: num(record['updatedAt']),
    taskType: str(record['taskType']),
    activeMs: num(record['activeMs']),
    usageInput: num(usage['input']),
    usageCost: num(usage['cost']),
    usageCurrency: str(usage['currency']),
    tokenReported: usage['tokenReported'] === true,
    costReported: usage['costReported'] === true,
  };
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

function parseCenter(value: unknown): CenterData {
  const record = asDict(value);
  const reports = asDict(record['reports']);
  const diary = asDict(reports['diary']);
  return {
    tasks: list(record['tasks'])
      .map(parseCenterTask)
      .filter((task): task is CenterTaskItem => task !== null),
    events: list(record['events']).map((item) => {
      const event = asDict(item);
      return {
        taskId: str(event['taskId']),
        actor: str(event['actor']),
        kind: str(event['kind']),
        text: str(event['text']),
        at: num(event['at']),
      };
    }),
    paused: record['paused'] === true,
    schedulerAway: record['schedulerAway'] === true,
    storeProblem: str(record['storeProblem']),
    reports: {
      handoff: str(reports['handoff']),
      changes: str(reports['changes']),
      diary: {
        date: str(diary['date']),
        filename: str(diary['filename']) || '风-今日日记.md',
        text: str(diary['text']),
      },
      stats: parseStats(reports['stats']),
    },
  };
}

export function parseTaskBoardState(value: unknown): TaskBoardData {
  const state = asDict(value);
  return {
    center: parseCenter(state['center']),
    tasks: list(state['tasks'])
      .map(parseTask)
      .filter((task): task is TaskItem => task !== null),
    decisions: list(state['decisions'])
      .map(parseDecision)
      .filter((decision): decision is DecisionItem => decision !== null),
    usageByGroup: list(state['usageByGroup'])
      .map(parseUsage)
      .filter((usage): usage is UsageByGroupItem => usage !== null),
  };
}

const store = createStore<TaskBoardData>(() => EMPTY);

/** 顶栏用量浮层经服务读同一份任务清单账，不 import 插件内部文件。 */
export const TASK_BOARD_USAGE = serviceRef<{ readonly store: typeof store }>('task-board.usage');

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
  host.commands.register('task-board.show', {
    label: '任务清单',
    keywords: ['等你处理', '审批', '右栏'],
    // 窄屏切到那一页，中宽开抽屉；宽档右栏本来就在，就只把焦点落到任务清单上。
    run: () => {
      host.layout.show('right');
      host.focus.request('task-board:top');
    },
  });
  window.addEventListener('task-board-test-state', onTest);
  host.connection.on((connected) => {
    if (connected) {
      refresh();
    }
  });
  const stopUsage = host.services.provide(TASK_BOARD_USAGE, { store });
  refresh();
  return () => {
    stopUsage();
    window.removeEventListener('task-board-test-state', onTest);
  };
}
