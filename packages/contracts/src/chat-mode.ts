/**
 * 会话模式和问答卡的约定（走查 97、99 的契约与后端部分）。
 *
 * 模式三种：
 * - normal 普通：照常一问一答。
 * - plan 计划：先拆计划，计划卡批准后再推进。发话前带上 PLAN_PREAMBLE（各家成员都认得的一段话，
 *   不依赖成员自带的计划档）；这一轮回完，成员报上来的计划（ACP 的 plan 更新，没有就从回话里认分步）
 *   由群服务交给审批插件出计划卡（复用 approvals 的计划卡）。你批准，群服务替你回「按计划做」；
 *   你要改，改的意见当下一句话发回成员。
 * - goal 目标：给一个目标，成员一轮轮往下做直到达成；每轮结尾按约定写一行判定，
 *   群服务读到「继续」就自动接着发下一轮，达成、卡住或到最大轮数就停。
 *
 * 问答卡：成员要你拍板时发一组结构化问题（ACP 的 elicitation，表单字段见 question-fields.ts），
 * 每题有选项、推荐项、可多选和「其他回答」；设置里定了静默跳过秒数时，没人答到点就按「跳过」回成员。
 */

export const CHAT_MODES = ['normal', 'plan', 'goal'] as const;
export type ChatMode = (typeof CHAT_MODES)[number];

export const CHAT_MODE_LABELS: Readonly<Record<ChatMode, string>> = Object.freeze({
  normal: '普通',
  plan: '计划',
  goal: '目标',
});

export const CHAT_MODE_DESCRIPTIONS: Readonly<Record<ChatMode, string>> = Object.freeze({
  normal: '一问一答',
  plan: '先拆计划，你批准后再动手',
  goal: '定一个目标，成员一轮轮做到达成为止',
});

export function isChatMode(value: unknown): value is ChatMode {
  return typeof value === 'string' && (CHAT_MODES as readonly string[]).includes(value);
}

export function normalizeChatMode(value: unknown): ChatMode {
  return isChatMode(value) ? value : 'normal';
}

/** 设置：目标模式默认最多跑几轮。 */
export const GOAL_MAX_ROUNDS_SETTING_KEY = 'chat.goalMaxRounds';
export const DEFAULT_GOAL_MAX_ROUNDS = 20;
export const GOAL_MAX_ROUNDS_LIMIT = 100;
/** 目标正文最多多少字。 */
export const GOAL_OBJECTIVE_LIMIT = 2000;

/** 目标跑到哪了：running 在跑；achieved 达成；exhausted 用完轮数；blocked 成员说卡住要你定；stopped 你叫停。 */
export const GOAL_STATUSES = ['running', 'achieved', 'exhausted', 'blocked', 'stopped'] as const;
export type GoalStatus = (typeof GOAL_STATUSES)[number];

export interface GoalState {
  readonly objective: string;
  readonly maxRounds: number;
  /** 已经自动接着发了几轮（用户发的第一句算第 1 轮）。 */
  readonly rounds: number;
  readonly status: GoalStatus;
  readonly startedAt: number;
  readonly endedAt?: number;
}

/** 收最大轮数：1 到上限的整数；认不出用 fallback（设置里的默认）。 */
export function normalizeGoalMaxRounds(value: unknown, fallback: unknown = undefined): number {
  const pick = (input: unknown): number | null =>
    typeof input === 'number' && Number.isFinite(input)
      ? Math.min(GOAL_MAX_ROUNDS_LIMIT, Math.max(1, Math.floor(input)))
      : null;
  return pick(value) ?? pick(fallback) ?? DEFAULT_GOAL_MAX_ROUNDS;
}

/** 成员每轮结尾写的判定行：方括号里的字固定，群服务按它判。 */
export const GOAL_MARK_ACHIEVED = '[目标已达成]';
export const GOAL_MARK_CONTINUE = '[继续]';
export const GOAL_MARK_BLOCKED = '[需要你决定]';

export type GoalVerdict = 'achieved' | 'continue' | 'blocked' | 'unknown';

/** 读一轮回复的判定：只看最后几行里最后出现的那个标记；一个都没有算 unknown。 */
export function parseGoalVerdict(reply: string): GoalVerdict {
  const tail = reply.split(/\r?\n/u).slice(-6).join('\n');
  const marks: [string, GoalVerdict][] = [
    [GOAL_MARK_ACHIEVED, 'achieved'],
    [GOAL_MARK_CONTINUE, 'continue'],
    [GOAL_MARK_BLOCKED, 'blocked'],
  ];
  let best: GoalVerdict = 'unknown';
  let bestIndex = -1;
  for (const [mark, verdict] of marks) {
    const index = tail.lastIndexOf(mark);
    if (index > bestIndex) {
      best = verdict;
      bestIndex = index;
    }
  }
  return best;
}

/** 一轮结束后目标往哪走：continue 接着发下一轮；stop 停下并把状态改成 status。 */
export type GoalStep =
  | { readonly action: 'continue'; readonly rounds: number; readonly prompt: string }
  | { readonly action: 'stop'; readonly status: Exclude<GoalStatus, 'running'> };

