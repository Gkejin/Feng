/**
 * 右栏任务中心的纯逻辑：一件活归哪一组、执行人怎么叫、做了多久和为什么还没开始怎么说。
 * 组件只管画；时间都由调用方传进来的 now 算，渲染里不取当前时刻。
 */
import { TASK_CENTER_AWAIT_DISPATCH } from '@feng/contracts';
import type { CenterTaskItem } from './session';
import { watchAlertRowText, watchAlertShown } from './watch-alert';

/** 卡住、排队中先露几件，其余「还有 N 件」原地展开：两组同一个折叠阈值。 */
export const PREVIEW_COUNT = 5;
/** 已结束一次取多少件。 */
export const FINISHED_PAGE = 20;
/** 取消后能撤销多久：设计手册 08a 1.2 给 5–10 秒，长时间看屏有压力的人取长的那头。 */
export const UNDO_MS = 10_000;
/** 停下后回到排队的那件，行里这么写；再被领走就换回平常的排队原因。 */
export const STOPPED_TEXT = '已停下 · 做了一半的改动留在原处';
/** 点了「停下」等多久还没回到排队，就不再显示「正在停下」，按钮放开能再点。 */
export const STOP_WAIT_MS = 60_000;

const NEEDS_USER_TYPE = '等本人';
const NEEDS_USER_PREFIX = /^等本人[：:]\s*/u;
/** 主会话自己接活时报的名字五花八门（带「主」字的那几种），一律叫主会话。 */
const MAIN_ASSISTANT = /主(会话|助手|脑)|^scheduler$/u;
/** 全是小写字母数字的编号：名单里查不到时多半是内部编号，不露给人看。 */
const INTERNAL_ID = /^[a-z0-9._-]+$/u;

export type SectionKey = 'user' | 'stuck' | 'running' | 'queued' | 'review' | 'finished' | 'hidden';

/** 一件活算不算已结束：取消的算；验收通过但改动还在合或没合成的，界面还要看，算没结束。 */
export function isFinishedTask(task: CenterTaskItem): boolean {
  if (task.status === 'cancelled') return true;
  return (
    task.status === 'accepted' && task.mergeStatus !== 'pending' && task.mergeStatus !== 'blocked'
  );
}

/** 要本人出面的件：任务类型写「等本人」，老数据按标题前缀认。 */
export function needsUser(task: CenterTaskItem): boolean {
  return task.taskType === NEEDS_USER_TYPE || NEEDS_USER_PREFIX.test(task.title);
}

/** 列表里的标题：「等本人：」已经由所在的组说了，不再重复。 */
export function displayTitle(task: CenterTaskItem): string {
  return task.title.replace(NEEDS_USER_PREFIX, '') || task.title;
}

/** 一件活归哪一组。只当分组的上级不单列。 */
export function sectionOf(task: CenterTaskItem): SectionKey {
  if (task.container) return 'hidden';
  if (isFinishedTask(task)) return 'finished';
  if (needsUser(task)) return 'user';
  if (task.mergeStatus === 'blocked') return 'stuck';
  if (task.status === 'stuck' || task.status === 'lost' || task.status === 'replan') return 'stuck';
  if (task.status === 'claimed') return 'running';
  if (task.status === 'submitted' || task.status === 'accepted') return 'review';
  if (task.status === 'open') return 'queued';
  return 'hidden';
}

/** 一段时长的说法：不到 1 分钟回空串，由调用方说「刚开始」这类话。 */
export function spanText(ms: number): string {
  const minutes = Math.floor(Math.max(0, ms) / 60_000);
  if (minutes < 1) return '';
  if (minutes < 60) return `${String(minutes)} 分钟`;
  const hours = Math.floor(minutes / 60);
  if (hours >= 24) return `${String(Math.floor(hours / 24))} 天`;
  const rest = minutes % 60;
  return rest === 0 ? `${String(hours)} 小时` : `${String(hours)} 小时 ${String(rest)} 分钟`;
}

/** 派活程序连着几轮派不出件时报的停摆：几点起、卡在哪。派得动了、老版本没带这项时为空。 */
export interface DispatchStall {
  readonly since: number;
  readonly reason: string;
}

/** 停摆那句：「没成员能接 · 停了 12 分钟」；不到 1 分钟只写原因，没停摆回空串。 */
export function stallText(stall: DispatchStall | null | undefined, now: number): string {
  if (stall === null || stall === undefined || stall.reason === '') return '';
  const span = spanText(now - stall.since);
  return span === '' ? stall.reason : `${stall.reason} · 停了 ${span}`;
}

