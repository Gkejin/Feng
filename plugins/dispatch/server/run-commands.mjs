/** 派活执行、双派、群消息与命令这一块：从 server/index.mjs 的 apply 闭包里拆出来的一块。 */
import { normalizeEffort, parseDispatchQuota } from '@feng/contracts';
import { tmpdir } from 'node:os';
import {
  beginPause,
  recordDecisionRejection,
  recordDispatchFailure,
  recordDispatchPlan,
  recordOperation,
  setToneScript,
  upsertRunningSession,
} from '../state.mjs';
import {
  releaseFinishedDirectSessions,
  sessionStartAnswer,
  waitSessionStartConfirm,
} from '../session-registry.mjs';
import { checkToneCard } from '../tone-check.mjs';
import { normalizeGroupMembers, resolveMentions } from '../../groups/mentions.mjs';
import { isRecord, str } from './util.mjs';

/**
 * 标题里的占位词：调用方图省事写 x、test、未命名任务这类，入队后看不出要做什么。
 * 只列确定是占位的写法，正常短标题（「删旧日志」）不受影响。
 */
const TITLE_PLACEHOLDERS = new Set([
  'x',
  'xx',
  'xxx',
  'test',
  'tests',
  'testing',
  'tmp',
  'temp',
  'demo',
  'todo',
  'task',
  'untitled',
  'placeholder',
  'none',
  'null',
  '未命名',
  '未命名任务',
  '无标题',
  '没有标题',
  '占位',
  '测试',
  '测试任务',
  '待定',
  '随便',
]);
/** 退回标题时都带上这句，调用方一眼知道该改哪里。 */
const TITLE_HINT = '标题写清要做什么';

/**
 * 没点名又拿不到派活方案时的缺省成员：和派活规则自己的缺省一致
 * （plugins/dispatch-rules/plan.mjs 的 CHAT_DEFAULT_TARGET_FALLBACK）。
 */
const DEFAULT_MEMBER_ID = 'feng';

/**
 * 标题过不过关：过关回空串，没过回一句给人看的提示（都含「标题写清要做什么」）。
 * 只看标题本身不看正文——排队、执行中、任务中心都只显示标题，正文再细也救不回来。
 */
function titleProblemOf(value) {
  const title = typeof value === 'string' ? value.replace(/\s+/gu, ' ').trim() : '';
  if (title === '') return `${TITLE_HINT}：标题空着`;
  // 只剩标点、符号、数字的标题，等于什么都没写。
  if (!/\p{L}/u.test(title)) return `${TITLE_HINT}：标题里要写清是哪件事`;
  // 去掉标点和末尾编号再看：'Test 1'、'test1' 这种都按占位词算。
  const bare = title
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '')
    .replace(/\d+$/u, '');
  if (/^[a-z]$/u.test(bare) || TITLE_PLACEHOLDERS.has(bare)) {
    return `${TITLE_HINT}：占位词不能当标题`;
  }
  return '';
}

const READ_FILTER =
  /^(?:head|tail|wc|uniq|sort|cut|tr|column|more|select-object|select-string|measure-object)\b/i;
const READ_COMMAND =
  /^(?:type|cat|ls|dir|findstr|grep|rg|get-content|get-childitem|test-path|get-item|get-location|resolve-path|git (?:status|diff|log|show))\b/i;
