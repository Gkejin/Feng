/**
 * 会话模式（G8）：普通、计划（先拆计划，批了再做）、目标（一轮轮自动推进，直到达成或到最大轮数）。
 *
 * 契约见 packages/contracts/src/chat-mode.ts。这里是群服务这一侧的纯逻辑：
 * - setSessionMode：改模式；切到目标模式时可以带目标和最大轮数，不带就等下一句话当目标。
 * - promptTextFor：你说的话发给成员前按模式带上说明（计划模式带计划说明，目标模式第一句带目标说明）。
 * - roundEnd：一轮回完看下一步：计划模式把计划交给审批的计划卡；目标模式按成员写的判定接着推进或停下。
 * 模式和目标进度存 group_extras 的 sessionMode（见 persist.mjs）。
 */
import {
  DEFAULT_GOAL_MAX_ROUNDS,
  GOAL_END_TEXT,
  GOAL_ERROR_TEXT,
  GOAL_MAX_ROUNDS_SETTING_KEY,
  GOAL_OBJECTIVE_LIMIT,
  goalPreamble,
  isChatMode,
  nextGoalStep,
  normalizeGoalMaxRounds,
  parseGoalVerdict,
  PLAN_PREAMBLE,
} from '@feng/contracts';
import { lastRound } from './timeline.mjs';

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value, fallback = '') {
  return typeof value === 'string' && value !== '' ? value : fallback;
}

/** 计划最多收这么多步：再多的界面也列不下，成员写的计划照原文留在时间线里。 */
export const PLAN_STEP_LIMIT = 30;

/** 会话当前模式：没设过就是普通。 */
export function sessionModeOf(session) {
  return isRecord(session) && isChatMode(session.mode) ? session.mode : 'normal';
}

/**
 * 计划模式下计划还没批：这一轮在拆计划（planPending），或计划卡交出去了还没定（planCard）。
 * 这时发给驱动的权限带上 planLocked，驱动按「仅可查看」判、写和执行直接拒。
 * 批准时群服务先删掉 planCard 再替你发「按计划做」，那一轮就照会话原来的档；普通、目标模式和老会话都不锁。
 */
export function planLockedOf(session) {
  return (
    sessionModeOf(session) === 'plan' &&
    (session.planPending === true || isRecord(session.planCard))
  );
}

function defaultMaxRounds(settingValues) {
  const values = isRecord(settingValues) ? settingValues : {};
  return normalizeGoalMaxRounds(values[GOAL_MAX_ROUNDS_SETTING_KEY], DEFAULT_GOAL_MAX_ROUNDS);
}

function objectiveOf(text) {
  return [...str(typeof text === 'string' ? text.trim() : '')]
    .slice(0, GOAL_OBJECTIVE_LIMIT)
    .join('');
}

/**
 * 改模式。返回改过的会话；会话不在或模式认不出回 null。
 * - 切到目标模式：带了 objective 就当场立目标（还没发话，等下一句话发出时带上目标说明）；
 *   maxRounds 不给按设置「目标模式默认最多几轮」。
 * - 切走目标模式：还在推进的目标记成你叫停的。
 * - 切走计划模式：还没批的计划卡留在审批里，只是这个会话不再等它。
 */
export function setSessionMode(state, sessionId, input, settingValues) {
  const record = isRecord(input) ? input : {};
  const session = state.sessions.find((item) => item.id === sessionId);
  if (session === undefined || !isChatMode(record['mode'])) return null;
  const mode = record['mode'];
  if (mode !== 'goal' && session.goal?.status === 'running') {
    session.goal = { ...session.goal, status: 'stopped', endedAt: Date.now() };
  }
  if (mode !== 'plan') delete session.planPending;
  if (mode === 'goal') {
    const objective = objectiveOf(record['objective']);
    const maxRounds = normalizeGoalMaxRounds(record['maxRounds'], defaultMaxRounds(settingValues));
    session.goal =
      objective === ''
        ? { objective: '', maxRounds, rounds: 0, status: 'stopped', startedAt: Date.now() }
        : { objective, maxRounds, rounds: 0, status: 'running', startedAt: Date.now() };
    session.goalAnnounced = false;
  }
  session.mode = mode;
  session.updatedAt = Date.now();
  return session;
}

/**
 * 你说的一句话发给成员前按模式带上说明。返回要发给成员的正文；时间线里记的还是你原话。
 * 计划模式：每句都带计划说明，并记下「这轮回完要交计划卡」。
 * 目标模式：没有在推进的目标时，这句话就是目标；目标第一次发出时带上目标说明。
 */
export function promptTextFor(session, text, settingValues) {
  const mode = sessionModeOf(session);
  if (mode === 'plan') {
    session.planPending = true;
    return `${PLAN_PREAMBLE}\n\n${text}`;
  }
  if (mode !== 'goal') return text;
  const goal = session.goal;
  if (!isRecord(goal) || goal.status !== 'running') {
    session.goal = {
      objective: objectiveOf(text),
      maxRounds: isRecord(goal) ? goal.maxRounds : defaultMaxRounds(settingValues),
      rounds: 0,
      status: 'running',
      startedAt: Date.now(),
    };
    session.goalAnnounced = false;
  }
  if (session.goalAnnounced === true) return text;
  session.goalAnnounced = true;
  // 你发的第一句算第 1 轮。
  session.goal = { ...session.goal, rounds: Math.max(1, session.goal.rounds) };
  return `${goalPreamble(session.goal.objective, session.goal.maxRounds)}\n\n${text}`;
}