function join(...parts: readonly string[]): string {
  return parts.filter((part) => part !== '').join(' · ');
}

/**
 * 西文名字挨着汉字时空一格（「指定给 Marvis」「Claude 没能做完」），中文名字原样；
 * side 说名字哪一边挨着汉字，挨着标点的那边不空。
 */
export function padLatin(name: string, side: 'before' | 'after' | 'both'): string {
  const before = side !== 'after' && /^[A-Za-z0-9]/u.test(name) ? ' ' : '';
  const after = side !== 'before' && /[A-Za-z0-9]$/u.test(name) ? ' ' : '';
  return `${before}${name}${after}`;
}

/**
 * 成员编号认成名字的那一套，执行人和工作统计共用：名单里有的写名字，主会话自己接的写主会话；
 * 都认不出回空串，由调用方决定写什么。
 */
export function knownMemberName(memberId: string, labelOf: (id: string) => string): string {
  const id = memberId.trim();
  if (id === '') return '';
  const label = labelOf(id).trim();
  if (label !== '' && label !== id) return label;
  if (MAIN_ASSISTANT.test(id)) return '主会话';
  return '';
}

/** 执行人：认得的写名字；领的时候报了名字的照写；全是小写编号、真查不到的写未知成员。 */
export function doerName(memberId: string, labelOf: (id: string) => string): string {
  const id = memberId.trim();
  const known = knownMemberName(id, labelOf);
  if (known !== '') return known;
  if (id === '' || INTERNAL_ID.test(id)) return '未知成员';
  return id;
}

/** 这件现在在谁手里（在做的看领的人，别的看最后一个经手的）。 */
export function doerOf(task: CenterTaskItem): string {
  return task.claimMemberId || task.lastMemberId;
}

export interface MetaLine {
  readonly text: string;
  /** 后端标了联系不上或很久没动静：这一行换警示色。 */
  readonly warn: boolean;
}

/** 最新一句进展：报平安带的「正在做」和报进展写的那句，哪个新用哪个。 */
function latestNote(task: CenterTaskItem): { readonly note: string; readonly fromDoing: boolean } {
  const doing = task.claimDoing.trim();
  const progress = task.progressText.trim();
  if (doing !== '' && (progress === '' || task.claimDoingSince >= task.progressAt)) {
    return { note: doing, fromDoing: true };
  }
  return { note: progress, fromDoing: false };
}

/**
 * 进行中那一行：「做了 12 分钟 · 最新一句进展」。联系不上、很久没动静时整行换成警示
 * （「5 分钟联系不上」「10 分钟没动静」）：272px 窄栏里警示放在后面会被省略号截掉。
 */
export function runningMeta(task: CenterTaskItem, now: number): MetaLine {
  const since = task.claimedAt;
  const span = since > 0 ? spanText(now - since) : '';
  const doneFor = since <= 0 ? '' : span === '' ? '刚开始' : `做了 ${span}`;
  if (task.claimHung) {
    const gap = spanText(now - (task.claimHeartbeatAt || since)) || '1 分钟';
    return { text: `${gap}联系不上`, warn: true };
  }
  // 看门狗报了、本人还没说继续等：不点开也要看得到。
  if (watchAlertShown(task.watchAlert)) {
    return { text: watchAlertRowText(task.watchAlert, now), warn: true };
  }
  const { note, fromDoing } = latestNote(task);
  if (task.claimStalled) {
    const quiet = fromDoing && task.claimDoingSince > 0 ? spanText(now - task.claimDoingSince) : '';
    return { text: `${quiet === '' ? '好一阵' : quiet}没动静`, warn: true };
  }
  return { text: join(doneFor, note), warn: false };
}

/**
 * 卡在哪：合不进去、长时间没回音、没做成、成员自己报的原因。
 * 合不进去的原始报错多是 git 冲突原文，不放进行里，收在「详细要求和改动」。
 */
export function stuckReason(task: CenterTaskItem, name: string): string {
  if (task.mergeStatus === 'blocked') return '改动没合进去';
  if (task.status === 'lost') return `${padLatin(name, 'after')}长时间没回音`;
  if (task.status === 'replan') return `${padLatin(name, 'after')}没能做完，等主会话重新安排`;
  return task.stuckReason === '' ? '没写原因' : task.stuckReason;
}

