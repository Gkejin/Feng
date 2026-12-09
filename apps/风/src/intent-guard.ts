// 只谈下一步打算、不真正动手的早停判定。
//
// 场景（11-19 现场）：派活后模型只回一句「我先读取任务卡内容，看看里面有什么具体要求」就收工，
// 一轮、4 秒、没调任何工具。这里收口：一轮没调工具、正文读起来只是在说「我先 / 接下来 / 让我」这类打算、
// 又没有交代结果时，追加一条用户消息让它直接动手；最多补两次，补满还这样就照常结束并在结果里标明。
//
// 做法照 Gemini CLI 对空回复/只思考的 retry nudge 收口（方案库「智能体复读与死循环检测」第 5 条）：
// 窄规则、自动补最多 2 次；正常交报告的回复不被误判。判断只看开头打算词 + 不交代结果，不扫清单/表格/代码正文。

/** 只谈打算的催促文案：直接动手，别停在打算上。 */
export const INTENT_ONLY_NUDGE =
  '你刚才只说了下一步打算，还没有真正动手。别停留在打算上，直接调用工具把这一步做完，做到有结果再收尾。';

/** 最多补几次：与空回复的 nudge 上限一致，都是 2 次。 */
export const INTENT_ONLY_NUDGE_LIMIT = 2;

/** 下一步打算的开头词：命中这些开头才可能算「只谈打算」。 */
const PLAN_OPENERS =
  /^\s*(?:我先|让我|接下来|下一步|我准备|我打算|待我先|稍后我|然后我|接着我|下面我|之后我|第一步|先读|接着读|继续读|还没读|还需要)/;

/** 交代了结果的关键词：正文出现这些就认为已经交了结果，不算「只谈打算」。 */
const RESULT_MARKERS =
  /(?:完成|结果|报告|总结|退出码|通过|成功|已经|改好|写好|搞定|修复|提交|如下|结论|实现)/;

/**
 * 一条正文是不是「只说了下一步打算、没交代结果」：
 * 开头是打算词，且正文不含交代结果的标志词。正常交报告的回复开头不是打算词、或正文会带结果词，不会被误判。
 */
export function isIntentOnlyReply(body: string): boolean {
  const trimmed = body.trim();
  if (trimmed.length === 0) return false;
  if (!PLAN_OPENERS.test(trimmed)) return false;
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
 * 开头是「状态：没做完」，正文带续做词，且不含真卡住词。
 * 纯缺权限、已经做完的交回不会被误判。
 */
export function isUnfinishedReport(body: string): boolean {
  const trimmed = body.trim();
  if (trimmed.length === 0) return false;
  if (!UNFINISHED_HEAD.test(trimmed)) return false;
  if (!CONTINUATION_MARKERS.test(trimmed)) return false;
  return !STALLED_MARKERS.test(trimmed);
}
