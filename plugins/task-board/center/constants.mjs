/** 任务中心的状态与时限常量：状态键、界面叫法、方案叫法，以及领活、心跳、看门狗预警、催验、自动通过这些判定的时限；超时只报警，不擅自判失联或卡住、不放开写范围。 */

import { TASK_CENTER_AWAIT_DISPATCH } from '@feng/contracts';

/** 状态：排队中、进行中、待验收、已完成、卡住、待重排、失联、已取消。 */
export const STATUS = Object.freeze({
  open: 'open',
  claimed: 'claimed',
  submitted: 'submitted',
  accepted: 'accepted',
  stuck: 'stuck',
  replan: 'replan',
  lost: 'lost',
  cancelled: 'cancelled',
});

/**
 * 排队的件还没人点名派时的说法：成员只在主会话（feng MCP 点名派）或用户点「派出」时开工，
 * 任务中心不自动派。句子定义在契约（TASK_CENTER_AWAIT_DISPATCH），后端、界面、MCP 摘要同用一份。
 */
export const AWAIT_DISPATCH = TASK_CENTER_AWAIT_DISPATCH;

/** 中断了的件排队原因开头那几个字：风或电脑中途关掉、会话没了，等人选接着做还是丢掉。 */
export const INTERRUPTED_PREFIX = '中断了：';

/** 占着写范围的状态：进行中和待验收的都占着，验收过了或退回放开前别人不能改同一批文件。 */
export const HOLDING = new Set([STATUS.claimed, STATUS.submitted]);

export const STATUS_LABELS = Object.freeze({
  open: '排队中',
  claimed: '进行中',
  submitted: '待验收',
  accepted: '已完成',
  stuck: '卡住',
  replan: '待重排',
  lost: '失联',
  cancelled: '已取消',
});

/**
 * 方案里给这几个状态起了另一种叫法：和界面叫法（STATUS_LABELS）一样认，
 * 筛任务、查任务都从这里取，别处不另记一份，免得两边叫法走岔。
 */
export const STATUS_ALIASES = Object.freeze({
  open: ['待领'],
  claimed: ['在做'],
  submitted: ['已交'],
  accepted: ['通过'],
  replan: ['要重排'],
  cancelled: ['作废'],
});

/** 英文键、界面叫法、方案叫法都认成英文状态键；认不出的原样回，调用方自己看得出筛不到。 */
export function statusKeyOf(raw) {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (trimmed === '') return '';
  if (Object.hasOwn(STATUS_LABELS, trimmed)) return trimmed;
  const labeled = Object.entries(STATUS_LABELS).find(([, label]) => label === trimmed);
  if (labeled !== undefined) return labeled[0];
  const aliased = Object.entries(STATUS_ALIASES).find(([, names]) => names.includes(trimmed));
  if (aliased !== undefined) return aliased[0];
  return trimmed;
}

/** 领到以后多久没续就算无响应：续租由辅助蜂群的任何一次调用、或派活看到会话还在跑时自动做。 */
export const LEASE_MS = 30 * 60_000;
/** 主会话自己接的活多久没报进展算无响应：它一轮常做一两个小时，比成员宽；到点没报，界面上看得出没人在管了。 */
export const SELF_LEASE_MS = 4 * 60 * 60_000;
/** 会话每 30 秒报一声平安；连着 3 次没报（90 秒）只报警、界面标疑似卡死，不改状态、不放开写范围，由上级定夺。 */
export const HUNG_AFTER_MS = 90_000;
/** 报过平安的会话连着 5 分钟没报：只发看门狗预警，不标无响应、不放开文件；真进程退出另由 processExited 收。 */
export const HUNG_RELEASE_MS = 5 * 60_000;
/** 报平安只说明进程还在，不等于在干活：领活、报进展、交回这些真动静 5 分钟没有只报警，不判失联、不放开文件。 */
export const REAL_ACTIVITY_LOST_MS = 5 * 60_000;
/** 成员会话 3 分钟没有模型请求、思考或输出事件只报警；生成视频这类自带长耗时的模型放到 5 分钟。 */
export const SESSION_IDLE_STUCK_MS = 3 * 60_000;
export const VIDEO_SESSION_IDLE_STUCK_MS = 5 * 60_000;

/** 一件活从领走到现在挂了这么久（12 小时）还没交：只报警，不擅自标无响应、不放开文件。 */
export const MAX_CLAIM_MS = 12 * 60 * 60_000;
/** 同一类看门狗预警多久没新进展再提醒一次；顺延期内的重复报警一律压住。 */
export const WATCH_ALERT_REPEAT_MS = 5 * 60_000;
/** 上级选择「继续」时默认顺延多久，只压住重复报警，不改任务状态、不替成员续租。 */
export const DEFAULT_WATCH_EXTEND_MS = 10 * 60_000;
/** 报平安时没给这一步自带的超时就按 10 分钟算；长命令跑自己的超时。 */
export const DEFAULT_DOING_TIMEOUT_MS = 10 * 60_000;

/** 会话进程退出时，会话记录最后几行最多留这么多字。 */
export const EXIT_TAIL_LIMIT = 600;
/** 验收不过达到上限（两次）后不再退回原人，等调度换人或拆细。 */
export const MAX_REJECTS = 2;
/** 会话起不来、没登录、额度用完、中途崩这类失败，换人换模型重试几次后等调度重排。 */
export const MAX_SESSION_FAILURES = 3;
/** 调度（群里的主脑）多久没动静就在界面上标「主脑不在」：进行中的照做，待验收的排着等它回来验。 */
export const SCHEDULER_AWAY_MS = 30 * 60_000;

/** 标题是任务列表里一行的字，太长折成几行看不清；和界面 new-task.ts 同一个上限。 */
export const TITLE_MAX = 120;
/** 待验收太久没人验，发一次催验事件；不自动放开写范围，改动还在里面。 */
export const REVIEW_NUDGE_MS = 60 * 60_000;
/** 机器能核的件自动通过时每五件抽一件留给主会话：核得了的也不能全信机器，留一份人工看。 */
export const AUTO_ACCEPT_SAMPLE = 5;
