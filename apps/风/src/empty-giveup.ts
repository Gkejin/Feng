// 空回复催满后的收尾判定：把 settleTask 里「交回、卡住、放回重派」怎么选抽成纯函数，方便单测。
// 空回复重试和催促都用满才停，是程序自己判出来的中断：和 stoppedByBudget 等一样收尾放回队里重派，
// 原因写明是哪个模型连着回空，不再记「交回没写状态行」（2026-12-10 t1910、t1878 第一轮都这样收尾）。

/** 空回复催满收尾时写进放回原因的话。 */
export function emptyReplyRequeueReason(responseModel: string): string {
  return `模型连着回空（${responseModel}），没做出东西，放回重派`;
}

/** settleTask 判定要用的输入：程序判出的中断标志、交回里的状态行、各原因文本。 */
export interface SettleDecisionInput {
  /** 状态行写着「做完／已完成／完成」。 */
  finished: boolean;
  /** 状态行原文。 */
  statusLine: string;
  /** 回复第一行（程序判出的中断、又没写状态时当放回原因）。 */
  firstLine: string;
  /** 「状态：没做完：××」里冒号后那段；没这种写法为 null。 */
  unfinishedReason: string | null;
  /** 没写状态行时，附在卡住原因后的回复前 200 字。 */
  replyPreview: string;
  stoppedByBudget: boolean;
  stoppedByCompaction: boolean;
  stoppedByIdleTimeout: boolean;
  stoppedBySuperior: boolean;
  /** 空回复重试和催促都用满才停。 */
  stoppedByEmptyReply: boolean;
  /** 空回复催满时最后一条空回的模型名（AssistantMessage.responseModel）。 */
  emptyReplyModel: string;
  /** 空闲超时中断写进放回原因的话。 */
  idleTimeoutReason: string;
  /** 上级叫停写进放回原因的话。 */
  superiorStopReason: string;
  /** 模型额度用完、连不上、限流等满次数时的卡住原因；没发生为 null。 */
  modelGiveUpText: string | null;
}

/** settleTask 的判定结果：和 sendSettleCommand 的三个动作一一对应。 */
export type SettleDecision =
  | { action: 'requeue'; reason: string }
  | { action: 'stuck'; reason: string }
  | { action: 'submit'; summary: string };

/**
 * 判定收尾发哪个动作：程序自己判出来的中断（预算、压缩、空闲超时、上级叫停、空回复催满）
 * 一律放回队里重派；写了「做完」照常交回；其余标卡住，原因按「没做完原因、状态行、没写状态行」的次序取。
 */
export function decideSettle(input: SettleDecisionInput): SettleDecision {
  const interrupted =
    input.stoppedByBudget ||
    input.stoppedByCompaction ||
    input.stoppedByIdleTimeout ||
    input.stoppedBySuperior ||
    input.stoppedByEmptyReply;
  if (interrupted) {
    let reason: string;
    if (input.stoppedBySuperior) {
      reason = input.superiorStopReason;
    } else if (input.stoppedByIdleTimeout && !input.stoppedByBudget && !input.stoppedByCompaction) {
      reason = input.idleTimeoutReason;
    } else if (input.stoppedByEmptyReply && !input.stoppedByBudget && !input.stoppedByCompaction) {
      reason = emptyReplyRequeueReason(input.emptyReplyModel);
    } else {
      reason = input.firstLine === '' ? '没写状态' : input.firstLine;
    }
    return { action: 'requeue', reason };
  }
  if (input.finished) return { action: 'submit', summary: input.statusLine };
  const reason =
    input.modelGiveUpText ??
    input.unfinishedReason ??
    (input.statusLine !== ''
      ? input.statusLine
      : `交回没写状态行，请主助手看会话记录：${input.replyPreview}`);
  return { action: 'stuck', reason };
}
