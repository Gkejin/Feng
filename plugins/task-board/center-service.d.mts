import type { Actor, ActionResult, CenterEvent, CenterTaskView, CenterView } from './center.mjs';

export interface ExecCapability {
  run(
    command: string,
    args: readonly string[],
    options?: { readonly cwd?: string; readonly timeoutMs?: number; readonly signal?: AbortSignal },
  ): Promise<{
    code: number | null;
    stdout: string;
    stderr: string;
    timedOut: boolean;
  }>;
}

export const RECENT_EVENT_LIMIT: number;

export interface CenterService {
  view(): CenterView & { events: CenterEvent[]; storeProblem: string };
  /** 暂停时给派活的轻量视图：只含失联预警要的编号、状态、领取记录和租约剩余，不取整份表。 */
  lightView(): Pick<CenterTaskView, 'id' | 'status' | 'claim' | 'leaseLeftMs'>[];
  card(taskId: string, session?: { kind?: string } | string): string;
  act(name: string, actor: Actor, input: unknown): ActionResult;
  followUp(taskId: string, memberId: string): string;
  setPaused(actor: Actor, paused: boolean): ActionResult;
  note(actor: Actor, input: unknown): ActionResult;
  sweep(): ActionResult;
  touchScheduler(actor: Actor): void;
  /** 服务收尾：置 disposed，异步核真/自动验收不再碰库；插件卸载时调。 */
  dispose(): void;
  /**
   * 重读库、重建内存中心：先做便宜探测（存档有轻量戳就比 meta 版本、行数和 rev 之和，没有才比最近
   * 一条事件的序号），没变就跳过整份 load；force=true 跳过便宜探测、一定整份重读并整份重建
   * （写盘撞车后重跑动作前、动作或写盘出错后对齐内存用）。返回这次有没有重建。
   */
  reload(force?: boolean): boolean;
  /** 库版本：库或内存里的中心变一次加一；上层拿它判断视图和统计要不要重算。 */
  revision(): number;
  /** 取走这一阵每段耗时（毫秒：探测、读库解析、重建、签名、view），取完清零。 */
  takeTimings(): {
    probe: number;
    load: number;
    rebuild: number;
    signature: number;
    view: number;
  };
  commanderTake(actor: Actor, input: unknown): ActionResult;
  commanderRelease(actor: Actor, input: unknown): ActionResult;
  commanderBeat(actor: Actor, input: unknown): ActionResult;
  publish(actor: Actor, input: unknown): ActionResult;
  edit(actor: Actor, input: unknown): ActionResult;
  cancel(actor: Actor, input: unknown): ActionResult;
  claim(actor: Actor, input: unknown): ActionResult;
  renew(actor: Actor, input: unknown): ActionResult;
  attachWorktree(actor: Actor, input: unknown): ActionResult;
  submit(actor: Actor, input: unknown): ActionResult;
  /**
   * 异步核提交号：核出问题留在 submitted、原因挂在 submission.check 上，不再退回原会话。
   * input.gen 是交回时的待核代际；对不上当前代际（途中退回又重交）的结果当过期丢掉，不动任务。
   */
  commitChecked(actor: Actor, input: unknown): ActionResult;
  stuck(actor: Actor, input: unknown): ActionResult;
  /** 失联件按 note 里的提交号验收时先异步核真，返回 Promise，调用方要 await 后再看 ok。 */
  accept(actor: Actor, input: unknown): ActionResult;
  reject(actor: Actor, input: unknown): ActionResult;
  reassign(actor: Actor, input: unknown): ActionResult;
  sessionFailed(actor: Actor, input: unknown): ActionResult;
  requeue(actor: Actor, input: unknown): ActionResult;
  mergeDone(actor: Actor, input: unknown): ActionResult;
  current(actor: Actor, input: unknown): ActionResult;
  watchAlert(actor: Actor, input: unknown): ActionResult;
  watchDecision(actor: Actor, input: unknown): ActionResult;
}

export function createCenterService(options?: {
  store?: unknown;
  now?: () => number;
  onChange?: (view: CenterView, result: ActionResult) => void;
  exec?: ExecCapability | null;
  /** 是否启用异步核真/自动验收等后台任务，默认 true；关库直写桥传 false。 */
  backgroundTasks?: boolean;
  /** 验收超时到点只发预警；终止权在外部 signal，这里只通知上级。 */
  onTimeoutAlert?: (alert: {
    taskId: string;
    command: readonly string[];
    elapsedMs: number;
    tailOutput: string;
  }) => void;
}): CenterService;
