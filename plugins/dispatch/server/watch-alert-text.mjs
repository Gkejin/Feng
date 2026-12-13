/**
 * 看门狗预警的给人看的话：按预警种类和领取记录上的结构化字段拼两行自然中文，
 * 第一行说发生了什么，第二行说已经怎么处理、要不要人来管。
 * 正文不写毫秒数、内部事件名和成员内部编号；原文留在任务中心领取记录的 watchAlert.detail 和任务事件里，
 * 后台排查看那边。已经自动处理好的（模型迟迟不开口、还在自动重问次数内这类）只记进任务事件，
 * 不弹提示条、不推群聊：quiet 为 true 时调用方不必再报。
 */

/** 留现场、等人定夺的那句第二行：几乎所有要人管的预警都是这一句。 */
const NEEDS_DECISION = '会话和工作副本都原样留着，需要你决定接着等还是停掉重派';

/**
 * 成员流看门狗（apps/风 的 watchdog）报上来的种类，任务中心记成 watchdog_ 加原种类。
 * 自动重问、连着等、按指令重发都已经自己处理好了，不打扰人。
 */
const QUIET_KINDS = new Set([
  'watchdog_first_event_retry',
  'watchdog_first_event_waiting',
  'watchdog_retry_now',
]);

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value) {
  return typeof value === 'string' ? value : '';
}

function num(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

/** 静了多久说成人话：不到 1 分钟按 1 分钟，满 1 小时说几小时几分钟。 */
export function spanText(ms) {
  const minutes = Math.max(1, Math.floor(Math.max(0, ms) / 60_000));
  if (minutes < 60) return `${String(minutes)} 分钟`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${String(hours)} 小时` : `${String(hours)} 小时 ${String(rest)} 分钟`;
}

/** 已经静了多久：后台量好的 elapsedMs 优先，没有按「报警时刻 - 起始时刻」现算，都没有回 0。 */
function quietMs(alert, at) {
  const elapsed = num(alert.elapsedMs);
  if (elapsed > 0) return elapsed;
  const since = num(alert.since);
  const end = num(alert.notifiedAt) || num(at);
  return since > 0 && end > since ? end - since : 0;
}

/** 有时长就带上「已有 N 分钟」，没有就不说时长，免得说出「0 分钟」。 */
function withSpan(ms, withTime, withoutTime) {
  return ms > 0 ? withTime(spanText(ms)) : withoutTime;
}

/**
 * 按种类出两行：[发生了什么, 已怎么处理/要不要人管]。
 * 认不得的种类给一句通用的，不把原文拼进来。
 */
function linesOf(kind, alert, at) {
  const ms = quietMs(alert, at);
  switch (kind) {
    case 'hung':
      return ['好一阵没报平安，可能卡住了', NEEDS_DECISION];
    case 'session_silent':
      return [
        '成员会话问话没回应',
        '没有自动重派，会话和工作副本都留着，需要你决定接着等还是停掉重派',
      ];
    case 'session_idle':
      return [
        withSpan(
          ms,
          (span) => `已有 ${span}没有思考或输出，可能卡住了`,
          '好一阵没有思考或输出，可能卡住了',
        ),
        '请求没有中止，还在等；需要你决定接着等还是停掉重派',
      ];
    case 'heartbeat_lost':
      return [
        withSpan(ms, (span) => `成员已有 ${span}没报平安`, '成员好一阵没报平安'),
        NEEDS_DECISION,
      ];
    case 'lease_expired':
      return [withSpan(ms, (span) => `成员已有 ${span}没动静`, '成员好一阵没动静'), NEEDS_DECISION];
    case 'no_real_activity':
      return [
        withSpan(ms, (span) => `已有 ${span}没有实际进展`, '好一阵没有实际进展'),
        NEEDS_DECISION,
      ];
    case 'max_claim':
      return [
        withSpan(ms, (span) => `这一段已经做了 ${span}还没交`, '这一段做了很久还没交'),
        NEEDS_DECISION,
      ];
    case 'doing_timeout':
      return ['正在做的那一步超时没有进展', NEEDS_DECISION];
    case 'paused_timeout':
      return ['会话叫停后一直没有恢复', NEEDS_DECISION];
    case 'waiting_timeout':
      return ['等批准或回答等了很久，一直没人答', NEEDS_DECISION];
    case 'watchdog_first_event_retry':
      return ['模型迟迟没开始回话', '已自动重问，不用管'];
    case 'watchdog_first_event_waiting':
      return ['模型连上了但还没开始回话', '连接还在，正在接着等，不用管'];
    case 'watchdog_retry_now':
      return ['卡住的那次模型请求已按指示重发', '会话没停，不用管'];
    case 'watchdog_post_first_event_idle':
      return [
        withSpan(ms, (span) => `模型回到一半停住了，已有 ${span}没有新内容`, '模型回到一半停住了'),
        '请求没有中止，还在等；一直没动静的话需要你决定是否停掉重派',
      ];
    case 'watchdog_retries_exhausted':
      return [
        '模型一直没开始回话，自动重问的次数已用完',
        '不再自动重问，需要你决定接着等还是停掉重派',
      ];
    default:
      return ['可能卡住了', NEEDS_DECISION];
  }
}

/**
 * 拼一条预警的通知正文。
 * input.title 任务标题（没有就用任务号）；input.kind 预警种类（watch_alert 用领取记录上的 kind，hung 事件就是 hung）；
 * input.alert 领取记录上的 watchAlert（可缺）；input.at 事件发生时刻，用来算静了多久；input.raw 原文，原样带回给后台排查。
 * 返回 { text, quiet, raw }：text 两行用 \n 分隔；quiet 为 true 表示已自动处理好，不弹提示条、不推群聊。
 */
export function watchAlertNotice(input) {
  const record = isRecord(input) ? input : {};
  const alert = isRecord(record.alert) ? record.alert : {};
  const kind = str(record.kind) || str(alert.kind);
  const title = str(record.title) || str(record.taskId);
  const [what, handled] = linesOf(kind, alert, record.at);
  const head = title === '' ? what : `「${title}」${what}`;
  return {
    text: `${head}\n${handled}`,
    quiet: QUIET_KINDS.has(kind),
    raw: str(record.raw) || str(alert.detail),
  };
}

/** 这一种预警是不是已经自动处理好、不必打扰人。 */
export function watchAlertQuiet(kind) {
  return QUIET_KINDS.has(str(kind));
}