/** 这位成员最近一轮回的正文（几段拼起来）和它报的计划条目。 */
function lastRoundOf(state, sessionId, memberId) {
  const round = lastRound(state, sessionId, memberId);
  const items = state.messages.filter(
    (item) =>
      item.sessionId === sessionId && item.memberId === memberId && Number(item.round) === round,
  );
  const reply = items
    .filter((item) => item.role === 'message')
    .map((item) => str(item.text))
    .join('\n')
    .trim();
  const planItem = [...items].reverse().find((item) => item.role === 'plan');
  const detail = isRecord(planItem?.detail) ? planItem.detail : {};
  const rawEntries = Array.isArray(detail['entries'])
    ? detail['entries']
    : Array.isArray(detail['plan'])
      ? detail['plan']
      : [];
  const entries = rawEntries
    .map((entry) => (isRecord(entry) ? str(entry['content']) : str(entry)))
    .filter((entry) => entry !== '');
  return { reply, entries };
}

/** 成员没报计划条目时从回话里认分步：「1. …」「1、…」「- …」开头的行。 */
export function planStepsFromText(text) {
  const steps = [];
  for (const line of str(text).split(/\r?\n/u)) {
    const match = /^\s*(?:\d+\s*(?:[.)]\s+|[、）]\s*)|[-*•]\s+)(.+)$/u.exec(line);
    if (match !== null && match[1].trim() !== '') steps.push(match[1].trim());
  }
  return steps;
}

/**
 * 一轮回完（这个会话里没人还在回话）看下一步。返回：
 * - { kind: 'plan', steps, reply }：计划模式，把计划交给审批的计划卡；
 * - { kind: 'continue', prompt, rounds }：目标模式还没达成，接着发下一轮；
 * - { kind: 'stop', status, text }：目标停下，text 留在时间线里；
 * - null：不用做什么。
 */
export function roundEnd(state, session, memberId) {
  const mode = sessionModeOf(session);
  if (mode === 'plan' && session.planPending === true) {
    const { reply, entries } = lastRoundOf(state, session.id, memberId);
    const fromText = planStepsFromText(reply);
    const steps = (entries.length > 0 ? entries : fromText).slice(0, PLAN_STEP_LIMIT);
    session.planPending = false;
    return {
      kind: 'plan',
      steps: steps.length > 0 ? steps : [reply.split(/\r?\n/u)[0] || '成员没有写出分步计划'],
      reply,
    };
  }
  if (mode !== 'goal' || !isRecord(session.goal) || session.goal.status !== 'running') return null;
  const { reply } = lastRoundOf(state, session.id, memberId);
  const step = nextGoalStep(session.goal, parseGoalVerdict(reply));
  if (step.action === 'continue') {
    session.goal = { ...session.goal, rounds: step.rounds };
    return { kind: 'continue', prompt: step.prompt, rounds: step.rounds };
  }
  session.goal = { ...session.goal, status: step.status, endedAt: Date.now() };
  return { kind: 'stop', status: step.status, text: GOAL_END_TEXT[step.status] };
}

/** 你点了停止：还在推进的目标停下。返回要留在时间线里的一句，没有在推进的回 null。 */
export function stopGoal(session) {
  if (!isRecord(session?.goal) || session.goal.status !== 'running') return null;
  session.goal = { ...session.goal, status: 'stopped', endedAt: Date.now() };
  return GOAL_END_TEXT.stopped;
}

/** 成员回话出错：还在推进的目标停在「要你定」，不再自动发。返回要留的一句，没有在推进的回 null。 */
export function failGoal(session) {
  if (!isRecord(session?.goal) || session.goal.status !== 'running') return null;
  session.goal = { ...session.goal, status: 'blocked', endedAt: Date.now() };
  return GOAL_ERROR_TEXT;
}

/** 落盘用：设过模式的会话各存一份模式、目标进度和计划卡。 */
export function modeEntries(state) {
  return state.sessions
    .filter((session) => isChatMode(session.mode) && session.mode !== 'normal')
    .map((session) => [
      session.id,
      {
        mode: session.mode,
        ...(isRecord(session.goal) ? { goal: { ...session.goal } } : {}),
        ...(session.planPending === true ? { planPending: true } : {}),
        ...(isRecord(session.planCard) ? { planCard: { ...session.planCard } } : {}),
        ...(session.goalAnnounced === true ? { goalAnnounced: true } : {}),
      },
    ]);
}

/** 读回：会话还在、形状对得上才补回内存。重启前在推进的目标停下（成员那一轮跟着应用一起断了）。 */
export function restoreMode(session, payload) {
  if (session === undefined || session === null || !isRecord(payload)) return;
  if (!isChatMode(payload['mode'])) return;
  session.mode = payload['mode'];
  if (isRecord(payload['goal'])) {
    const goal = payload['goal'];
    session.goal = {
      objective: str(goal['objective']),
      maxRounds: normalizeGoalMaxRounds(goal['maxRounds'], DEFAULT_GOAL_MAX_ROUNDS),
      rounds: typeof goal['rounds'] === 'number' ? goal['rounds'] : 0,
      status: goal['status'] === 'running' ? 'stopped' : str(goal['status'], 'stopped'),
      startedAt: typeof goal['startedAt'] === 'number' ? goal['startedAt'] : 0,
      ...(typeof goal['endedAt'] === 'number' ? { endedAt: goal['endedAt'] } : {}),
    };
  }
  if (payload['planPending'] === true) session.planPending = true;
  if (isRecord(payload['planCard'])) session.planCard = { ...payload['planCard'] };
  if (payload['goalAnnounced'] === true) session.goalAnnounced = true;
}