/**
 * 判下一步：达成、卡住就停；轮数用完停在 exhausted；没写标记也按继续算（成员常忘写），
 * 但同样占一轮，到上限一样停，不会无限跑。
 */
export function nextGoalStep(goal: GoalState, verdict: GoalVerdict): GoalStep {
  if (goal.status !== 'running') {
    return { action: 'stop', status: goal.status === 'achieved' ? 'achieved' : 'stopped' };
  }
  if (verdict === 'achieved') return { action: 'stop', status: 'achieved' };
  if (verdict === 'blocked') return { action: 'stop', status: 'blocked' };
  if (goal.rounds >= goal.maxRounds) return { action: 'stop', status: 'exhausted' };
  const rounds = goal.rounds + 1;
  return { action: 'continue', rounds, prompt: goalContinuePrompt(goal, rounds) };
}

/** 计划模式发话前带的说明（成员没有自带计划档时用）。 */
export const PLAN_PREAMBLE =
  '【计划模式】先别动手改任何文件、也别跑会改东西的命令。先把要做的事拆成分步计划，' +
  '用计划（plan）更新报上来，再用一两句话说明思路，然后停下等我批准。我批准后再按计划做。';

/** 计划卡批准后，群服务替你回成员的那句。 */
export const PLAN_APPROVED_PROMPT = '计划批准了，按计划做。做完一步在计划里勾掉，全部做完说一声。';

/** 计划卡让改时，你写的意见前面带的一句。 */
export function planRevisePrompt(reason: string): string {
  return `计划要改，先别动手：${reason}\n改完重新报一遍计划，再停下等我批准。`;
}

/** 目标模式第一句前带的说明。 */
export function goalPreamble(objective: string, maxRounds: number): string {
  return (
    `【目标模式】目标：${objective}\n` +
    `请一轮轮推进，直到目标达成，最多 ${maxRounds} 轮。每轮回复的最后单独一行写判定：` +
    `达成写「${GOAL_MARK_ACHIEVED}」；还没达成写「${GOAL_MARK_CONTINUE}」并说下一步做什么；` +
    `需要我拍板或缺东西做不下去写「${GOAL_MARK_BLOCKED}」并说清要我定什么。`
  );
}

/** 自动接着发的那一句。 */
export function goalContinuePrompt(goal: GoalState, rounds: number): string {
  return (
    `继续推进目标（第 ${rounds} 轮，最多 ${goal.maxRounds} 轮）：${goal.objective}\n` +
    `这一轮结尾照旧单独一行写「${GOAL_MARK_ACHIEVED}」「${GOAL_MARK_CONTINUE}」或「${GOAL_MARK_BLOCKED}」。`
  );
}

/** 目标停下时在时间线里留的一句。 */
export const GOAL_END_TEXT: Readonly<Record<Exclude<GoalStatus, 'running'>, string>> =
  Object.freeze({
    achieved: '目标已达成，自动推进停下了',
    exhausted: '目标还没达成，已到最大轮数，自动推进停下了',
    blocked: '成员需要你决定，自动推进停下了',
    stopped: '你叫停了目标，自动推进停下了',
  });

/** 成员回话出错时目标停下留的一句（状态记 blocked，等你看过再发话接着推进）。 */
export const GOAL_ERROR_TEXT = '成员回话出错了，自动推进停下了，你看过再发一句就接着推进';

/** 模式替你发的那句话在消息 detail.auto 里标是谁发的：目标自动推进或计划批改。 */
export const CHAT_MODE_AUTO_SOURCES = ['goal', 'plan'] as const;
export type ChatModeAutoSource = (typeof CHAT_MODE_AUTO_SOURCES)[number];

/** 群会话记录上 G8 加的字段（groups 插件 sessions 里每条会话可带）。 */
export interface SessionModeFields {
  /** 没有就是普通。 */
  readonly mode?: ChatMode;
  /** 目标模式的目标和进度。 */
  readonly goal?: GoalState;
  /** 计划模式：这一轮回完要交计划卡。 */
  readonly planPending?: boolean;
  /** 交给审批、还没定的计划卡：id 是审批里的计划编号，approvalSessionId 是审批状态里的会话号。 */
  readonly planCard?: {
    readonly id: string;
    readonly memberId: string;
    readonly approvalSessionId: string;
    readonly at: number;
  };
}

/** 设置：问答卡没人答多少秒后静默跳过；0 是一直等。 */
export const QUESTION_SKIP_SECONDS_SETTING_KEY = 'questions.silentSkipSeconds';
export const DEFAULT_QUESTION_SKIP_SECONDS = 0;
export const QUESTION_SKIP_SECONDS_MAX = 24 * 60 * 60;

/** 问答卡到点的时刻；不跳过（0 或认不出）回 null。 */
export function questionDeadline(createdAt: number, skipSeconds: unknown): number | null {
  if (typeof skipSeconds !== 'number' || !Number.isFinite(skipSeconds) || skipSeconds <= 0) {
    return null;
  }
  return createdAt + Math.min(QUESTION_SKIP_SECONDS_MAX, Math.floor(skipSeconds)) * 1000;
}

/** 问答卡跳过时回成员的理由（成员那边收到 cancel）。 */
export const QUESTION_SKIPPED_REASON = '没人回答，按设置自动跳过了';
