/** 看门狗预警给人看的两行话；正文不带毫秒数、内部事件名和成员内部编号，原文另放 raw。 */
export interface WatchAlertNoticeInput {
  /** 任务标题；没有就用 taskId。 */
  readonly title?: string;
  readonly taskId?: string;
  /** 预警种类；不给就用 alert.kind。 */
  readonly kind?: string;
  /** 任务中心领取记录上的 watchAlert（kind、since、notifiedAt、elapsedMs、detail…）。 */
  readonly alert?: Readonly<Record<string, unknown>> | null;
  /** 事件发生时刻，没有 elapsedMs 和 notifiedAt 时用它算静了多久。 */
  readonly at?: number;
  /** 原文，原样带回给后台排查。 */
  readonly raw?: string;
}

export interface WatchAlertNotice {
  /** 两行，\n 分隔：第一行发生了什么，第二行已怎么处理、要不要人管。 */
  readonly text: string;
  /** 已自动处理好：不弹提示条、不推群聊，只记任务事件。 */
  readonly quiet: boolean;
  readonly raw: string;
}

export function spanText(ms: number): string;
export function watchAlertNotice(input: WatchAlertNoticeInput): WatchAlertNotice;
export function watchAlertQuiet(kind: string): boolean;