const SHELL_WRITE = /[><;&`\r\n]|\$\(/;
const GIT_WRITE_OPTION =
  /(?:^|\s)(?:--output(?:=|\s)|-o(?:=|\s|$)|--output-indicator-[^\s]+|--ext-diff|--textconv)/i;
const SED_WRITE = /\b[0-9,]*w\s+/i;

function isReadSegment(segment) {
  const text = segment.trim();
  if (READ_FILTER.test(text)) return true;
  if (/^find\s/i.test(text)) {
    return /^find\s+(?:"[^"]+"|'[^']+'|\S+)(?:\s+-(?:name|type|maxdepth)\s+(?:"[^"]+"|'[^']+'|\S+))*$/i.test(
      text,
    );
  }
  if (/^sed\s/i.test(text)) {
    return /^sed\s+-n(?:\s|$)/i.test(text) && !SED_WRITE.test(text);
  }
  if (/^git\s+(?:diff|log|show)\b/i.test(text)) {
    return READ_COMMAND.test(text) && !GIT_WRITE_OPTION.test(text);
  }
  return READ_COMMAND.test(text);
}

function isReadOnlyCommand(command, paths, requestedKind) {
  if (requestedKind !== 'read' || paths.length > 0 || command === '') return false;
  if (SHELL_WRITE.test(command)) return false;
  return command.split('|').every(isReadSegment);
}

/**
 * 建派活执行与命令这一块：派活、双方案、群消息、停下、命令分发都在里面。
 * shared 是各块共用的东西（ctx、resources、state、跟着块走的可变数据、还没拆成块的公共动作），
 * 见 docs/模块/dispatch.md「服务端怎么拆块」。块之间互相调用一律在调用时经 shared 取。
 */
export function createRunCommands(shared) {
  /** 基座日志：起会话、发首条、丢首条、没起来各记一行，卡住时看得出停在哪一步。 */
  function logLine(level, message) {
    shared.ctx?.emit?.('plugin/log', {
      type: 'plugin/log',
      pluginId: 'dispatch',
      level,
      message,
    });
  }
  /**
   * 经 dispatch_task 起的会话：会话号 → { taskId, memberId }。
   * 这件在任务中心离手以后，按它把会话关掉、让出成员名额（见 releaseFinishedDirectSessions）。
   */
  const directSessions = new Map();
  /**
   * 已经收下的派活请求号 → 当时的任务号。
   * 调用方（任务中心 MCP）超时后照回包重发同一笔时带的是同一个请求号：这件可能已经在跑或已经排着，
   * 再走一遍就会为同一件活另起第二条会话（t2197 复审）。没带请求号的老调用方照旧每次都派。
   */
  const seenDispatchRequests = new Map();
  // 口吻检查的临时任务卡与脚本执行都借用基座的受控能力，不在插件里直接用 fs / child_process。
  const toneDeps =
    typeof shared.ctx?.fs === 'function' &&
    shared.resources?.exec !== null &&
    typeof shared.resources?.exec === 'object' &&
    typeof shared.resources.exec.run === 'function'
      ? { fs: shared.ctx.fs({ allow: [tmpdir()] }), exec: shared.resources.exec }
      : null;

  function planOf(record, text) {
    const service = shared.planStart.dispatchRulesService();
    if (service === null) {
      shared.notices.emitNotice(
        'dispatch_rules_missing',
        '派活规则服务不可用，这次照旧按请求里的成员和模型派活',
      );
      return null;
    }
    let result;
    try {
      result = service['plan'](
        {
          text,
          tags: Array.isArray(record['tags']) ? record['tags'] : [],
          memberId: str(record['memberId']),
          model: str(record['model']),
          effort: normalizeEffort(record['effort']),
          duty: shared.planStart.dutyOf(record),
        },
        shared.membersHealth.runningCountsByMember(),
      );
    } catch (error) {
      shared.notices.emitNotice(
        'dispatch_rules_missing',
        `派活规则服务算方案时出错，这次照旧派活：${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    }
    if (!isRecord(result)) {
      shared.notices.emitNotice('dispatch_rules_missing', '派活规则服务没有给出方案，这次照旧派活');
      return null;
    }
    return {
      memberId: str(result['memberId']),
      model: str(result['model']),
      effort: normalizeEffort(result['effort']),
      allowSubSessions: result['allowSameVendorSubSessions'] === true,
      queued: result['queued'] === true,
      ruleId: str(result['ruleId']),
      reasons: Array.isArray(result['reasons'])
        ? result['reasons'].filter((item) => typeof item === 'string' && item !== '')
        : [],
    };
  }

  function reasonTextOf(plan) {
    return plan.reasons.join('；');
  }

  /** 任务中心里已经有这件（按编号派的那种）：不再另记一件，免得同一件出现两条记录。 */
  function boardHasTask(taskId) {
    const center = shared.centerOf();
    if (center === null || typeof center['view'] !== 'function') return false;
    try {
      const view = center['view']();
      const tasks = Array.isArray(view?.tasks) ? view.tasks : [];
      return tasks.some((item) => isRecord(item) && str(item['id']) === taskId);
    } catch {
      return false;
    }
  }

  /**
   * 派活没发出去：当场把这件记成失败并写明原因（任务中心留一件 failed，派活回执和 query_task 都看得到，
   * 不再是排队），通知带上任务编号，让等这件的 task_wait / wait.mjs 当场醒来拿原因，最后发一次状态。
   * queued 为 true 的那种（规则判定排队、成员不在岗）只留排队并说清原因，不记失败。
   */
  function dispatchNotSent({
    record,
    taskId,
    sessionId,
    memberId = '',
    ruleId = '',
    kind,
    reason,
    reasons = [reason],
    details = [],
    queued = false,
  }) {
    if (!queued) {
      recordDispatchFailure(shared.state, { taskId, memberId, ruleId, reasons });
      if (!boardHasTask(taskId)) {
        shared.emitTaskBoard('queue', {
          taskId,
          title: str(record['title'], '未命名任务'),
          groupId: str(record['groupId'], 'unknown'),
          groupName: str(record['groupName']),
          memberIds: memberId === '' ? [] : [memberId],
          sessionIds: [sessionId],
          text: str(record['text']),
          createdAt: Date.now(),
          status: 'failed',
          failureReason: reason,
        });
      }
    }
    shared.notices.emitNotice(kind, reason, details, taskId);
    shared.stateEmit.emitState();
    return queued ? {} : { ok: false, error: reason };
  }

  /**
   * 还没进任务中心就挡下的派活：不记任务中心，但派活失败要按任务号记下、写一行日志、通知带上任务号，
   * dispatch_task 的回执和 task_wait 当场就拿得到原因，不再一点痕迹都不留（2026-12-14 那件派了没下文）。
   */
  function refuseEarly(record, kind, reason) {
    const taskId = str(record['taskId']);
    logLine('warn', `派活没起会话：${taskId === '' ? '（没带任务号）' : taskId}，${reason}`);
    if (taskId !== '') {
      recordDispatchFailure(shared.state, {
        taskId,
        memberId: str(record['memberId']),
        ruleId: '',
        reasons: [reason],
      });
    }
    shared.notices.emitNotice(kind, reason, [], taskId);
    shared.stateEmit.emitState();
    return { ok: false, error: reason };
  }

  /** 排队中、要改仓库文件的件按点名放行给任务中心派；不是这种件、或中心不收就回 false，照旧直接起会话。 */
  function handToCenter(taskId, memberId) {
    const center = shared.centerOf();
    if (center === null || typeof center['reassign'] !== 'function') return false;
    const task = shared.centerTaskOf(center, taskId);
    if (!isRecord(task) || task['status'] !== 'open' || task['readOnly'] === true) return false;
    if (str(task['repoPath']) === '') return false;
    // 依赖没过、写范围被占：走原来那条路当场回失败带原因；中断了的除外，点名派就是接着做。
    const seen = (center['view']?.()?.tasks ?? []).find((item) => item?.id === taskId);
    const blocked = str(seen?.['blocked']);
    if (blocked !== '' && !blocked.startsWith('中断了')) return false;
    const moved = center['reassign'](shared.SCHEDULER_ACTOR, {
      taskId,
      memberId: memberId === '' ? str(task['pinnedMember']) : memberId,
    });
    if (moved?.ok !== true) return false;
    logLine('info', `派活转任务中心：${taskId} 要改仓库文件，先备工作副本再起会话`);
    void shared.stateEmit.tickCenter().catch((error) => {
      logLine(
        'warn',
        `任务中心派活这一轮出错：${error instanceof Error ? error.message : String(error)}`,
      );
    });
    shared.stateEmit.emitState();
    return true;
  }

  async function dispatchTask(payload) {
    const record = isRecord(payload) ? payload : {};
    if (shared.shutdownOrphans.isStoppingForShutdown()) {
      return refuseEarly(
        record,
        'dispatch_rules_blocked',
        '风正在关，派活收手了，这件没起会话：风重开后再派',
      );
    }
    // 标题是占位词或空白就不入队：旧任务队列里那几条「x」「test」是这么来的（docs/诊断/右栏执行中排队任务中心数据乱与不刷新.md）。
    // 当场退回给调用方报错，不入队、不记任务中心、不起会话：标题都看不出要做什么，记一件失败的活没意义。
    const titleProblem = titleProblemOf(record['title']);
    if (titleProblem !== '') {
      return refuseEarly(record, 'tone_blocked', titleProblem);
    }
    const taskId = str(record['taskId'], `task-${Date.now()}`);
    // 会话号是谁起的：调用方显式给了就归调用方管（哪怕它写成 m9- 开头），没给才是派活自己起的
    // m9-<任务号>、由派活管。不按会话号前缀认：两种来源都可能写成 m9- 开头（t2183）。
    const requestedSessionId = str(record['sessionId']);
    const selfStartedSession = requestedSessionId === '';
    const sessionId = selfStartedSession ? `m9-${taskId}` : requestedSessionId;
    // 同一笔派活只认一次：带同一个请求号重发的，当场认出来、不再起第二条会话。
    const requestId = str(record['requestId']);
    if (requestId !== '') {
      const firstTaskId = seenDispatchRequests.get(requestId);
      if (firstTaskId !== undefined) {
        logLine(
          'info',
          `同一笔派活重发（请求号 ${requestId}）：${firstTaskId} 已经收过，不再起会话`,
        );
        shared.notices.emitNotice(
          'dispatch_repeated',
          `同一笔派活（请求号 ${requestId}）已经送过，没再起第二条会话`,
          [],
          firstTaskId,
        );
        shared.stateEmit.emitState();
        return;
      }
      seenDispatchRequests.set(requestId, taskId);
      if (seenDispatchRequests.size > 500) {
        const oldest = seenDispatchRequests.keys().next().value;
        if (oldest !== undefined) seenDispatchRequests.delete(oldest);
      }
    }
    // 中心里已经有这件（按编号派）：字段不齐当场回失败，不领下来再让成员照空范围做。
    const cardFieldProblem = shared.planStart.centerCardFieldProblemOf({ taskId, sessionId });
    if (cardFieldProblem !== '') {
      return dispatchNotSent({
        record,
        taskId,
        sessionId,
        memberId: str(record['memberId']),
        kind: 'dispatch_rules_blocked',
        reason: cardFieldProblem,
      });
    }
    const text = str(record['text']);
    const requestedMemberId = str(record['memberId']);
    // 任务中心里排着的写代码的件：交给任务中心那条路派，它会先备好工作副本。
    // 这里直接起会话没有副本，成员会对着主仓库改。
    if (
      selfStartedSession &&
      record['worktree'] === undefined &&
      record['decision'] === undefined &&
      handToCenter(taskId, requestedMemberId)
    ) {
      return;
    }
    const rulePlan = planOf(record, text);

    if (rulePlan === null && requestedMemberId === '') {
      shared.notices.emitNotice('dispatch_rules_missing', '派活规则没开，这件没点名，照默认派给风');
    }
    const ruleMemberId = rulePlan === null ? '' : rulePlan.memberId;
    let failureReason = '';
    if (rulePlan !== null && ruleMemberId === '') {
      failureReason = `派活规则没有定下成员：${reasonTextOf(rulePlan)}`;
    } else if (
      requestedMemberId !== '' &&
      rulePlan !== null &&
      ruleMemberId !== requestedMemberId
    ) {
      failureReason = `点名成员 ${requestedMemberId} 不能被派活规则改派给 ${ruleMemberId}`;
    }
    if (failureReason !== '') {
      // 没派成也在任务中心记一件再作废：看得见「这件派过、没派出去、为什么」。
      const failedMirror = shared.mirror.publishToCenter(
        record,
        taskId,
        sessionId,
        requestedMemberId,
      );
      if (failedMirror !== null && failedMirror['ok'] !== false) {
        shared.centerMirror.delete(sessionId);
        shared.centerOf()?.['cancel']?.(shared.SCHEDULER_ACTOR, {
          taskId: failedMirror.taskId,
          reason: failureReason,
          fromDispatch: true,
        });
      }
      return dispatchNotSent({
        record,
        taskId,
        sessionId,
        memberId: requestedMemberId,
        ruleId: rulePlan?.ruleId ?? '',
        kind: 'dispatch_rules_blocked',
        reason: failureReason,
        reasons: (rulePlan?.reasons?.length ?? 0) > 0 ? rulePlan.reasons : [failureReason],
      });
    }
    const plannedMemberId =
      requestedMemberId !== ''
        ? requestedMemberId
        : rulePlan === null
          ? DEFAULT_MEMBER_ID
          : ruleMemberId;
    // 命令带着会话进程号：成员进程已经起来了，登记连同创建时刻当场写，报卡死的事件紧跟着来也认得出；
    // 后面中心那步收不收这件纸面活，都不影响这条会话的进程要能被整棵结束。
    const knownPid = Number(record['pid']);
    if (Number.isInteger(knownPid) && knownPid > 0) {
      shared.sessions.noteSessionStarted({
        taskId,
        sessionId,
        memberId: plannedMemberId,
        pid: knownPid,
      });
    }
    const plannedModel = rulePlan === null ? record['model'] : str(rulePlan.model) || undefined;
    const plannedEffort =
      normalizeEffort(rulePlan === null ? record['effort'] : rulePlan.effort) || undefined;
    const plannedAllowSubSessions =
      requestedMemberId === '' && rulePlan !== null && rulePlan.allowSubSessions === true;
    const worktreeCwd = shared.worktrees.worktreeCwdOf(record['worktree']);
    if (!worktreeCwd.ok) {
      return dispatchNotSent({
        record,
        taskId,
        sessionId,
        memberId: plannedMemberId,
        kind: 'worktree_missing',
        reason: worktreeCwd.message,
      });
    }
    const decisionInput = record['decision'];
    const decisionRecord = isRecord(decisionInput) ? decisionInput : null;
    const decisionId =
      decisionRecord === null ? '' : str(decisionRecord['decisionId'], `gate-${taskId}`);
    const tone = await checkToneCard(text, {
      scriptPath: shared.state.toneCheck.scriptPath,
      ...(toneDeps === null ? {} : { deps: toneDeps }),
    });
    shared.state.toneCheck.lastProblem = tone.problems.join('；');
    if (!tone.ok) {
      const problem = shared.state.toneCheck.lastProblem;
      return dispatchNotSent({
        record,
        taskId,
        sessionId,
        memberId: plannedMemberId,
        ruleId: rulePlan === null ? '' : rulePlan.ruleId,
        kind: 'tone_blocked',
        reason: `派活被口吻检查挡下：${problem}`,
        details: problem === '' ? [] : [problem],
      });
    }
    if (decisionInput !== undefined) {
      const checked = shared.validateDecision(decisionInput);
      if (!checked.ok) {
        recordDecisionRejection(shared.state, checked.error);
        return dispatchNotSent({
          record,
          taskId,
          sessionId,
          memberId: plannedMemberId,
          ruleId: rulePlan === null ? '' : rulePlan.ruleId,
          kind: 'decision_invalid',
          reason: checked.error,
        });
      }
      shared.state.pendingDispatches.set(taskId, {
        taskId,
        sessionId,
        memberId: plannedMemberId,
        logFile: record['logFile'],
        pidFile: record['pidFile'],
        pid: record['pid'],
        model: plannedModel,
        effort: plannedEffort,
        allowSubSessions: plannedAllowSubSessions,
        title: str(record['title'], '未命名任务'),
        text,
        cwd: worktreeCwd.cwd,
        basePort: record['basePort'],
        baseToken: record['baseToken'],
        decisionId,
        waitingDecision: true,
      });
    }
    shared.emitTaskBoard('queue', {
      taskId,
      title: str(record['title'], '未命名任务'),
      groupId: str(record['groupId'], 'unknown'),
      memberIds: Array.isArray(record['memberIds']) ? record['memberIds'] : [],
      sessionIds: [sessionId],
      text,
      createdAt: Date.now(),
    });
    // 旧队列照发，同时也往任务中心记一件，成员做完或失败时它跟着变。
    const centerMirrorOfTask = shared.mirror.publishToCenter(
      record,
      taskId,
      sessionId,
      plannedMemberId,
    );
    if (centerMirrorOfTask !== null && centerMirrorOfTask['ok'] === false) {
      // 中心不让接（依赖没通过、文件撞车这类）：当场回失败带原因，不起成员会话。
      // 记进 dispatchFailures，dispatchOutcome 就会回 failed 带原因，不再是一句 sent。
      const centerReason = str(centerMirrorOfTask['error'], '任务中心不让接这件');
      return dispatchNotSent({
        record,
        taskId,
        sessionId,
        memberId: plannedMemberId,
        ruleId: rulePlan === null ? '' : rulePlan.ruleId,
        kind: 'center_blocked',
        reason: centerReason,
      });
    }
    if (centerMirrorOfTask !== null) shared.mirror.markCenterDoing(centerMirrorOfTask);
    shared.emitTaskBoard('staticContext', { taskId, sessionId });
    shared.emitTaskBoard('dynamicContext', {
      taskId,
      sessionId,
      text: `派活前取动态层：${taskId}`,
    });
    if (decisionInput !== undefined) {
      shared.emitTaskBoard('decision', {
        taskId,
        decisionId,
        ...decisionRecord,
      });
      return dispatchNotSent({
        record,
        taskId,
        sessionId,
        memberId: plannedMemberId,
        kind: 'decision_invalid',
        reason: `任务 ${taskId} 的决策门未决，任务保持阻塞`,
        queued: true,
      });
    }
    const config = {
      taskId,
      sessionId,
      memberId: plannedMemberId,
      // 任务标题跟着走：派活在小组里开的那段对话按它起名，不再一律叫「新对话」。
      title: str(record['title']),
      duty: record['duty'],
      logFile: record['logFile'],
      pidFile: record['pidFile'],
      pid: record['pid'],
      model: plannedModel,
      effort: plannedEffort,
      allowSubSessions: plannedAllowSubSessions,
      cwd: worktreeCwd.cwd,
      basePort: record['basePort'],
      baseToken: record['baseToken'],
      writeScope: shared.centerWriteScope(record, record['readOnly'] === true),
      readOnly: record['readOnly'] === true,
      verify: str(record['verify']),
      // 派活方的会话（G3）：派活在小组里开的那段对话记成它派出的，左栏归到它名下。
      ...(typeof record['requesterConversationId'] === 'string' &&
      record['requesterConversationId'] !== ''
        ? { requesterConversationId: record['requesterConversationId'] }
        : {}),
    };
    const prompt = `【任务卡】${str(record['title'], '未命名任务')}\n${text}`;
    if (rulePlan !== null) {
      const dispatchRecord = recordDispatchPlan(shared.state, {
        taskId,
        memberId: config.memberId,
        model: str(config.model),
        effort: normalizeEffort(config.effort),
        ruleId: rulePlan.ruleId,
        queued: rulePlan.queued,
        reasons: rulePlan.reasons,
      });
      // 原样留下派活方会话编号，下一轮成员交回时通知它用；这轮不发通知。
      if (typeof record['requesterConversationId'] === 'string') {
        dispatchRecord['requesterConversationId'] = record['requesterConversationId'];
      }
    }
    if (rulePlan !== null && rulePlan.queued) {
      shared.state.deferredDispatches.set(taskId, { config, prompt });
      return dispatchNotSent({
        record,
        taskId,
        sessionId,
        memberId: plannedMemberId,
        ruleId: rulePlan.ruleId,
        kind: 'dispatch_rules_queued',
        reason: `派活规则判定排队，这次先不派：${reasonTextOf(rulePlan)}`,
        queued: true,
      });
    }
    // 体检判成没装、或不在岗的成员：不起会话，这件照旧排着，但要当场跟派活方说清是谁、为什么、怎么办。
    if (shared.planStart.dutyOf(record)[plannedMemberId] === false) {
      shared.state.deferredDispatches.set(taskId, { config, prompt });
      return dispatchNotSent({
        record,
        taskId,
        sessionId,
        memberId: plannedMemberId,
        ruleId: rulePlan === null ? '' : rulePlan.ruleId,
        kind: 'duty_blocked',
        reason: `${shared.membersHealth.memberHealthLabel(plannedMemberId)}不在岗（命令行没装或没登录），这件先排着没起会话：装好命令行或用 task_edit 换人派`,
        queued: true,
      });
    }
    const started = await shared.planStart.tryDispatch(config, prompt);
    if (started !== true) {
      // 没起会话（名额满、休息、额度、Magpie 没开、起不来）：件已经排进待派队列或记了失败，回执写清原因。
      // 也写一行日志：基座日志里看得到这件派过、为什么没起，不再只有成功的那几行。
      const why = shared.state.deferredDispatches.has(taskId) ? '先排队' : '起不来，已记失败';
      logLine('info', `派活没起会话：${taskId} 派给 ${plannedMemberId}，${why}`);
      shared.stateEmit.emitState();
      return;
    }
    // 只登记派活自己起的会话（调用方没给会话号）：调用方点名的会话（端到端里的 m12-limit-1 这类，
    // 写成 m9- 开头也一样）生命周期归调用方，中心状态离手不代表它已经结束，
    // 按它关会话会让同一成员的活误判满额（t2154、t2183）。
    if (selfStartedSession) {
      directSessions.set(sessionId, { taskId, memberId: plannedMemberId });
    }
    logLine('info', `派活起会话：${taskId} 派给 ${plannedMemberId}（会话 ${sessionId}）`);
    logLine('info', `派活发首条：${sessionId} 的任务卡已交给 ${plannedMemberId}`);
    if (rulePlan === null) {
      // 没经派活规则挑人（点名或照默认派）也要留一条派活记录：
      // 回执才说得出「派出去了」，不会只剩一句 sent。
      const recorded = recordDispatchPlan(shared.state, {
        taskId,
        memberId: plannedMemberId,
        model: str(plannedModel),
        effort: normalizeEffort(plannedEffort),
        ruleId: '',
        queued: false,
        reasons: [],
      });
      if (typeof record['requesterConversationId'] === 'string') {
        recorded['requesterConversationId'] = record['requesterConversationId'];
      }
    }
    // 派出去了不等于会话起来了：挂一个到点核对的定时器，限定时间内没收到会话在跑的回执，
    // 就把件放回队里并报「派出去没起来」。不在这里干等：等会把派活回执拖住，别的活也排不动。
    armStartConfirm({ taskId, sessionId, memberId: plannedMemberId });
    shared.stateEmit.emitState();
  }

  /** 到点核对的定时器：会话号 → 定时器；确认起来了就清掉，插件重载后旧的到点不再动新状态。 */
  const startConfirms = new Map();
  /**
   * 每条会话的核对代际：arm、clear、dispose 都加一，等待结束的回调先核自己那一代还在不在。
   * 第一段到点后还有第二段（waitSessionStartConfirm 最长再等 60 秒），这段里插件热重载、
   * 同一会话重派都会换一拨核对：旧的那拨到期不能再按现场判，否则会拿旧会话的「没起来」
   * 去关新会话、把件退回队里（t2146）。
   */
  const startConfirmGenerations = new Map();
  /** 插件卸载过没有：卸载后旧的那拨等待到期一律不动，现场已经归新插件（或没人管）了。 */
  let disposed = false;

  /** 换一代，回这一代的号：等待结束的回调照着它认自己还是不是最新的一拍。 */
  function bumpStartConfirmGeneration(sessionId) {
    const next = (startConfirmGenerations.get(sessionId) ?? 0) + 1;
    startConfirmGenerations.set(sessionId, next);
    return next;
  }

  /** 这一拍还算不算数：插件卸载了，或者这一代已经被后来的 arm/clear/dispose 顶掉，就不算。 */
  function startConfirmStillCurrent(sessionId, generation) {
    if (disposed) return false;
    return (startConfirmGenerations.get(sessionId) ?? 0) === generation;
  }

  /** 撤掉一条会话的到点核对定时器：重派、补派再 arm 前先撤，旧的那拍不许拿新现场判。 */
  function clearStartConfirm(sessionId) {
    // 先换一代：第二段还在等的那个回调醒来就知道自己作废了。
    bumpStartConfirmGeneration(sessionId);
    const pending = startConfirms.get(sessionId);
    if (pending === undefined) return;
    globalThis.clearTimeout(pending);
    startConfirms.delete(sessionId);
  }

  /** 插件卸载：到点核对的定时器全部撤掉，卸载后再到点会拿新插件（或空）的状态判，误报没起来。 */
  function dispose() {
    disposed = true;
    for (const timer of startConfirms.values()) globalThis.clearTimeout(timer);
    startConfirms.clear();
    // 第二段还在等的那些也一并作废：卸载后它们到期不能再关会话、退件。
    for (const sessionId of [...startConfirmGenerations.keys()]) {
      bumpStartConfirmGeneration(sessionId);
    }
  }

  /**
   * 起会话最多等这么久，和任务中心起会话的规格一致（docs/机制/派活/起会话和判卡住.md 第 9 步 120 秒）。
   * 冷启动慢的成员（Antigravity 首次拉起）60 秒才刚起来，65 秒就判没起来会把它白白关掉。
   */
  const START_CONFIRM_TOTAL_MS = 120_000;

  /**
   * 派出以后到点核一次：会话报到在跑就记一行「已建起并收到首条」；一直没起来就把件放回队里、
   * 记一笔派活失败（回执据此报 failed 带原因），不留在「在做」里等看门狗报「30 分钟没动静」。
   */
  function armStartConfirm({ taskId, sessionId, memberId }) {
    // 同一会话再 arm（重派、补派）先把旧的撤掉：旧的那拍到点会拿新派活的现场判，误报没起来。
    clearStartConfirm(sessionId);
    const generation = bumpStartConfirmGeneration(sessionId);
    const firstCheckMs =
      typeof shared.durationFromResources === 'function'
        ? shared.durationFromResources('dispatchStartConfirmMs', 60_000)
        : 60_000;
    // 先按配置等一段再开始核，核到总共等满 START_CONFIRM_TOTAL_MS 为止：两段加起来是 120 秒。
    const totalMs = Math.max(firstCheckMs, START_CONFIRM_TOTAL_MS);
    const armedAt = Date.now();
    const check = () => {
      startConfirms.delete(sessionId);
      if (!startConfirmStillCurrent(sessionId, generation)) return;
      if (!directSessions.has(sessionId)) return;
      const waitedMs = Math.max(0, Date.now() - armedAt);
      void waitSessionStartConfirm({
        timeoutMs: Math.max(1_000, totalMs - waitedMs),
        pollMs: 500,
        elapsedMs: waitedMs,
        probe: () => sessionStartProbe(sessionId, taskId, armedAt),
      })
        .then((confirmed) => {
          // 第二段等完了先核一遍：这期间插件卸载了、或者重派换了代，这一拍的结论不算，
          // 不然旧的那拍会把新会话关掉、把件退回队里。
          if (!startConfirmStillCurrent(sessionId, generation)) return;
          if (!directSessions.has(sessionId)) return;
          if (confirmed.ok) {
            logLine('info', `派活会话已建起并收到首条：${sessionId}（${memberId}）`);
            return;
          }
          if (sessionStartProbe(sessionId, taskId, armedAt).failed === true) return;
          failDispatchStart({
            taskId,
            sessionId,
            memberId,
            reason: confirmed.reason,
          });
        })
        .catch(() => undefined);
    };
    const timer = globalThis.setTimeout(check, firstCheckMs);
    timer?.unref?.();
    startConfirms.set(sessionId, timer);
  }

  /**
   * 会话起没起来：在跑表里记着这条会话且没收口，就算起来了；派活已记失败就带着原因回。
   * 失败记录只认这次派活之后写下的（sinceMs）：同一个任务编号重派过，上一次的失败记录还在表里，
   * 只按任务编号找会一上来就命中旧记录，真没起来也不放回队里（12-11 t2116）。
   */
  function sessionStartProbe(sessionId, taskId, sinceMs = 0) {
    return sessionStartAnswer({
      sessionId,
      taskId,
      sinceMs,
      failures: shared.state.dispatchFailures,
      runningSessions: shared.state.runningSessions,
    });
  }

  /**
   * 派出去没起来：关掉这条会话、撤掉会话登记，记一笔派活失败（dispatch_task 的回执据此报 failed 带原因），
   * 任务中心那件放回队里重派。不再把任务挂在「在做」里等看门狗报「30 分钟没动静」。
   */
  function failDispatchStart({ taskId, sessionId, memberId, reason }) {
    directSessions.delete(sessionId);
    clearStartConfirm(sessionId);
    shared.emitAcp('close', { sessionId, memberId });
    shared.emitAcp('mark-failed-start', { sessionId, memberId, reason: 'cannot_start' });
    upsertRunningSession(shared.state, { sessionId, memberId, status: 'closed' });
    shared.sessions.forgetSessionAlive(sessionId);
    shared.sessions.forgetSession(sessionId);
    recordDispatchFailure(shared.state, { taskId, memberId, reasons: [reason] });
    logLine('warn', `派出去没起来：${taskId} 派给 ${memberId} 的会话 ${sessionId} —— ${reason}`);
    const mirror = shared.centerMirror.get(sessionId);
    if (mirror !== undefined) shared.centerMirror.delete(sessionId);
    const center = shared.centerOf();
    if (center !== null) {
      const failed = center['sessionFailed']?.(shared.DISPATCHER_ACTOR, {
        taskId,
        kind: 'cannot_start',
        message: reason,
      });
      if (failed?.ok !== true) {
        center['reassign']?.(shared.SCHEDULER_ACTOR, { taskId, memberId: '' });
      }
    }
    shared.stateEmit.emitState();
  }

  /**
   * 任务中心说这些件已经离手（通过、交回、作废、卡住、放回队里）：直派会话让出名额，
   * 再按空位把同一成员排着的活补派出去。不补派的话，名额一直被一条没用的会话占着，
   * 下一条派给同一成员的活永远排不到（t2105）。
   */
  function releaseFinishedDirectSessionsOnCenter() {
    // 状态照任务中心内存里的真状态读，不看旧任务队列：旧队列只在验收通过、作废时才改 completed，
    // 交回待验收、待重排、失联、卡住时还写着 queued，照它判会话永远不让位（12-11 t2116 07:55 实测）。
    // 任务中心发给界面的 tasks 也不能用：那里滤掉了已结束的件，交回的那件根本不在里面。
    const center = shared.centerOf();
    let rows = null;
    if (center !== null && typeof center['lightView'] === 'function') {
      try {
        rows = center['lightView']();
      } catch {
        rows = null;
      }
    }
    // 空视图不可信：中心刚启动读档失败时 lightView() 回 []，派活时中心暂时不可用那几件也不在里面，
    // 照它判会把正在干的会话全关掉。视图空着就这一拍不动，等下一帧。
    if (!Array.isArray(rows) || rows.length === 0) return [];
    const rowById = new Map(
      rows.filter((row) => isRecord(row)).map((row) => [str(row['id']), row]),
    );
    // 哪些件确实挂进了任务中心（有镜像行）、中心又真把它标成了在做：只有这些件的状态才算数。
    const attachedTaskIds = new Set();
    const claimedTaskIds = new Set();
    for (const mirror of shared.centerMirror.values()) {
      if (!isRecord(mirror)) continue;
      const mirrorTaskId = str(mirror['taskId']);
      if (mirrorTaskId === '') continue;
      attachedTaskIds.add(mirrorTaskId);
      if (mirror['doing'] === true) claimedTaskIds.add(mirrorTaskId);
    }
    return releaseFinishedDirectSessions({
      runningSessions: shared.state.runningSessions,
      directSessions,
      taskStatusOf: (taskId) => {
        const row = rowById.get(taskId);
        // 中心里查不到这件：确实挂进过中心的（被删掉了）才算离手，没挂进去的本来就不在里面，
        // 查不到不代表离手，照样占着名额干着。
        if (row === undefined) return attachedTaskIds.has(taskId) ? 'submitted' : '';
        const status = str(row['status']);
        // 这件回到队里、又没人领着：只有中心真把它标成在做过的会话才算离手。
        // 标成在做没成的（中心刚起来、领不下来）中心里还是排队中，这条会话照旧干活。
        if (status === 'open' && !claimedTaskIds.has(taskId)) return '';
        return status;
      },
      // 中心记的领取会话号：换人、另起了会话，这条旧会话就该让位。
      claimSessionOf: (taskId) => str(rowById.get(taskId)?.['claim']?.['sessionId']),
    });
  }

  async function dualDispatch(payload) {
    if (shared.shutdownOrphans.isStoppingForShutdown()) return;
    const record = isRecord(payload) ? payload : {};
    const taskId = str(record['taskId'], `dual-${Date.now()}`);
    const requested = Array.isArray(record['memberIds'])
      ? record['memberIds'].filter((item) => typeof item === 'string' && item !== '')
      : [];
    const memberIds = [...new Set(requested)];
    const duty = shared.planStart.dutyOf(record);
    if (memberIds.some((memberId) => duty[memberId] === false)) {
      shared.notices.emitNotice('duty_blocked', '双方案需要两个在岗成员，这次没有派活');
      shared.stateEmit.emitState();
      return;
    }
    const repoPath = str(record['repoPath']);
    if (memberIds.length !== 2 || repoPath === '') {
      shared.notices.emitNotice(
        'decision_invalid',
        '同时对比两套方案需要选两位不同的群成员，并指定一个文件夹位置',
      );
      shared.stateEmit.emitState();
      return;
    }
    const title = str(record['title'], '未命名任务');
    const text = str(record['text']);
    const targetBranch = str(record['targetBranch'], 'main');
    const decisionId = str(record['decisionId'], `dual-gate-${taskId}`);
    const childTaskIds = memberIds.map((memberId) => `${taskId}-${memberId}`);
    shared.state.dualPlans.set(taskId, {
      taskId,
      decisionId,
      memberIds,
      childTaskIds,
      title,
      text,
      targetBranch,
      diffs: new Map(),
    });
    // 双方案也进任务中心：父件用 propose 挂上「等拍板」，子件各挂父件、派出即标在做。
    // 旧任务队列照写，右栏撤表后从中心仍能看见这一整件。
    const center = shared.centerOf();
    const goal = text === '' ? title : text;
    const childReadOnly = record['readOnly'] === true;
    if (center !== null && typeof center['propose'] === 'function') {
      center['propose'](shared.SCHEDULER_ACTOR, {
        id: taskId,
        title,
        goal,
        container: true,
        repoPath,
        notes: `双方案：${memberIds
          .map((memberId) => shared.membersHealth.memberLabel(memberId))
          .join('、')} 各出一版，两份交回后由主助手拍板；旧任务队列编号 ${taskId}`,
        taskType: '双方案',
        fromDispatch: true,
      });
    }
    shared.emitTaskBoard('queue', {
      taskId,
      title,
      groupId: str(record['groupId'], 'unknown'),
      memberIds,
      sessionIds: memberIds.map((memberId) => `dual-${taskId}-${memberId}`),
      text,
      createdAt: Date.now(),
    });
    for (let index = 0; index < memberIds.length; index += 1) {
      const memberId = memberIds[index];
      const childTaskId = childTaskIds[index];
      shared.worktrees.emitWorktree('create', {
        taskId: childTaskId,
        repoPath,
        targetBranch,
        memberId,
      });
      if (center !== null && typeof center['publish'] === 'function') {
        const childTitle = `【双方案】${title} · ${shared.membersHealth.memberLabel(memberId)} 的方案`;
        const childPublished = center['publish'](shared.SCHEDULER_ACTOR, {
          id: childTaskId,
          parentId: taskId,
          title: childTitle,
          goal,
          repoPath,
          readOnly: childReadOnly,
          // 两份方案各在自己那套工作副本里做，写范围分开记，免得中心当成撞文件。
          writeScope: childReadOnly ? [] : [childTaskId],
          steps: [`按 ${shared.membersHealth.memberLabel(memberId)} 的思路做一版`],
          verify: '两份方案并排比较后由主助手拍板',
          notes: `双方案子件：旧任务队列编号 ${childTaskId}`,
          pinnedMember: memberId,
          taskType: '双方案',
          fromDispatch: true,
        });
        if (childPublished?.ok === true) {
          const mirror = {
            taskId: childTaskId,
            memberId,
            title: childTitle,
            doing: false,
            source: 'publish',
            startedAt: Date.now(),
            renewedAt: 0,
            requesterConversationId: str(record['requesterConversationId']),
          };
          shared.centerMirror.set(`dual-${taskId}-${memberId}`, mirror);
          shared.mirror.markCenterDoing(mirror);
        }
      }
      void shared.planStart.tryDispatch(
        {
          taskId: childTaskId,
          sessionId: `dual-${taskId}-${memberId}`,
          memberId,
          duty,
          logFile: record['logFile'],
          pidFile: record['pidFile'],
          pid: record['pid'],
          model: record['model'],
          effort: record['effort'],
          basePort: record['basePort'],
          baseToken: record['baseToken'],
        },
        `【双方案】${title}\n${text}\n请按 ${shared.membersHealth.memberLabel(memberId)} 的思路做一版。`,
      );
    }
    shared.stateEmit.emitState();
  }

  function compareDualPlans(payload) {
    const record = isRecord(payload) ? payload : {};
    const taskId = str(record['taskId']);
    const plan = shared.state.dualPlans.get(taskId);
    if (plan === undefined) {
      shared.notices.emitNotice('decision_invalid', `找不到双方案任务：${taskId}`);
      shared.stateEmit.emitState();
      return;
    }
    plan['targetBranch'] = str(record['targetBranch'], plan['targetBranch']);
    for (const childTaskId of plan['childTaskIds']) {
      shared.worktrees.emitWorktree('diff', {
        taskId: childTaskId,
        targetBranch: plan['targetBranch'],
      });
    }
    shared.stateEmit.emitState();
  }

  function runOperation(payload) {
    const record = isRecord(payload) ? payload : {};
    const command = str(record['command']);
    const paths = Array.isArray(record['paths']) ? record['paths'] : [];
    // 不信调用方自报 kind：命令与管道过滤都只放行穷举出的只读子集，拿不准一律按写处理。
    const kind = isReadOnlyCommand(command, paths, record['kind']) ? 'read' : 'write';
    if (kind === 'write' && shared.state.readOnly) {
      const approvalId = `ap-m9-${shared.state.seq + 1}`;
      const approvalTaskId = `${str(record['taskId'], 'task-readonly')}-${approvalId}`;
      shared.ctx.emit(shared.APPROVAL_COMMAND_EVENT, {
        op: 'enqueue',
        sessionId: str(record['sessionId'], 'm9-readonly'),
        taskId: approvalTaskId,
        approvalId,
        source: 'dispatch',
        category: 'write',
        command,
        paths: Array.isArray(record['paths']) ? record['paths'] : [],
        workCopy: str(record['workCopy'], 'C:\\work\\copy'),
        reversible: false,
        readOnly: true,
        why: '禁止改文件时，写操作一件件给你批',
        ifNot: '不批准，这一步就不会执行',
        alternative: '先允许改文件，或改成只看不改的操作',
      });
      recordOperation(shared.state, { kind, command, allowed: false, approvalId });
    } else {
      recordOperation(shared.state, { kind, command, allowed: true, approvalId: '' });
    }
    shared.stateEmit.emitState();
  }

  function resolveDualPlan(record) {
    const decisionId = str(record['decisionId']);
    const optionId = str(record['optionId']);
    let plan = null;
    for (const candidate of shared.state.dualPlans.values()) {
      if (candidate['decisionId'] === decisionId) {
        plan = candidate;
        break;
      }
    }
    if (plan === null) {
      return;
    }
    shared.state.dualPlans.delete(plan['taskId']);
    const selected = plan['memberIds'].includes(optionId) ? optionId : '';
    if (selected === '') {
      shared.notices.emitNotice('decision_invalid', '两套方案都没选中，工作副本里的内容原样保留');
      return;
    }
    for (const memberId of plan['memberIds']) {
      const childTaskId = `${plan['taskId']}-${memberId}`;
      shared.worktrees.emitWorktree(memberId === selected ? 'merge' : 'discard', {
        taskId: childTaskId,
        targetBranch: plan['targetBranch'],
      });
    }
    const discarded = plan['memberIds'].find((memberId) => memberId !== selected) ?? '';
    shared.notices.emitNotice(
      'plan_merged',
      `已并回 ${shared.membersHealth.memberLabel(selected)} 的方案`,
    );
    shared.notices.emitNotice(
      'plan_discarded',
      `已放弃 ${shared.membersHealth.memberLabel(discarded)} 的方案，并清理了它的工作副本`,
    );
  }

  /** 群消息先过点名解析；同一句去掉点名后的正文发给解析出来的每个成员。 */
  async function groupMessage(payload) {
    const record = isRecord(payload) ? payload : {};
    const groupId = str(record['groupId']);
    const text = str(record['text']);
    const members = Array.isArray(record['members'])
      ? record['members']
      : (shared.groupRosters.get(groupId) ?? []);
    // 群名单优先，注册表补在后面；同一编号只认第一次出现的那份。
    const memberRegistry = shared.registry();
    const registered = normalizeGroupMembers(
      memberRegistry !== null && typeof memberRegistry.list === 'function'
        ? memberRegistry.list()
        : [],
    );
    const seen = new Set();
    const candidates = [];
    for (const member of [...normalizeGroupMembers(members), ...registered]) {
      if (seen.has(member.id)) continue;
      seen.add(member.id);
      candidates.push(member);
    }
    const parsed = resolveMentions(text, candidates);
    shared.ctx.emit(shared.GROUPS_COMMAND_EVENT, {
      op: 'message',
      sessionId: str(record['sessionId'], 'idle'),
      groupId,
      text: parsed.text,
      memberId: str(record['memberId'], 'main-brain'),
      at: Date.now(),
    });
    const baseSessionId = str(record['sessionId'], `m18-${groupId || 'group'}`);
    const duty = shared.planStart.dutyOf(record);
    const onDutyIds = parsed.memberIds.filter((memberId) => duty[memberId] !== false);
    if (onDutyIds.length < parsed.memberIds.length) {
      shared.notices.emitNotice('duty_blocked', '点名的成员不在岗，这次没有派活给他');
    }
    for (const [index, memberId] of onDutyIds.entries()) {
      const sessionId =
        baseSessionId.includes('{memberId}') || baseSessionId.includes('*')
          ? baseSessionId.replaceAll('{memberId}', memberId).replaceAll('*', memberId)
          : `${baseSessionId}-${memberId}`;
      void shared.planStart.tryDispatch(
        {
          taskId: `m18-${groupId || 'group'}-${Date.now()}-${index}-${memberId}`,
          sessionId,
          memberId,
          groupId,
          conversationId: baseSessionId,
          duty,
          logFile: record['logFile'],
          pidFile: record['pidFile'],
          model: record['model'],
          effort: record['effort'],
          basePort: record['basePort'],
          baseToken: record['baseToken'],
        },
        parsed.text,
      );
    }
  }

  /**
   * 这件任务在跑的会话：派活自己的镜像最准，其次任务中心领的会话，再看会话登记，最后用调用方给的编号。
   * 返回 null 表示没有会话跟着这件（主脑自己接的、已经停了的）。
   */
  function sessionOfTask(taskId, hintSessionId) {
    for (const [sessionId, mirror] of shared.centerMirror) {
      if (mirror.taskId !== taskId) continue;
      return { sessionId, memberId: mirror.memberId, title: mirror.title };
    }
    const center = shared.centerOf();
    const task = shared.centerTaskOf(center, taskId);
    const claim = isRecord(task?.['claim']) ? task['claim'] : {};
    const title = str(task?.['title'], taskId);
    const claimSessionId = str(claim['sessionId']);
    if (claimSessionId !== '') {
      return {
        sessionId: claimSessionId,
        memberId: str(claim['memberId'], str(task?.['lastMemberId'])),
        title,
      };
    }
    for (const entry of shared.sessions.entries()) {
      if (str(entry['taskId']) !== taskId || str(entry['sessionId']) === '') continue;
      return { sessionId: str(entry['sessionId']), memberId: str(entry['memberId']), title };
    }
    if (hintSessionId !== '') {
      return { sessionId: hintSessionId, memberId: str(task?.['lastMemberId']), title };
    }
    return null;
  }

  /**
   * 右栏「停下」：按任务编号停掉它在跑的成员会话，再以派活身份把任务放回排队。
   * 顺序照 docs/诊断/右栏停下-停会话口子与改法.md 第二节：先清镜像（留着它，会话一关就会被当成失败作废），
   * 再软停（ACP cancel；Marvis 走它自己的 cancel），等不到关闭就硬停（kill-parent；没有进程可杀的成员走 close），
   * 最后 requeue 放回排队，任务不被作废。做了一半的改动留在原处，不还原文件。
   * 找不到会话时只把任务放回排队，并在说明里写清「没有会话可停」。
   */
  async function stopTaskCommand(record) {
    const taskId = str(record['taskId']);
    if (taskId === '') {
      shared.notices.emitNotice('task_center', '停下要指明是哪一件：命令里没带任务编号');
      return { ok: false, error: '没带任务编号' };
    }
    const center = shared.centerOf();
    const found = sessionOfTask(taskId, str(record['sessionId']));
    let stop = 'none';
    if (found !== null) {
      // 先清镜像再发停止：随后那条关闭回帧就不会把这件按失败作废。
      shared.centerMirror.delete(found.sessionId);
      // 这一次关闭是本程序叫停的：退出照常记，但不算意外断。
      shared.sessions.suppressExit(found.sessionId);
      shared.emitAcp('cancel', { sessionId: found.sessionId, memberId: found.memberId });
      const { soft: stopSoftTimeoutMs, hard: stopHardTimeoutMs } = shared.sessions.stopTimeouts();
      if (await shared.sessions.waitSessionStopped(found.sessionId, stopSoftTimeoutMs)) {
        stop = 'soft';
      } else if (shared.sessions.asksMemberAlive(found.memberId)) {
        // 没有进程可杀的成员（Marvis）：硬停用它的 close，不往 acp-driver 发 kill-parent。
        shared.emitAcp('close', { sessionId: found.sessionId, memberId: found.memberId });
        stop = (await shared.sessions.waitSessionStopped(found.sessionId, stopHardTimeoutMs))
          ? 'hard'
          : 'hard-wait';
      } else {
        shared.emitAcp('kill-parent', { sessionId: found.sessionId });
        stop = (await shared.sessions.waitSessionStopped(found.sessionId, stopHardTimeoutMs))
          ? 'hard'
          : 'hard-wait';
      }
    }
    const title = found?.title ?? str(shared.centerTaskOf(center, taskId)?.['title'], taskId);
    let requeued = false;
    let error = '';
    if (center === null || typeof center['requeue'] !== 'function') {
      error = '任务中心没接上';
    } else {
      try {
        const result = center['requeue'](shared.DISPATCHER_ACTOR, {
          taskId,
          reason: '右栏停下，放回队里',
          // 停下的件停在队里等人点「接着派」：派活下一拍不再领走重做。
          hold: true,
        });
        requeued = result?.ok === true;
        if (!requeued) error = str(result?.error, '没回应');
      } catch (thrown) {
        error = thrown instanceof Error ? thrown.message : String(thrown);
      }
    }
    const stopped =
      stop === 'none'
        ? `没找到「${title}」在跑的会话，只把任务放回排队`
        : stop === 'soft'
          ? `已停下「${title}」的会话，任务放回排队`
          : stop === 'hard'
            ? `「${title}」的会话没响应软停，已直接结束，任务放回排队`
            : `「${title}」的会话叫停后还没停下来，任务先放回排队`;
    const message = requeued
      ? `${stopped}，做了一半的改动留在原处`
      : `${stopped}；放回排队没成：${error}`;
    shared.notices.emitNotice(requeued ? 'task_stopped' : 'task_center', message);
    return {
      ok: requeued,
      taskId,
      sessionId: found?.sessionId ?? '',
      memberId: found?.memberId ?? '',
      stopped: stop,
      requeued,
      error,
      message,
    };
  }

  async function handleCommand(payload) {
    const record = isRecord(payload) ? payload : {};
    const op = str(record['op']);

    if (op === 'prepareWorkspace') {
      // 命令行自领改码件走这条：任务中心动作表里没有 prepareWorkspace，真正建副本的在派活接线。
      // 只认 scheduler，且只给「自己领着的那件」建（claim.bySelf 且领取人就是发命令的人）。
      const actor = isRecord(record['actor']) ? record['actor'] : {};
      const requestId = str(record['requestId']);
      const actorId = str(actor['memberId']);
      const taskId = str(isRecord(record['input']) ? record['input']['taskId'] : '');
      const reject = (error) => {
        shared.stateEmit.emitState({ workspacePrepared: { requestId, ok: false, error } });
        return { ok: false, error };
      };
      if (str(actor['role']) !== 'scheduler' || actorId === '' || taskId === '') {
        return reject('只有调度能为自己的件备工作副本');
      }
      const center = typeof shared.centerOf === 'function' ? shared.centerOf() : null;
      const view = typeof center?.view === 'function' ? center.view() : null;
      const task = (Array.isArray(view?.tasks) ? view.tasks : []).find(
        (item) => item?.id === taskId,
      );
      if (!isRecord(task) || task.claim?.bySelf !== true || str(task.claim?.memberId) !== actorId) {
        return reject('这件不是你领着的，不能替别人备副本');
      }
      void Promise.resolve(shared.centerDispatcher?.prepareWorkspace?.(taskId, actorId))
        .then((prepared) => {
          const path =
            typeof prepared?.path === 'string' && prepared.path !== ''
              ? prepared.path
              : typeof prepared?.cwd === 'string' && prepared.cwd !== ''
                ? prepared.cwd
                : '';
          shared.stateEmit.emitState({
            workspacePrepared:
              path === ''
                ? { requestId, ok: false, error: prepared?.error ?? '没拿到工作副本' }
                : { requestId, ok: true, path },
          });
        })
        .catch((error) => {
          shared.stateEmit.emitState({
            workspacePrepared: { requestId, ok: false, error: String(error) },
          });
        });
      return { ok: true };
    } else if (op === 'state' || op === 'summary') {
      // 只读快照；带 taskId 时顺手问一次任务清单，供 MCP query_task 走同一条壳侧白名单。
      if (typeof record['taskId'] === 'string' && record['taskId'] !== '') {
        shared.emitTaskBoard('state', { taskId: record['taskId'] });
      }
    } else if (op === 'configure') {
      setToneScript(shared.state, record['toneCheckScript']);
    } else if (op === 'queue') {
      shared.emitTaskBoard('queue', record);
    } else if (op === 'decision') {
      const checked = shared.validateDecision(record);
      if (!checked.ok) {
        recordDecisionRejection(shared.state, checked.error);
        shared.notices.emitNotice('decision_invalid', checked.error);
      } else {
        shared.emitTaskBoard('decision', record);
      }
    } else if (op === 'resolveDecision') {
      for (const [taskId, config] of [...shared.state.pendingDispatches]) {
        if (config['decisionId'] === record['decisionId']) {
          shared.state.pendingDispatches.set(taskId, { ...config, waitingDecision: false });
        }
      }
      resolveDualPlan(record);
      shared.emitTaskBoard('resolve', record);
    } else if (op === 'dispatch') {
      return await dispatchTask(record);
    } else if (op === 'dualDispatch') {
      await dualDispatch(record);
      return;
    } else if (op === 'compareDualPlans') {
      compareDualPlans(record);
      return;
    } else if (op === 'handoff') {
      const taskId = str(record['taskId']);
      const handoffMemberId = str(record['memberId'], DEFAULT_MEMBER_ID);
      shared.state.pendingHandoffs.set(taskId, {
        taskId,
        sessionId: str(record['sessionId'], `m9-handoff-${taskId}`),
        memberId: handoffMemberId,
        logFile: record['logFile'],
        pidFile: record['pidFile'],
        title: str(record['title'], '接着上一位做'),
        basePort: record['basePort'],
        baseToken: record['baseToken'],
      });
      shared.emitTaskBoard('handoff', { taskId, memberId: handoffMemberId });
    } else if (op === 'pause') {
      beginPause(shared.state);
      shared.emitAcp('pause-all');
    } else if (op === 'resume') {
      // 恢复提示由 driver 的 acp/pause 事件生成，那里带的是真杀掉的轮数。
      shared.emitAcp('resume-all');
    } else if (op === 'setReadOnly') {
      const enabled = record['value'] === true;
      shared.emitAcp('set-read-only', { value: enabled });
      if (!enabled) {
        shared.ctx.emit(shared.APPROVAL_COMMAND_EVENT, { op: 'mark-read-only-exited' });
      }
    } else if (op === 'stopTask' || op === 'stopSession') {
      // 右栏「停下」：停掉这件在跑的会话，再以派活身份放回排队；停完（或超时）才继续往下。
      // 两个名字都认：stopTask 是本插件的主叫法，stopSession 照 docs/诊断 里给任务中心的写法。
      await stopTaskCommand(record);
      return;
    } else if (op === 'findRestorePoint') {
      // 「回到这句之前」开菜单时只查这句有没有恢复点：不预览、不撤回、文件不动。
      // 结果按 requestId 发一帧 dispatch/state，别的插件也收得到。
      const found = await shared.worktrees.findRestorePoint(
        record['sessionId'],
        record['messageId'],
      );
      shared.stateEmit.emitState({
        restorePoint: {
          requestId: str(record['requestId']),
          ok: found.ok === true,
          reason: str(found['reason']),
          label: str(found['label']),
          createdAt: typeof found['createdAt'] === 'number' ? found['createdAt'] : 0,
        },
      });
      if (found.ok !== true) return { ok: false, reason: found.reason };
      return { ok: true, label: found['label'], createdAt: found['createdAt'] };
    } else if (op === 'restoreWorktree') {
      // 「回到这句之前」退文件：按这句钉住的恢复点退，不在副本里就照实回没有恢复点。
      // 执行条等的是 dispatch/state 的 shared.state.restore，按 requestId 对上才算回话。
      const restored = await shared.worktrees.rewindWorktree(
        record['sessionId'],
        record['memberId'],
        record['messageId'],
      );
      shared.stateEmit.emitState({
        restore: {
          requestId: str(record['requestId']),
          ok: restored.ok === true,
          reason: str(restored['reason']),
          label: str(restored['label']),
        },
      });
      return restored;
    } else if (op === 'checkpointForMessage') {
      // 发话前给这句钉恢复点：pending 和结果两帧都按 requestId 发出去。
      return await shared.worktrees.checkpointForMessage(
        record['sessionId'],
        record['memberId'],
        record['messageId'],
        record['label'],
        record['requestId'],
      );
    } else if (op === 'operation') {
      runOperation(record);
      return;
    } else if (op === 'groupMessage') {
      await groupMessage(record);
    } else if (op === 'mcpConfig') {
      shared.planStart.mcpServersFor(record);
    } else if (op === 'selfRelease') {
      // 「关于与更新」里点「再出一次」：用上次那份源码再出；正在出就不动。
      shared.selfRelease.retry();
    } else if (op === 'memberQuota') {
      // 外壳交来的名额：上限可能调高了、休息可能取消了，排着的活马上按新的再试一遍。
      shared.state.memberQuota = parseDispatchQuota(record['quota']);
      // 外壳重交的名额没带额度窗口：把落盘的当前账号那档并回去。
      shared.membersHealth.syncMemberQuotaWindows();
      for (const memberId of new Set(
        [...shared.state.deferredDispatches.values()].map((item) => item.config.memberId),
      )) {
        // 等这一轮重排走完再报状态：外壳拿到的排队名单和刚派出去的活对得上。
        await shared.planStart.drainDeferred(memberId);
      }
    } else {
      return;
    }
    shared.stateEmit.emitState();
  }

  return {
    dispatchTask,
    handleCommand,
    stopTaskCommand,
    normalizeGroupMembers,
    releaseFinishedDirectSessions: releaseFinishedDirectSessionsOnCenter,
    dispose,
  };
}
