/** 执行条摘要（纯函数）：一段工具调用和计划算出状态、在干什么、第几步、每一步的证据。 */
import { redact } from '@feng/redact';
import { asDict, list, text, type TimelineItem, type WorkBlock } from '@host';

export type StepStatus = 'pending' | 'in_progress' | 'completed' | 'failed';
export type StepApproval =
  '' | 'pending' | 'approved' | 'rejected' | 'auto' | 'withdrawn' | 'expired';

export interface StepView {
  readonly id: string;
  readonly kind: string;
  readonly verb: string;
  readonly title: string;
  readonly status: StepStatus;
  readonly approval: StepApproval;
  readonly approvalId: string;
  readonly command: string;
  readonly paths: readonly string[];
  readonly output: string;
  readonly at: number;
  readonly updatedAt: number;
}

/** 展开区的一行：要么普通一步，要么连续读同一目录并成的一组。 */
export type StepRow =
  | { readonly kind: 'step'; readonly step: StepView }
  | { readonly kind: 'reads'; readonly dir: string; readonly steps: readonly StepView[] };

function dirOf(path: string): string {
  const value = path.replace(/\\/g, '/');
  const at = value.lastIndexOf('/');
  return at < 0 ? '' : value.slice(0, at);
}

/** 连着读同一个目录至少三步才并组；其它顺序照原样留着。 */
export function groupSteps(steps: readonly StepView[]): readonly StepRow[] {
  const rows: StepRow[] = [];
  let buffer: StepView[] = [];
  let dir = '';
  const flush = (): void => {
    if (buffer.length >= 3) {
      rows.push({ kind: 'reads', dir, steps: buffer });
    } else {
      for (const step of buffer) {
        rows.push({ kind: 'step', step });
      }
    }
    buffer = [];
    dir = '';
  };
  for (const step of steps) {
    const next = step.kind === 'read' && step.paths.length > 0 ? dirOf(step.paths[0] ?? '') : '';
    if (next !== '' && next === dir) {
      buffer.push(step);
      continue;
    }
    flush();
    if (next !== '') {
      dir = next;
      buffer = [step];
    } else {
      rows.push({ kind: 'step', step });
    }
  }
  flush();
  return rows;
}

/** 执行条每一步的动词：照规范只用短动词，协议里的字眼不上界面。 */
export const STEP_VERBS: Readonly<Record<string, string>> = {
  read: '读',
  edit: '改',
  delete: '删',
  move: '挪',
  search: '搜',
  execute: '跑',
  think: '想',
  fetch: '查网页',
  switch_mode: '换模式',
  question: '问你',
  other: '用工具',
};

const DOING: Readonly<Record<string, string>> = {
  read: '在读',
  edit: '在改',
  delete: '在删',
  move: '在挪',
  search: '在搜',
  execute: '在跑',
  think: '在思考',
  fetch: '在查网页',
  switch_mode: '在换模式',
  question: '在等你回答',
  other: '在用工具',
};

const STEP_STATUSES: readonly StepStatus[] = ['pending', 'in_progress', 'completed', 'failed'];
const APPROVALS: readonly StepApproval[] = [
  'pending',
  'approved',
  'rejected',
  'auto',
  'withdrawn',
  'expired',
];

function outputOf(detail: Readonly<Record<string, unknown>>): string {
  const parts: string[] = [];
  for (const entry of list(detail['content'])) {
    const record = asDict(entry);
    const type = text(record['type']);
    if (type === 'content') {
      const body = text(asDict(record['content'])['text']);
      if (body !== '') {
        parts.push(body);
      }
    } else if (type === 'diff') {
      parts.push(`改动：${text(record['path'])}`);
    }
    // terminal 只带一个终端编号：风不接成员的终端、拿不到里面的字，编号对人没用，跳过它让原始输出顶上。
  }
  if (parts.length > 0) {
    return parts.join('\n');
  }
  // 成员给了正文就看正文；原始输出多半是同一件事的另一份，只在没有正文时拿来顶上。
  const raw = detail['rawOutput'];
  if (typeof raw === 'string') {
    return raw;
  }
  const record = asDict(raw);
  const streams = [text(record['stdout']), text(record['stderr'])].filter((part) => part !== '');
  if (streams.length > 0) {
    return streams.join('\n');
  }
  return Object.keys(record).length > 0 ? JSON.stringify(record, null, 2) : '';
}