/** 卡住那一行：卡了多久 · 卡在哪。 */
export function stuckMeta(task: CenterTaskItem, now: number, name: string): string {
  const span = task.updatedAt > 0 ? spanText(now - task.updatedAt) : '';
  return join(span === '' ? '刚卡住' : `卡住 ${span}`, stuckReason(task, name));
}

/** 排队的件没人点名派时那一句：和后端同一份（契约里定义），老后端没给 blocked 时界面自己说。 */
/**
 * 后端和契约里的句子还叫「主助手」（契约要两边商量才改）；界面一律说「主会话」，在显示这一层换。
 */
export function mainSessionWording(text: string): string {
  return text.replaceAll('主助手', '主会话'); // 文案检查：放行（换掉后端旧叫法）
}

export const AWAIT_DISPATCH_TEXT = mainSessionWording(TASK_CENTER_AWAIT_DISPATCH);

export interface QueueContext {
  readonly nameOf: (memberId: string) => string;
  /** 刚在这里点了「停下」、已回到排队的件。 */
  readonly stopped?: ReadonlySet<string>;
}

/** 排队的为什么还没开始：按后端给的种类配短句；老后端没给种类时用它拼好的那句。 */
export function queueReason(task: CenterTaskItem, context: QueueContext): string {
  if (context.stopped?.has(task.id) === true) return STOPPED_TEXT;
  if (task.needsSplit) return '等主会话补步骤';
  const ref = task.blockedRefs[0];
  // 关联的件没带标题时不拿编号顶上：编号人看不懂，说「前面的任务」就够了。
  const refTitle = ref === undefined || ref.title === '' ? '' : `《${ref.title}》`;
  const pinned =
    task.pinnedMember === ''
      ? '指定了成员，等它空出来'
      : `指定给${padLatin(context.nameOf(task.pinnedMember), 'before')}，等它空出来`;
  switch (task.blockedKind) {
    case 'dependency':
      return refTitle === '' ? '等前面的任务做完' : `等${refTitle}做完`;
    case 'voidedDependency':
      return `等的${refTitle === '' ? '那个任务' : refTitle}已取消，等主会话重新安排`;
    case 'scope':
      return refTitle === '' ? '要改的文件被别的任务占着' : `和${refTitle}改同一批文件`;
    case 'pinned':
      return pinned;
    case 'proposal':
      return '等主会话点头';
    default:
      break;
  }
  // 「待恢复安排」是老后端暂停盖住真原因时的说法，不当原因；别的句子（含「等主会话或你派」）照用。
  if (task.blocked !== '' && task.blocked !== '待恢复安排') return mainSessionWording(task.blocked);
  // 没人点名派过：点名给谁也是等派，先说在等谁派。
  if (!task.dispatchRequested) return AWAIT_DISPATCH_TEXT;
  if (task.pinnedMember !== '') return pinned;
  return '等空位';
}

/**
 * 「再看 20 件」取回的一页接到已显示的后面：取之前刚有一件做完，整串往后挪一格，
 * 新一页第一件就是上一页最后一件，同一件只留一份（不然列表 key 重复）。
 */
export function appendFinishedPage(
  shown: readonly CenterTaskItem[],
  page: readonly CenterTaskItem[],
): CenterTaskItem[] {
  const ids = new Set(shown.map((task) => task.id));
  return [...shown, ...page.filter((task) => !ids.has(task.id))];
}

/**
 * 叫过来定位的那件已结束的（广播里没有，按编号取回来的）：放在「已结束」最上面；
 * 已经在列的不重复，没结束的照旧在自己那组，这里不放。
 */
export function withLocated(
  tasks: readonly CenterTaskItem[],
  located: CenterTaskItem | null,
): readonly CenterTaskItem[] {
  if (located === null || !isFinishedTask(located)) return tasks;
  if (tasks.some((task) => task.id === located.id)) return tasks;
  return [located, ...tasks];
}

/** 已结束的件按结束时刻新的在前。 */
export function finishedOrder(a: CenterTaskItem, b: CenterTaskItem): number {
  return (b.finishedAt || b.updatedAt) - (a.finishedAt || a.updatedAt);
}

/** 展开着的那件换了组时，原地标一句它现在怎样了，收起后再挪过去；stopped 是在这里点了「停下」的。 */
export function movedLabel(task: CenterTaskItem, to: SectionKey, stopped = false): string {
  if (to === 'running') return '已开工';
  if (to === 'review') return '刚交回';
  if (to === 'stuck') return '卡住';
  if (to === 'queued') return stopped ? '已停下' : '回到排队';
  if (to === 'finished') return task.status === 'cancelled' ? '已取消' : '刚做完';
  return '';
}

