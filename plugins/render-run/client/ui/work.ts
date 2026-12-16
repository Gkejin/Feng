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
  /** 成员自己量的这一步耗时（毫秒），没给是 0；风的程序模式子调用跑完才报，首尾时刻是同一刻，只能靠它。 */
  readonly durationMs: number;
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
  const measured = asDict(detail['_meta'])['durationMs'];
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
    durationMs:
      typeof measured === 'number' && Number.isFinite(measured) && measured > 0 ? measured : 0,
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

/**
 * 三档确定性标记只有字，不加颜色、底色、边框，也不做成按钮。
 * 确定的不标：结果本来就该是确定的，「确定」两个字挨着摘要像一颗确认按钮（走查第 67 条）。
 */
export const DETERMINACY_WORDS: Readonly<Record<Exclude<Determinacy, ''>, string>> = {
  certain: '',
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

/** 一步耗时到这么长才标时间；短的不标，免得十几行「0 秒」（走查第 2 条）。 */
export const LONG_STEP_MS = 10_000;

/**
 * 这一步用了多久：成员自己量过的（durationMs）最准；没量过按这一条首尾时刻算；
 * 还在做的从开始数到现在（live 是这一轮还在回话，停下了的不再往上走）。
 */
export function stepDuration(
  step: Pick<StepView, 'status' | 'at' | 'updatedAt' | 'durationMs'>,
  now: number,
  live: boolean,
): number {
  if (step.durationMs > 0) {
    return step.durationMs;
  }
  const end =
    live && step.status === 'in_progress' ? Math.max(now, step.updatedAt) : step.updatedAt;
  return Math.max(0, end - step.at);
}

/** 这一步要不要标耗时：还在做的走表，做完和没成的只标耗时长的；排队、等批准的不标。 */
export function showStepTime(
  step: Pick<StepView, 'status' | 'at' | 'updatedAt' | 'durationMs'>,
  now: number,
  live: boolean,
): boolean {
  if (step.status === 'in_progress') {
    return live;
  }
  if (step.status === 'pending') {
    return false;
  }
  return stepDuration(step, now, live) >= LONG_STEP_MS;
}

/**
 * 时长写法：四舍五入到秒（不是截掉，0.9 秒不写成 0 秒），不到 1 秒写「不到 1 秒」；
 * 十分钟以上只写到分钟，一小时以上写到小时和分钟。
 */
export function durationText(ms: number): string {
  const value = Number.isFinite(ms) ? Math.max(0, ms) : 0;
  if (value < 1000) {
    return '不到 1 秒';
  }
  const seconds = Math.round(value / 1000);
  if (seconds < 60) {
    return `${seconds} 秒`;
  }
  if (seconds < 600) {
    const minutes = Math.floor(seconds / 60);
    const rest = seconds % 60;
    return rest === 0 ? `${minutes} 分钟` : `${minutes} 分 ${rest} 秒`;
  }
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) {
    return `${minutes} 分钟`;
  }
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${hours} 小时` : `${hours} 小时 ${rest} 分`;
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
  /** 这一轮停在了没成的那步上：执行条不许折叠起来藏住它。中途没成、后面自己绕过去的不算。 */
  readonly hasFailure: boolean;
  /** 停住这一轮的那一步：重跑那排按钮只挂在它下面；整轮做成了就是空的。 */
  readonly failedId: string;
  readonly startedAt: number;
  readonly endedAt: number;
}

function isFailure(step: StepView): boolean {
  return step.status === 'failed' && step.approval !== 'rejected';
}

/** 步骤按发生先后排；摘要里的「第 N 步」就是展开后数到的第 N 步（走查第 67 条：失败排到最上面时对不上）。 */
export function orderSteps(steps: readonly StepView[]): readonly StepView[] {
  return [...steps].sort((left, right) => left.at - right.at || left.id.localeCompare(right.id));
}

/**
 * 这一轮是不是停在了没成的那步上：最后一个没成的步骤之后，再没有做成的步骤。
 * 中途没成、后面换个法子做成了的，整轮算做成，没成只标在那一步上（走查第 67 条）。
 */
export function blockingFailure(steps: readonly StepView[]): StepView | undefined {
  const ordered = orderSteps(steps);
  let last = -1;
  ordered.forEach((step, index) => {
    if (isFailure(step)) last = index;
  });
  if (last < 0) {
    return undefined;
  }
  const recovered = ordered.slice(last + 1).some((step) => step.status === 'completed');
  return recovered ? undefined : ordered[last];
}

/** 执行条的一行摘要和状态；live 表示这个成员这一轮还在回话。 */
export function describeWork(block: WorkBlock, live: boolean): WorkView {
  const steps = orderSteps(block.steps.map(stepOf));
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
  // 还在回话时没成的那步可能马上被绕过去：等这一轮停下再判它是不是停住了整轮。
  const failed = live ? undefined : blockingFailure(steps);
  const rejected = steps.find((step) => step.approval === 'rejected');
  const current =
    [...steps].reverse().find((step) => step.status === 'in_progress') ??
    [...steps].reverse().find((step) => step.status === 'pending');
  const base = {
    steps,
    plan,
    done,
    total,
    hasFailure: failed !== undefined,
    failedId: failed?.id ?? '',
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
 * 做完收成一行「跑了 N 步」（用时由执行条接在后面），答案紧跟在下面（走查第 66 条）。
 * 再补一句动了几个文件（一个没动就说没动）：要不要回头看改动只看这个；跑过的命令展开看。
 * 不说「可撤回」：只有工作副本里的会话有恢复点，执行条这里分不出来，不能替所有会话打包票。
 */
function doneSummary(steps: readonly StepView[]): string {
  const files = new Set(
    steps
      .filter((step) => ['edit', 'delete', 'move'].includes(step.kind))
      .flatMap((step) => step.paths),
  );
  const ran = `跑了 ${steps.length} 步`;
  return files.size > 0 ? `${ran}，动了 ${files.size} 个文件` : `${ran}，没动文件`;
}

/**
 * 没成那一步实际报了什么：取输出里最后几行有字的（命令报错多在末尾），先打码再上界面；
 * 只用成员交回的真实输出，没输出就是空的，不编一句。
 */
export function failureReason(step: Pick<StepView, 'output'>, maxLines = 3): string {
  const lines = step.output
    .split(/\r?\n/u)
    .map((line) => line.trimEnd())
    .filter((line) => line.trim() !== '');
  return redact(lines.slice(-maxLines).join('\n'));
}

/** 跑着的这一轮停下、做成了：收起来。没成、等批准的不收，中途没成过的也不收；「展开」档由人定。 */
export function shouldCollapse(
  before: WorkStatus,
  after: WorkStatus,
  level: 'summary' | 'standard' | 'full',
  hadFailure = false,
): boolean {
  const wasActive = before === 'running' || before === 'waiting';
  return wasActive && after === 'done' && level !== 'full' && !hadFailure;
}

/** 这一轮里有没有没成过的步骤（含后面自己绕过去的）：有就不自动收起，免得把它藏住。 */
export function hadFailure(steps: readonly StepView[]): boolean {
  return steps.some(isFailure);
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