export function stepOf(item: TimelineItem): StepView {
  const detail = item.detail;
  const kind = text(detail['kind'], 'other');
  const status = text(detail['status'], 'pending');
  const approval = text(detail['approval']);
  const rawInput = asDict(detail['rawInput']);
  const paths = list(detail['locations'])
    .map((location) => text(asDict(location)['path']))
    .filter((path) => path !== '');
  return {
    id: item.id,
    kind,
    verb: STEP_VERBS[kind] ?? STEP_VERBS['other'] ?? '用工具',
    title: item.text,
    status: STEP_STATUSES.includes(status as StepStatus) ? (status as StepStatus) : 'pending',
    approval: APPROVALS.includes(approval as StepApproval) ? (approval as StepApproval) : '',
    approvalId: text(detail['approvalId']),
    command: text(rawInput['command']) || text(rawInput['cmd']),
    paths,
    output: outputOf(detail),
    at: item.at,
    updatedAt: item.updatedAt,
  };
}

export interface PlanEntry {
  readonly content: string;
  readonly status: string;
}

export function planOf(item: TimelineItem | null): readonly PlanEntry[] {
  if (item === null) {
    return [];
  }
  const entries = list(item.detail['entries']);
  return (entries.length > 0 ? entries : list(item.detail['plan'])).map((entry) => {
    // ACP 规范给的是 { content, status }；有的成员只给一串字，当作还没开始的步骤。
    if (typeof entry === 'string') {
      return { content: entry, status: 'pending' };
    }
    const record = asDict(entry);
    return {
      content: text(record['content']) || text(record['title']) || text(record['step']),
      status: text(record['status'], 'pending'),
    };
  });
}

export type Determinacy = '' | 'certain' | 'likely' | 'uncertain';

/** 三档确定性标记只有字，不加颜色、底色、边框，也不做成按钮。 */
export const DETERMINACY_WORDS: Readonly<Record<Exclude<Determinacy, ''>, string>> = {
  certain: '确定',
  likely: '可能',
  uncertain: '拿不准',
};

/** 拿不准时摘要只陈述后端给的事实；其余档位保留执行条自己算出的摘要。 */
export function summaryWithDeterminacy(
  view: WorkView,
  level: Determinacy,
  backendSummary: string,
): string {
  return level === 'uncertain' && backendSummary !== '' ? backendSummary : view.summary;
}

/** 做完那一轮里没动的计划项写「没做」，不写「排队」；成员给了认不出的状态写「状态没取到」，不露英文。 */
export function planStateText(status: string, done: boolean): string {
  if (done && status === 'pending') {
    return '没做';
  }
  return PLAN_STATE_WORDS[status] ?? '状态没取到';
}

/** 做成的一步耗时到这么长才标时间；短的不标，免得十几行「0 秒」（走查第 2 条）。 */
export const LONG_STEP_MS = 10_000;

/** 这一步要不要标耗时：没做成、还在做、等人的都标，做成的只标耗时长的。 */
export function showStepTime(step: Pick<StepView, 'status' | 'at' | 'updatedAt'>): boolean {
  return step.status !== 'completed' || step.updatedAt - step.at >= LONG_STEP_MS;
}

/** 做成的计划项前面已经有勾，不再写「成功」；ACP 规范只有前三个；有的成员会给失败、取消，照 4.7 的主态词说。 */
export const PLAN_STATE_WORDS: Readonly<Record<string, string>> = {
  completed: '',
  in_progress: '执行中',
  pending: '排队',
  failed: '失败',
  cancelled: '已取消',
  canceled: '已取消',
};

/** 单个词的状态标签统一用 4.7 的六个主态词；整句摘要与提示仍说口语。 */
export function stepStateText(step: StepView): string {
  const asking = step.kind === 'question';
  if (step.approval === 'pending') {
    return asking ? '等你回答' : '等批准';
  }
  if (step.approval === 'rejected') {
    return asking ? '你没同意' : '你没批准';
  }
  if (step.approval === 'withdrawn') {
    return '已撤回';
  }
  if (step.approval === 'expired') {
    return '已失效';
  }
  if (asking && step.approval === 'approved') {
    return '你同意了';
  }
  switch (step.status) {
    case 'completed':
      // 做成了不写字：勾和时间已经说明（走查第 2、41 条），失败、等批准这类才写。
      return '';
    case 'failed':
      return '失败';
    case 'in_progress':
      if (step.approval === 'approved') {
        return '批准了，执行中';
      }
      if (step.approval === 'auto') {
        return '自动放行，执行中';
      }
      return '执行中';
    default:
      return '排队';
  }
}

export type WorkStatus = 'waiting' | 'running' | 'failed' | 'rejected' | 'stopped' | 'done';

export interface WorkView {
  readonly status: WorkStatus;
  readonly summary: string;
  readonly steps: readonly StepView[];
  readonly plan: readonly PlanEntry[];
  readonly done: number;
  readonly total: number;
  /** 有没成的步骤：执行条不许折叠起来藏住它。 */
  readonly hasFailure: boolean;
  readonly startedAt: number;
  readonly endedAt: number;
}

