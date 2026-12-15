/**
 * 时间线的形状：群插件收条目，对话插件分组画，执行条插件画工具调用那一段，三家都按这里读。
 */
import type { Dict } from '../kit/read';

/** 时间线条目：用户的一句话，或成员一轮里的一段（回复、思考、工具调用、计划、用量、配置、压缩）。 */
export interface TimelineItem {
  readonly id: string;
  readonly sessionId: string;
  readonly memberId: string;
  readonly role: string;
  readonly text: string;
  readonly at: number;
  readonly seq: number;
  readonly round: number;
  readonly updatedAt: number;
  readonly streaming: boolean;
  readonly detail: Dict;
  /** 一问多答：同一句话发给几个成员时，各成员这一轮的回答带同一个编号。 */
  readonly askId?: string;
  /** 「回到这句之前」收起了这条：内容还在，时间线折成一行，成员不再记得。 */
  readonly rewound?: boolean;
}

/** 一轮里的工具调用和计划收成的一段，交给执行条画。 */
export interface WorkBlock {
  readonly kind: 'work';
  readonly key: string;
  readonly steps: readonly TimelineItem[];
  readonly plan: TimelineItem | null;
  /**
   * 这一轮从什么时候起算：触发它的那句话、同一成员上一轮回完，或派活建对话的时刻，取最晚的；
   * 执行条的用时从这里数，模型先想的那段也算进去（真机复测：只数命令首尾，16 秒显示成 0 秒）。
   */
  readonly startedAt?: number;
}

export function isUserItem(item: TimelineItem): boolean {
  return item.role === 'user' || item.memberId === 'user';
}
