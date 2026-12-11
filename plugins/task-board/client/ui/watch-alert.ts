/**
 * 看门狗预警：后台在在做的那件的领取记录上写 claim.watchAlert（命令久没输出、很久没动静这类），
 * 只预警、不改状态；处置由本人在任务详情里点「继续等」「只重问这一次」「停掉这条命令」「停下」。
 * 这里只管认字段、拼给人看的话、判这条该不该露出来；按钮和样子在 WatchAlertBar.tsx。
 */

/** 后台给新预警的重复提醒间隔，和 plugins/task-board/center/constants.mjs 的 WATCH_ALERT_REPEAT_MS 一致。 */
export const WATCH_ALERT_REPEAT_MS = 5 * 60_000;

/** 展开里的最后几行输出最多留几行：再多就是刷屏，看全文去对话里。 */
export const TAIL_LINES = 6;

/** retry_request：中止卡住的那次模型请求原样重发，会话和已读的内容都留着。 */
export type WatchDecision = 'continue' | 'retry_request' | 'stop_command' | 'stop_session';

export interface WatchAlert {
  readonly kind: string;
  readonly reason: string;
  readonly since: number;
  readonly notifiedAt: number;
  readonly snoozeUntil: number;
  /** 后台量好的已经静了多久；没给为 0，按 since 现算。 */
  readonly elapsedMs: number;
  /** 卡住的那条命令；命令行数组按空格拼成一行，没有为空串。 */
  readonly command: string;
  readonly tailOutput: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function num(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

/** 从领取记录里认预警；没有、或者形状不对回 null。 */
export function parseWatchAlert(claim: unknown): WatchAlert | null {
  if (!isRecord(claim)) return null;
  const alert = claim['watchAlert'];
  if (!isRecord(alert)) return null;
  const command = alert['command'];
  return {
    kind: str(alert['kind']),
    reason: str(alert['reason']),
    since: num(alert['since']),
    notifiedAt: num(alert['notifiedAt']),
    snoozeUntil: num(alert['snoozeUntil']),
    elapsedMs: num(alert['elapsedMs']),
    command: Array.isArray(command)
      ? command.filter((part): part is string => typeof part === 'string').join(' ')
      : str(command),
    tailOutput: str(alert['tailOutput']),
  };
}

/**
 * 这条预警要不要露出来。后台新报的预警顺延 5 分钟；本人点了「继续等」，后台按默认顺延 10 分钟、
 * 预警留在原处。所以顺延比新报的长，就是本人说过继续等：收起来，等后台过了顺延再报一次才重新露出。
 */
export function watchAlertShown(alert: WatchAlert | null | undefined): alert is WatchAlert {
  if (alert == null) return false;
  if (alert.snoozeUntil <= 0 || alert.notifiedAt <= 0) return true;
  return alert.snoozeUntil - alert.notifiedAt <= WATCH_ALERT_REPEAT_MS;
}

/** 已经静了多久：后台量好的优先，没有按起始时刻现算；不到 1 分钟按 1 分钟说。 */
export function quietMinutes(alert: WatchAlert, now: number): number {
  const ms = alert.elapsedMs > 0 ? alert.elapsedMs : alert.since > 0 ? now - alert.since : 0;
  return Math.max(1, Math.floor(ms / 60_000));
}

function spanOf(minutes: number): string {
  if (minutes < 60) return `${String(minutes)} 分钟`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${String(hours)} 小时` : `${String(hours)} 小时 ${String(rest)} 分钟`;
}

/** 条上第一句：说现象，不说「请上级定夺」这类给调度看的话。 */
export function watchAlertHeadline(alert: WatchAlert, now: number): string {
  const span = spanOf(quietMinutes(alert, now));
  if (alert.command !== '') return `命令 ${span}没有新输出`;
  switch (alert.kind) {
    case 'doing_timeout':
      return alert.reason === '' ? `这一步 ${span}没进展` : `「${alert.reason}」${span}没进展`;
    case 'heartbeat_lost':
    case 'hung':
      return `${span}联系不上`;
    case 'max_claim':
      return `这一段做了 ${span}还没交`;
    case 'release_timeout':
      return `做新版 ${span}还没完`;
    default:
      return `${span}没动静`;
  }
}

/** 第二句：都一样，告诉人这不一定是坏了。 */
export const WATCH_ALERT_HINT = '可能卡住了，也可能还在跑慢活';

/** 「只重问这一次」旁那句：什么时候点、点了会怎样。 */
export const WATCH_RETRY_HINT =
  '模型那边半天没动静、像是断了时点「只重问这一次」：只把卡住的那次请求重发一遍，不停会话，已读的内容都留着';

/** 进行中那一行的小字：「3 分钟没动静」。 */
export function watchAlertRowText(alert: WatchAlert, now: number): string {
  const span = spanOf(quietMinutes(alert, now));
  return `${span}没动静`;
}

/** 展开里的最后几行输出：只留末尾 TAIL_LINES 行。 */
export function tailLines(output: string): string {
  const lines = output.replace(/\s+$/u, '').split(/\r?\n/u);
  return lines.slice(-TAIL_LINES).join('\n');
}
