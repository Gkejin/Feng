import type { Actor, ActionResult, CenterEvent, CenterView } from './center.mjs';

export interface ExecCapability {
  run(
    command: string,
    args: readonly string[],
    options?: { readonly cwd?: string; readonly timeoutMs?: number },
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
  card(taskId: string, session?: { kind?: string } | string): string;
  act(name: string, actor: Actor, input: unknown): ActionResult;
  followUp(taskId: string, memberId: string): string;
  setPaused(actor: Actor, paused: boolean): ActionResult;
  note(actor: Actor, input: unknown): ActionResult;
  sweep(): ActionResult;
  touchScheduler(actor: Actor): void;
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
  commitChecked(actor: Actor, input: unknown): ActionResult;
  stuck(actor: Actor, input: unknown): ActionResult;
  accept(actor: Actor, input: unknown): ActionResult;
  reject(actor: Actor, input: unknown): ActionResult;
  reassign(actor: Actor, input: unknown): ActionResult;
  sessionFailed(actor: Actor, input: unknown): ActionResult;
  requeue(actor: Actor, input: unknown): ActionResult;
  mergeDone(actor: Actor, input: unknown): ActionResult;
  current(actor: Actor, input: unknown): ActionResult;
}

export function createCenterService(options?: {
  store?: unknown;
  now?: () => number;
  onChange?: (view: CenterView, result: ActionResult) => void;
  exec?: ExecCapability | null;
}): CenterService;
