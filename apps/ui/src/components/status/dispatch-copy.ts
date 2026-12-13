export type DispatchFailureOperation = 'pause' | 'resume' | 'setReadOnly';

/** 开关没生效：一律「没能 + 按钮上的字」，原因由调用方接在后面。 */
export function dispatchFailureLabel(op: DispatchFailureOperation, value?: boolean): string {
  if (op === 'pause') return '没能全部暂停';
  if (op === 'resume') return '没能全部继续';
  return value === true ? '没能禁止改文件' : '没能允许改文件';
}

/**
 * 开关失败的红提示点了「关上」：关上的就是那一条，不再显示；
 * 再失败一次是新的一条，照常出。只比是不是同一条，不比字。
 */
export function shownFailure<T>(failure: T | null, closed: T | null): T | null {
  return failure !== null && failure !== closed ? failure : null;
}

/**
 * 派活后端发来的通知哪些上提示条、用什么语气。
 * 要你留意的（额度、找不到工作副本、规则拦下、定时出错这类）用提醒色；
 * 只是告诉你一声的用普通色；暂停状态栏已经显示，并发满了、在休息的提示已经进了对话时间线，这几种不重复上条。
 */
const WARNING_NOTICE_KINDS: ReadonlySet<string> = new Set([
  'quota_blocked',
  'member_failed',
  'worktree_missing',
  'checkpoint_failed',
  'dispatch_rules_blocked',
  'dispatch_rules_missing',
  'duty_blocked',
  'decision_invalid',
  'tone_blocked',
  'task_center',
  'schedule_error',
  'schedule_storage',
  'self_release_failed',
  // 派出去的成员一直没动静、不再等它：要人留意它会按失联收回重排。
  'center_renew_skipped',
  // 看门狗报了预警、等上级定夺（继续等、停命令还是停会话），派出去的会话退出后找不到交回：都要人留意。
  'watch_alert',
  'dispatch_exit_lost',
]);
const HIDDEN_NOTICE_KINDS: ReadonlySet<string> = new Set(['paused', 'concurrency', 'rest']);

export function dispatchNoticeTone(kind: string): 'neutral' | 'warning' | null {
  if (HIDDEN_NOTICE_KINDS.has(kind)) return null;
  return WARNING_NOTICE_KINDS.has(kind) ? 'warning' : 'neutral';
}
