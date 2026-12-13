// 只谈下一步打算、不真正动手的早停判定。
//
// 场景（11-19 现场）：派活后模型只回一句「我先读取任务卡内容，看看里面有什么具体要求」就收工，
// 一轮、4 秒、没调任何工具。这里收口：一轮没调工具、正文读起来只是在说「我先 / 接下来 / 让我」这类打算、
// 又没有交代结果时，追加一条用户消息让它直接动手；最多补两次，补满还这样就照常结束并在结果里标明。
//
// 做法照 Gemini CLI 对空回复/只思考的 retry nudge 收口（方案库「智能体复读与死循环检测」第 5 条）：
// 窄规则、自动补最多 2 次；正常交报告的回复不被误判。判断只看开头打算词 + 不交代结果，不扫清单/表格/代码正文。

/** 只谈打算的催促文案：直接动手，别停在打算上；写范围外、卡里要停下的事照旧停下，催促不算同意。 */
export const INTENT_ONLY_NUDGE =
  '你刚才只说了下一步打算，还没有真正动手。别停留在打算上，直接调用工具把这一步做完，做到有结果再收尾。' +
  '写范围外的改动、任务卡里写明要停下的事不在此列，照旧停下交回等指挥定夺，这句催促不算同意。';

/** 最多补几次：与空回复的 nudge 上限一致，都是 2 次。 */
export const INTENT_ONLY_NUDGE_LIMIT = 2;

/** 下一步打算的开头词：命中这些开头才可能算「只谈打算」。 */
const PLAN_OPENERS =
  /^\s*(?:我先|让我|接下来|下一步|我准备|我打算|待我先|稍后我|然后我|接着我|下面我|之后我|第一步|先看看|先读|接着读|继续读|还没读|还需要)/;

/** 交代了结果的关键词：正文出现这些就认为已经交了结果，不算「只谈打算」。 */
const RESULT_MARKERS =
  /(?:完成|结果|报告|总结|退出码|通过|成功|已经|改好|写好|搞定|修复|提交|如下|结论|实现)/;

/**
 * 明确交给指挥或主会话拍板的停下词：只认「停下交回 / 请（要）指挥定 / 请（要）主会话定 /
 * 等确认后再」这类写法；「要不要改」「等确认」单独出现只说打算，不算停下。
 * 12-11 t2129 现场：成员回「状态：没做完：……落在写范围外的两份单测里，没改、没提交，停下交回」，
 * 被判成只说打算催了一句「直接动手」，成员把这句当成同意，去改了写范围外的文件并提交。
 */
const DECISION_REQUEST_MARKERS = /(?:停下交回|要指挥定|请指挥定|要主会话定|请主会话定|等确认后再)/;

/** 明确在征询确认的词：出现一个就算在等定夺。 */
const CONSULT_CONFIRM_MARKERS = /(?:等确认|请确认|确认后再|拿不准要不要|是否要改)/;

/** 只在打听要不要改：t2148 修的「先看看 foo.ts 要不要改」就是这种，单独出现仍照旧催。 */
const CONSULT_WHETHER_MARKER = '要不要改';

/**
 * 只谈打算的回复是不是在征询确认：明确请确认的词算；「要不要改」要配上另一处停下或征询
 * （如「等确认」「请指挥定」）才算真在等定夺，单说一句「要不要改」还是该当场去做的打算。
 */
function isConsultingDecision(body: string): boolean {
  if (CONSULT_CONFIRM_MARKERS.test(body)) return true;
  return body.includes(CONSULT_WHETHER_MARKER) && DECISION_REQUEST_MARKERS.test(body);
}

/** 写范围词要配上停下或没动的语境才算等定夺。 */
const OUT_OF_SCOPE_MARKERS = /(?:写范围外|超出写范围|不在写范围)/;
const SCOPE_STOP_MARKERS = /(?:没改|没动|未改|停下|交回|请示|定夺)/;

/** 正文是不是明确在等指挥定夺，而不是只说打算。 */
function needsDecision(body: string): boolean {
  return (
    DECISION_REQUEST_MARKERS.test(body) ||
    (OUT_OF_SCOPE_MARKERS.test(body) && SCOPE_STOP_MARKERS.test(body))
  );
}

/**
 * 一条正文是不是「只说了下一步打算、没交代结果」：
 * 开头是打算词，且正文不含交代结果的标志词，也不是在等指挥定夺。正常交报告的回复开头不是打算词、
 * 或正文会带结果词，不会被误判。
 */
export function isIntentOnlyReply(body: string): boolean {
  const trimmed = body.trim();
  if (trimmed.length === 0) return false;
  if (!PLAN_OPENERS.test(trimmed)) return false;
  if (needsDecision(trimmed) || isConsultingDecision(trimmed)) return false;
  return !RESULT_MARKERS.test(trimmed);
}

/**
 * 「状态：没做完」这类未完成状态开头：全角、半角冒号都认，行首可带空白、全角空格、#、*，
 * 「状态」后可跟 * 再接冒号；没做完、未完成、查到一半、做到一半、进行中、部分完成、还在查、还在做
 * 都算没做完开头。行首写法与 repeat-guard.ts 的 extractStatusLine 对齐。
 */
const UNFINISHED_HEAD =
  /^[\s\u3000#*]*状态\**[：:]\s*(?:没做完|未完成|查到一半|做到一半|进行中|部分完成|还在查|还在做)/;

/** 续做词：正文出现这些说明还打算接着做，没有真收尾。 */
const CONTINUATION_MARKERS = /(?:继续|接着|下一步|还没|尚未|待读)/;

/** 真卡住词：出现这些是客观受阻，不算「只说没做完的打算」。 */
const STALLED_MARKERS = /(?:缺权限|没登录|等本人|浏览器没开)/;

/**
 * 一条交回是不是「没做完、只交代状态并打算接着做」：
 * 开头是「状态：没做完」，正文带续做词，且不含真卡住词、也不是在等指挥定夺。
 * 纯缺权限、已经做完、照卡停下等指挥拍板的交回都不会被误判。
 */
export function isUnfinishedReport(body: string): boolean {
  const trimmed = body.trim();
  if (trimmed.length === 0) return false;
  if (!UNFINISHED_HEAD.test(trimmed)) return false;
  if (!CONTINUATION_MARKERS.test(trimmed)) return false;
  if (STALLED_MARKERS.test(trimmed)) return false;
  return !needsDecision(trimmed);
}
