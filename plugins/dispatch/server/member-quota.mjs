/**
 * 成员会话最后一句里的额度用完提示：各家命令行说法认法、恢复时刻和冷却人话。
 * 只在 ACP 驱动交回的正文上判，普通回复里提一句 quota 不算触限。
 */
import { parseQuotaReset } from '../../../packages/contracts/dist/error-guidance.js';
import { statusSummaryOf } from '../delivery.mjs';
import { str } from './util.mjs';

/**
 * 明确的触限说法；「quota」「额度」单独出现不算，免得讨论额度时误判成交回失败。
 * Claude：hit your session limit / weekly limit reached；Antigravity：Individual quota reached；
 * Codex：rate limit exceeded / 429 … quota；Gemini CLI：resource has been exhausted (check quota)。
 */
const EXHAUSTED_PATTERNS = [
  /\bindividual\s+quota\s+reached\b/iu,
  /\b(?:hit|reached)\s+(?:your\s+)?(?:session|weekly|usage|rate)[\s_-]*(?:limit|quota)\b/iu,
  /\b(?:session|weekly|usage|rate)[\s_-]*(?:limit|quota)\s+(?:reached|exceeded|hit)\b/iu,
  /\bquota\s+(?:reached|exhausted|depleted|used\s+up)\b/iu,
  /\brate\s+limit\s+exceeded\b/iu,
  /\bexceeded\b[^\n]{0,80}\bquota\b/iu,
  /\b429\b[^\n]{0,120}\b(?:quota|rate|usage|limit)\b/iu,
  /\bresource\s+has\s+been\s+exhausted\b/iu,
  /(?:^|[^快没还接接将])额度(?:已|已经|均|都)?(?:用完|用尽|耗尽)/u,
];

/**
 * 正常交回的首行是「状态：做完」「状态：没做完：原因」（所有成员的卡都要求这么写）：
 * 引用额度原文只是举例或诊断，不算这一轮被额度卡住；状态：没做完加额度原文照算。
 */
function isNormalHandoff(text) {
  return /^状态\s*[:：]\s*(?:做完|已完成|完成)(?:\s|$|[:：\n])/u.test(statusSummaryOf(text));
}

/**
 * 认一句成员回复是不是额度用完，并算恢复时刻。
 * 返回 { exhausted:true, resetAt?:number }；认不出回 { exhausted:false }。
 * resetAt 由 contracts 的 parseQuotaReset 算（Resets in 49h11m18s / resets 3:45pm / 结构化字段）。
 */
export function quotaExhaustionOf(text, now = Date.now()) {
  const raw = typeof text === 'string' ? text : '';
  if (raw === '') return { exhausted: false };
  if (isNormalHandoff(raw)) return { exhausted: false };
  if (/(?:请问|吗)\s*[？?]?$/u.test(raw.trim())) return { exhausted: false };
  if (!EXHAUSTED_PATTERNS.some((pattern) => pattern.test(raw))) return { exhausted: false };
  const found = parseQuotaReset(raw, now);
  const resetAt =
    found !== null &&
    typeof found.resetAt === 'number' &&
    Number.isFinite(found.resetAt) &&
    found.resetAt > now
      ? found.resetAt
      : undefined;
  return resetAt === undefined ? { exhausted: true } : { exhausted: true, resetAt };
}

/** 恢复时刻的人话：本地时区「12月13日 13:12」，同日不重复写月日。 */
function resetTimeText(resetAt, now) {
  const date = new Date(resetAt);
  const today = new Date(now);
  const sameDay =
    date.getFullYear() === today.getFullYear() &&
    date.getMonth() === today.getMonth() &&
    date.getDate() === today.getDate();
  const clock =
    String(date.getHours()).padStart(2, '0') + ':' + String(date.getMinutes()).padStart(2, '0');
  return sameDay ? clock : `${date.getMonth() + 1}月${date.getDate()}日 ${clock}`;
}

/** 失败原因写成人话：算得出恢复时刻就写「约 … 恢复」，算不出写「额度恢复前」。 */
export function quotaFailureText(memberLabel, resetAt, now = Date.now()) {
  const label = str(memberLabel, '成员');
  const when =
    typeof resetAt === 'number' && Number.isFinite(resetAt) && resetAt > now
      ? `约 ${resetTimeText(resetAt, now)} 恢复`
      : '额度恢复前';
  return `${label}额度用完，${when}`;
}