function isFailure(step: StepView): boolean {
  return step.status === 'failed' && step.approval !== 'rejected';
}

/** 失败的那一步排到最上面，其余保持原先后；失败永不折叠，先让人看见。 */
export function orderSteps(steps: readonly StepView[]): readonly StepView[] {
  return [...steps].sort((left, right) => {
    const failedLeft = isFailure(left) ? 1 : 0;
    const failedRight = isFailure(right) ? 1 : 0;
    return failedRight - failedLeft || left.at - right.at || left.id.localeCompare(right.id);
  });
}

/** 执行条的一行摘要和状态；live 表示这个成员这一轮还在回话。 */
export function describeWork(block: WorkBlock, live: boolean): WorkView {
  const steps = block.steps.map(stepOf);
  const plan = planOf(block.plan);
  const total = plan.length > 0 ? plan.length : steps.length;
  const done =
    plan.length > 0
      ? plan.filter((entry) => entry.status === 'completed').length
      : steps.filter((step) => step.status === 'completed').length;
  const times = [...block.steps, ...(block.plan === null ? [] : [block.plan])];
  // 从这一轮起算（模型先想的那段也算），没给就退回第一步开始的时刻。
  const startedAt = Math.min(
    ...times.map((item) => item.at),
    ...(block.startedAt === undefined || block.startedAt <= 0 ? [] : [block.startedAt]),
  );
  const endedAt = Math.max(...times.map((item) => item.updatedAt));
  const waiting = steps.find((step) => step.approval === 'pending');
  const failed = steps.find(isFailure);
  const rejected = steps.find((step) => step.approval === 'rejected');
  const current =
    [...steps].reverse().find((step) => step.status === 'in_progress') ??
    [...steps].reverse().find((step) => step.status === 'pending');
  const base = {
    steps: orderSteps(steps),
    plan,
    done,
    total,
    hasFailure: failed !== undefined,
    startedAt,
    endedAt,
  };

  // 提问那步跟展开后的步骤标签说同一个词：等你回答、你没同意，不说批准。
  if (waiting !== undefined) {
    const head = waiting.kind === 'question' ? '等你回答' : '等你批准';
    return { ...base, status: 'waiting', summary: `${head}：${waiting.title}` };
  }
  if (live) {
    const doing =
      current === undefined
        ? '在思考下一步'
        : `${DOING[current.kind] ?? DOING['other'] ?? '在用工具'}：${current.title}`;
    return { ...base, status: 'running', summary: doing };
  }
  if (failed !== undefined) {
    const index = steps.indexOf(failed) + 1;
    return { ...base, status: 'failed', summary: `第 ${index} 步没成：${failed.title}` };
  }
  if (rejected !== undefined) {
    const head = rejected.kind === 'question' ? '你没同意' : '你没批准';
    return { ...base, status: 'rejected', summary: `${head}：${rejected.title}` };
  }
  if (current !== undefined) {
    return { ...base, status: 'stopped', summary: `停下了，做完 ${done}/${total} 步` };
  }
  return { ...base, status: 'done', summary: doneSummary(steps) };
}

/**
 * 做完那句只说查得到的影响：改、删、挪了几个文件，跑了几条命令。
 * 不说「可撤回」：只有工作副本里的会话有恢复点，执行条这里分不出来，不能替所有会话打包票。
 * 跑过命令就不说「没动文件」：命令也可能改文件，执行条看不到它改了什么。
 */
function doneSummary(steps: readonly StepView[]): string {
  const files = new Set(
    steps
      .filter((step) => ['edit', 'delete', 'move'].includes(step.kind))
      .flatMap((step) => step.paths),
  );
  const commands = steps.filter((step) => step.kind === 'execute').length;
  const ran = commands > 0 ? `，跑了 ${commands} 条命令` : '';
  if (files.size > 0) {
    return `做完了，动了 ${files.size} 个文件${ran}`;
  }
  return commands > 0
    ? `做完了，共 ${steps.length} 步${ran}`
    : `做完了，共 ${steps.length} 步，没动文件，不用撤回`;
}

/** 交给管家的那段话：哪一步、命令和输出最后 20 行；先打码，令牌和密码不进对话。 */
export function failedStepSummary(step: StepView): string {
  const tail = step.output.split(/\r?\n/u).slice(-20).join('\n');
  return redact(
    [
      `成员这一步没成：${step.verb} ${step.title}`,
      step.command === '' ? '' : `命令：${step.command}`,
      tail === '' ? '' : `输出最后几行：\n${tail}`,
      '帮我看看怎么回事、下一步怎么做。',
    ]
      .filter((line) => line !== '')
      .join('\n'),
  );
}
