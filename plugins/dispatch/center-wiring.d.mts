/** git status --porcelain=v1 -z 的输出切成一条条：状态码和路径，改名、复制的两头都收，原来那条标 old。 */
export function statusEntries(output: string): { code: string; path: string; old?: true }[];
export function planRequest(
  card: string,
  task:
    | {
        readonly title?: string;
        readonly goal?: string;
        readonly steps?: readonly string[];
        readonly notes?: string;
      }
    | undefined,
  options: {
    readonly memberId?: string;
    readonly duty: Readonly<Record<string, boolean>>;
    readonly capacities?: Readonly<Record<string, number>>;
  },
): Record<string, unknown>;
export function planDuty(
  configured: Readonly<Record<string, boolean>> | undefined,
  failed: Readonly<Record<string, boolean>> | undefined,
): Record<string, boolean>;
export function availableMemberIdsOf(
  registry: unknown,
  env?: Readonly<Record<string, string | undefined>>,
): string[] | null;
export function memorySlots(freeBytes: number): number;
export function freeSlotsOf(
  memberId: string,
  deps: {
    readonly resting?: (memberId: string) => boolean;
    readonly limitOf: (memberId: string) => number;
    readonly runningCountsByMember: () => Readonly<Record<string, number>>;
    readonly freemem?: () => number;
    readonly log?: (message: string) => void;
    readonly now?: () => number;
    readonly quotaBlocked?: (memberId: string) => boolean;
  },
): number;
/**
 * 把任务中心派活接到派活插件上。deps 里除既有能力外，队列见底经 createNotices 落到
 * server/notices.mjs 的 emitNotice（种类 queue_low）：notifyQueueLow(text) 发给派活方，
 * queueFreeSlots() 由接线处按各成员 freeSlotsOf 求和后传给调度器算空位数。
 * 设置 dispatch.builtinTakesFengPins 每拍现读后传给调度器的 takeFengPins，读不到按关。
 */
export function wireCenterDispatcher(deps: Record<string, unknown>): ReturnType<
  typeof import('./center-dispatch.mjs').createCenterDispatcher
> & {
  /** 已报在跑的会话号快照；会话收口后不再含它。 */
  reportedSessionIds(): Set<string>;
};