/** 点「停下」时记下的：停的是哪个会话、那次领取几点开工（认出还是不是那一次）、几点点的。 */
export interface StopMark {
  readonly sessionId: string;
  readonly claimedAt: number;
  readonly at: number;
}

/**
 * 点过「停下」的件现在算什么：排队的只认后端记的停住（held），点「接着做」清掉后就不算停下，
 * 本机记号还在也一样；还是那一次领取、没等太久是「正在停」；换了人领、做完、取消、等太久都回空串，
 * 调用方把记号丢掉，免得以后别的原因回到排队时又标成停下。
 */
export function stopStateOf(
  task: CenterTaskItem | undefined,
  mark: StopMark | undefined,
  now: number,
): 'stopping' | 'stopped' | '' {
  if (task === undefined) return '';
  if (task.status === 'open') return task.held ? 'stopped' : '';
  if (mark === undefined || task.status !== 'claimed' || task.claimedAt !== mark.claimedAt) {
    return '';
  }
  return now - mark.at < STOP_WAIT_MS ? 'stopping' : '';
}

/** 页头那句概况要的几个数。 */
export interface SummaryCounts {
  readonly waiting: number;
  readonly running: number;
  readonly queued: number;
  readonly review: number;
}

/** 页头概况：「等你处理 N · 在做 N · 排队 N · 待验收 N」，为零的那截不写；全为零写「没有在办的事」。 */
export function summaryText(counts: SummaryCounts): string {
  const parts = [
    counts.waiting > 0 ? `等你处理 ${String(counts.waiting)}` : '',
    counts.running > 0 ? `在做 ${String(counts.running)}` : '',
    counts.queued > 0 ? `排队 ${String(counts.queued)}` : '',
    counts.review > 0 ? `待验收 ${String(counts.review)}` : '',
  ].filter((part) => part !== '');
  return parts.length === 0 ? '没有在办的事' : parts.join(' · ');
}

/**
 * 待验收行和已完成展开第一句接的那一截：改了几个文件，不点开就看得出。
 * 报了改动写「改了 N 个文件」（多也写全数）；一个没改时只读件写「没改文件」，
 * 不是只读的写「没报改了什么」，不写「改了 0 个文件」；已取消的不写，回空串。
 */
export function changedCountText(task: CenterTaskItem): string {
  if (task.status === 'cancelled') return '';
  const count = task.changedFiles.length;
  if (count > 0) return `改了 ${String(count)} 个文件`;
  return task.readOnly ? '没改文件' : '没报改了什么';
}

/** 一段路径：至少一个「目录/」再接带扩展名的文件名；前面紧挨着字母、冒号、斜杠的不算（网址里的路径不动）。 */
const PATH_IN_TEXT =
  /(?<![\w:/\\.])(?:[A-Za-z]:[/\\])?(?:[^\s/\\:：，,。；;、（）()「」『』"'`<>[\]]+[/\\])+([^\s/\\:：，,。；;、（）()「」『』"'`<>[\]]+\.[A-Za-z0-9]+)/gu;
/** 「第 1014-1025 行」「第12行」这类行号说明。 */
const LINE_WORDS = /\s*第\s*\d+(?:\s*[-–~～到至]\s*\d+)?\s*行/gu;
/** 文件名后面挂的「:12」「:12-30」「:12:5」「#L12-L30」。 */
const LINE_SUFFIX = /(\.[A-Za-z0-9]+)(?::\d+(?:[-–]\d+)?(?::\d+)?|#L\d+(?:-L?\d+)?)/gu;

/**
 * 给人看的目标正文：路径只留文件名，行号去掉（走查第 45 条：「apps/…/DispatchRules.tsx 第 1014-1025 行」
 * 这种程序细节不露在正文里）。原文照旧收在「详细要求和改动」里，什么都不丢。
 */
export function plainGoal(text: string): string {
  return text
    .replace(PATH_IN_TEXT, '$1')
    .replace(LINE_SUFFIX, '$1')
    .replace(LINE_WORDS, ' ')
    .replace(/[ \t]{2,}/gu, ' ')
    .replace(/ +(?=[，。；、：）」』,.;:)])/gu, '')
    .replace(/[，、；,;]\s*(?=[。.！？!?]|$)/gu, '')
    .trim();
}
