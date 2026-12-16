/** M9 派活插件：MCP 工具后端、口吻检查、决策门编排、暂停/只读开关与假成员交接。 */
import {
  ACP_DRIVER_PLUGIN_ID,
  BUTLER_GROUP_ID,
  GROUPS_SESSION_DELETED_EVENT,
  HEALTH_REPORT_EVENT,
  MEMBER_ATTENTION_EVENT,
  PLUGIN_TARGET_FIELD,
  RELEASE_MANIFEST_NAME,
  SESSION_ENV_EVENT,
  fengModelEnv,
} from '@feng/contracts';
import { join } from 'node:path';
import {
  MEMBER_COOLDOWNS_FILE,
  SESSION_REGISTRY_FILE,
  closeSessionRegistry,
  createDispatchState,
  endPause,
  memberCooldownIds,
  memberCooldownOf,
  parseMemberCooldowns,
  serializeMemberCooldowns,
  serializeSessionRegistry,
  setReadOnly,
  setQueuedTasks,
  upsertRunningSession,
} from '../state.mjs';
import { wireCenterDispatcher } from '../center-wiring.mjs';
import { probeMagpie, resetMagpieProbe } from '../magpie-probe.mjs';
import {
  LOG_DIR as SELF_RELEASE_LOG_DIR,
  RUNNER,
  STATE_FILE as SELF_RELEASE_STATE_FILE,
  createSelfRelease,
  isFengSourceManifest,
  logFileName,
} from '../self-release.mjs';
import { buildDualPlanOptions } from '../concurrency.mjs';
import { FENG_MEMBER_ID, registerFengMember } from '../../member-feng/register.mjs';
import { TASK_BOARD_HANDOFF_EVENT, validateDecision } from '../../task-board/state.mjs';
import { createCenterFollowup } from './center-followup.mjs';
import { createMembersHealth, quotaView } from './members-health.mjs';
import { currentAccount } from '../quota-account.mjs';
import { quotaExhaustedOf } from '../quota-windows.mjs';
import { createMirror } from './mirror.mjs';
import { createNotices } from './notices.mjs';
import { createPlanStart } from './plan-start.mjs';
import { createRunCommands } from './run-commands.mjs';
import { createSessions } from './sessions.mjs';
import { createShutdownOrphans } from './shutdown-orphans.mjs';
import { createStateEmit } from './state-emit.mjs';
import { isRecord, str } from './util.mjs';
import { createWorktrees } from './worktrees.mjs';

/**
 * 没点名时的缺省成员：和派活规则自己的缺省一致
 * （plugins/dispatch-rules/plan.mjs 的 CHAT_DEFAULT_TARGET_FALLBACK）。
 */
const DEFAULT_MEMBER_ID = 'feng';

export {
  MEMBERS_READ_PROJECT_RULES,
  cardWithRules,
  recycleIndexLockCommand,
  shouldRecycleIndexLock,
  withProjectRulesCard,
} from './rules-card.mjs';

/** 额度窗口跟着额度记账那块走（server/members-health.mjs）：状态接口经它读到，导出面照旧。 */
export { quotaView };

const DISPATCH_COMMAND_EVENT = 'dispatch/command';
const DISPATCH_STATE_EVENT = 'dispatch/state';
const DISPATCH_NOTICE_EVENT = 'dispatch/notice';
const TASK_BOARD_COMMAND_EVENT = 'task-board/command';
const TASK_BOARD_STATE_EVENT = 'task-board/state';
/** 任务中心里这些状态代表这件活已交回或已通过（同 mcp/wait.mjs 的 DONE_STATUSES）。 */
const DONE_STATUSES = new Set(['accepted', 'completed', 'done', 'submitted']);
/** 离手状态：会话放掉、名额让出来。不含 open：排队等派的活在任务中心本来就是 open，含了会被当场清掉。 */
const RELEASED = new Set(['cancelled', 'stuck', 'replan', 'lost']);
/** 任务清单的「任务中心」服务：出新版的开始和结果记到那几件任务上。 */
const TASK_CENTER_SERVICE = 'task-board:center';
/** 连接器插件：它给的启动配置照搬给成员和主会话挂一个 Gemini MCP；没装就少这一项。 */
const GEMINI_SERVICE = 'gemini-bridge:service';
/** 我的资源插件：它给的只读「查资源」工具启动配置照搬给成员和主会话；没装或关着就少这一项。 */
const MY_RESOURCES_SERVICE = 'my-resources:service';
/** 画布插件：它给的「画布」工具启动配置给成员和主会话挂上，让成员能读、改画布；没装或关着就少这一项。 */
const CANVAS_SERVICE = 'canvas:service';
const ACP_COMMAND_EVENT = 'acp/command';
const ACP_STATE_EVENT = 'acp/state';
const ACP_PAUSE_EVENT = 'acp/pause';
const ACP_READ_ONLY_EVENT = 'acp/read-only';
const APPROVAL_READ_ONLY_EXITED_EVENT = 'approvals/read-only-exited';
const APPROVAL_STATE_EVENT = 'approvals/state';
const WORKTREES_COMMAND_EVENT = 'worktrees/command';
const WORKTREES_STATE_EVENT = 'worktrees/state';
const APPROVAL_COMMAND_EVENT = 'approvals/command';
const GROUPS_COMMAND_EVENT = 'groups/command';
const GROUPS_STATE_EVENT = 'groups/state';
const PLUGIN_ID = 'dispatch';
/** 基座关停前广播的收手事件；字符串照 base/src/http.ts 写死，跨 .mjs 不引 TS。 */
const SHUTDOWN_PREPARE_EVENT = 'shutdown/prepare';
const SHUTDOWN_RUNNING_EVENT = 'shutdown/running';
/** 进程级只挂一个监听，多个派活实例共用，免得测试或热重载把事件发射器撑爆。 */
const liveShutdownPrepareHandlers = new Set();
function broadcastProcessShutdownPrepare(payload) {
  for (const handler of [...liveShutdownPrepareHandlers]) {
    try {
      handler(payload);
    } catch {
      // 单个实例收手失败不挡别家。
    }
  }
}
if (typeof process !== 'undefined' && typeof process.on === 'function') {
  process.on(SHUTDOWN_PREPARE_EVENT, broadcastProcessShutdownPrepare);
}
const DISPATCH_RULES_SERVICE = 'dispatch-rules:service';
/** 成员注册表经服务取，不直接 import 注册表插件的文件；清单 requires 写了它，装载器先装注册表。 */
const MEMBER_REGISTRY_SERVICE = 'member-registry:registry';

/**
 * 这台会话在任务中心认什么角色：执行件照派活交来的 mcpRole 认，只拿执行工具；
 * 主会话和管家群里的风（照现有的管家群主会话判定）是指挥，拿完整的调度工具。
 */
export function taskMcpRoleOf(payload) {
  const role = str(payload?.['mcpRole']);
  if (role === 'executor' || role === 'scheduler') return role;
  return payload?.['groupId'] === BUTLER_GROUP_ID && str(payload?.['memberId']) === FENG_MEMBER_ID
    ? 'scheduler'
    : '';
}

export default async function apply(ctx, resources) {
  /** 派活跳过表只留最近 50 条，新的在前。 */
  const SKIPPED_STATE_LIMIT = 50;
  const state = createDispatchState();
  // 风改自己：改 Feng 源码的活并回去以后排队出新版（self-release.mjs），状态跟着派活状态发出去。
  const pluginDataDir =
    isRecord(resources) && typeof resources.dataDir === 'string' ? resources.dataDir : '';
  /**
   * 各块共用的东西：ctx、resources、state，跟着块走的可变数据，和暂时还没拆成块的公共动作。
   * 块之间互相调用一律在调用时经 shared 取（shared.<块>.<函数>()），不在建工厂时取一份存着；
   * 拆法见 docs/模块/dispatch.md「服务端怎么拆块」。
   */
  const shared = {
    ctx,
    resources,
    state,
    /** 插件数据目录：会话登记落在这里。 */
    pluginDataDir,
    /** 调度、派活两个身份：所有块共用这一份只读对象。 */
    SCHEDULER_ACTOR: Object.freeze({ role: 'scheduler' }),
    DISPATCHER_ACTOR: Object.freeze({ role: 'dispatcher' }),
    /** 中心调度器在下面才接好；启动时对账重派先排进待派队列，接好后再起会话。 */
    centerDispatcher: null,
    /** 会话编号 → 任务中心镜像行：镜像块拆出去以前先挂在 shared 上，块和本体共用这一份 Map。 */
    centerMirror: new Map(),
    /** 群名册：启动链写时间线提示，本体接线收群状态帧，两边共用这一份。 */
    groupRosters: new Map(),
    /** Gemini 连接器、派活规则的服务名：事件名和常量留在本体，块要取就经 shared 取。 */
    GEMINI_SERVICE,
    MY_RESOURCES_SERVICE,
    CANVAS_SERVICE,
    DISPATCH_RULES_SERVICE,
    /** 风成员登记、身份和身份判定在启动链里要用；跨插件 import 只留在本体这一处。 */
    registerFengMember,
    FENG_MEMBER_ID,
    taskMcpRoleOf,
    /** 问活要发的 ACP 命令事件名：事件名常量留在本体，块要发就经 shared 取，不另抄一份字符串。 */
    ACP_COMMAND_EVENT,
    /** 工作副本命令、状态事件名：工作副本块（server/worktrees.mjs）要发要听就经 shared 取，不另抄一份。 */
    WORKTREES_COMMAND_EVENT,
    WORKTREES_STATE_EVENT,
    /** 派活状态事件名：状态发射块（server/state-emit.mjs）发 dispatch/state 用，不另抄一份。 */
    DISPATCH_STATE_EVENT,
    /** 通知事件名和插件编号：通知块（server/notices.mjs）发 dispatch/notice 用，不另抄一份。 */
    DISPATCH_NOTICE_EVENT,
    PLUGIN_ID,
    /** 回在跑会话数的事件名：关机块（server/shutdown-orphans.mjs）发它，不另抄一份。 */
    SHUTDOWN_RUNNING_EVENT,
  };
  // 成员、Magpie、额度、健康这一块在 server/members-health.mjs：成员叫法、Magpie 探活、额度记账和体检名额都在里面。
  shared.membersHealth = createMembersHealth(shared);
  // 额度用完的窗口也挡派：体检报有问题或当前账号那行记着耗尽（没到重置时刻）都不派。
  // quotaView 现算 exhausted，过了重置时刻自动放行；体检那条路照旧。
  const healthQuotaBlocked = shared.membersHealth.quotaBlocked;
  shared.membersHealth.quotaBlocked = (memberId) => {
    if (healthQuotaBlocked(memberId)) return true;
    const digest = currentAccount(memberId, process.env);
    return quotaExhaustedOf(quotaView(), memberId, digest ?? 'unknown').exhausted === true;
  };
  // 状态发射与节流这一块在 server/state-emit.mjs：派活状态发给界面、停摆进出补发、跑一轮中心派活都在里面。
  shared.stateEmit = createStateEmit(shared);
  /** 从 resources 取毫秒数：没给、不是有限数或负数就照默认。 */
  function durationFromResources(key, fallback) {
    const given = isRecord(resources) ? resources[key] : undefined;
    return typeof given === 'number' && Number.isFinite(given) && given >= 0 ? given : fallback;
  }
  // 还没拆成块的公共动作和常量先挂 shared 上，块要用就经 shared 取；等它那块拆出去再挪走。
  shared.durationFromResources = durationFromResources;
  shared.fileFor = fileFor;
  /** 派活跳过表只留最近这么多条：状态发射块发状态时也按这个数截。 */
  shared.SKIPPED_STATE_LIMIT = SKIPPED_STATE_LIMIT;
  shared.centerOf = centerOf;
  // 额度记账在 server/members-health.mjs：通知这块推失败时要记一笔，先经 shared 取。
  shared.recordQuotaFailure = shared.membersHealth.recordQuotaFailure;
  // 启动链那块要用的公共动作还留在本体，经 shared 取。
  shared.launchOverridesFor = launchOverridesFor;
  shared.withDraftMode = withDraftMode;
  shared.emitAcp = emitAcp;
  shared.emitTaskBoard = emitTaskBoard;
  // 任务中心镜像这一块要用的公共动作和常量：中心里查那件、写范围、成员叫法、群命令事件。
  shared.centerTaskOf = centerTaskOf;
  shared.centerWriteScope = centerWriteScope;
  shared.validateDecision = validateDecision;
  shared.APPROVAL_COMMAND_EVENT = APPROVAL_COMMAND_EVENT;
  shared.memberLabel = shared.membersHealth.memberLabel;
  shared.GROUPS_COMMAND_EVENT = GROUPS_COMMAND_EVENT;
  // 工作副本、检查点、退回文件这一块在 server/worktrees.mjs。
  shared.worktrees = createWorktrees(shared);
  // 会话登记、进程判活、对账、失联这一块在 server/sessions.mjs。
  shared.sessions = createSessions(shared);

  /** 派活会话登记的文件路径：和 sessions 块读写的同一份。 */
  const registryPath = join(pluginDataDir, SESSION_REGISTRY_FILE);
  /** 登记写回文件：和 sessions 块一样经 ctx.fs 原子写，写不进去也不影响内存里的名额。 */
  function persistRegistry() {
    const fs = typeof ctx.fs === 'function' ? ctx.fs() : null;
    if (fs === null || typeof fs.writeTextAtomic !== 'function') return;
    try {
      void Promise.resolve(
        fs.writeTextAtomic(registryPath, serializeSessionRegistry(shared.sessions.entries())),
      ).catch(() => undefined);
    } catch {
      // 写盘失败不影响名额：内存里已经收口。
    }
  }
  /**
   * 成员额度冷却跟着插件数据目录存盘：风重启后照它恢复，额度没恢复的成员不再被点名派一次。
   * 和会话登记同一个做法：经 ctx.fs 原子写，写不进去只丢重启后的记忆，不影响内存里已挡住的派活。
   */
  const cooldownsPath = join(pluginDataDir, MEMBER_COOLDOWNS_FILE);
  let cooldownWrites = Promise.resolve();
  /** 挂上冷却、读回时调用：过恢复时刻的当场丢掉，不在盘上攒过期条目。 */
  function persistCooldowns() {
    const fs = typeof ctx.fs === 'function' ? ctx.fs() : null;
    if (fs === null || typeof fs.writeTextAtomic !== 'function') return;
    let text;
    try {
      text = serializeMemberCooldowns(state);
    } catch {
      return;
    }
    cooldownWrites = cooldownWrites.then(async () => {
      try {
        await fs.writeTextAtomic(cooldownsPath, text);
      } catch {
        // 写盘失败不影响派活闸门：内存里那份照旧挡着。
      }
    });
  }
  shared.persistCooldowns = persistCooldowns;

  /** 起来时读回冷却：读不出来就按没有冷却起，别让坏文件挡住全部派活。 */
  async function restoreCooldowns() {
    const fs = typeof ctx.fs === 'function' ? ctx.fs() : null;
    if (fs === null || typeof fs.readText !== 'function') return;
    let text;
    try {
      text = await fs.readText(cooldownsPath);
    } catch {
      return;
    }
    if (typeof text !== 'string' || text.trim() === '') return;
    const loaded = parseMemberCooldowns(text);
    state.memberCooldowns = loaded;
    // 过恢复时刻的读回时已经丢掉：盘上那份跟着收一遍，界面也不会看到已经过期的条目。
    persistCooldowns();
  }

  /** 进程判活：单测注入 pidIsAlive，生产用进程表；认不出的按不在处理。 */
  const isPidAlive =
    isRecord(resources) && typeof resources['pidIsAlive'] === 'function'
      ? resources['pidIsAlive']
      : (pid) => {
          if (!Number.isInteger(pid) || pid <= 0) return false;
          try {
            process.kill(pid, 0);
            return true;
          } catch (error) {
            return error?.code === 'EPERM';
          }
        };
  /**
   * 把符合条件的会话登记当场标 closed、在跑表一起收掉让出名额。
   * 只认会话编号，逐条收口；返回被关的 { sessionId, memberId } 给调用方补派。
   */
  function closeRegistrySessions(match) {
    const closed = [];
    for (const entry of [...shared.sessions.entries()]) {
      if (!isRecord(entry)) continue;
      if (entry.status === 'closed' || entry.status === 'idle') continue;
      if (match(entry) !== true) continue;
      const sessionId = str(entry['sessionId']);
      if (sessionId === '') continue;
      const memberId = str(entry['memberId']);
      if (closeSessionRegistry(shared.sessions.entries(), sessionId) !== true) continue;
      upsertRunningSession(state, { sessionId, memberId, status: 'closed' });
      shared.sessions.forgetSessionAlive(sessionId);
      closed.push({ sessionId, memberId });
    }
    if (closed.length > 0) {
      persistRegistry();
      // 装载对账时自更新那块还没接好：那时只落登记，状态等接线完再发。
      if (isRecord(shared.selfRelease)) shared.stateEmit.emitState();
    }
    return closed;
  }
  /**
   * 任务中心把一件判失联、卡住或放回队里：同任务编号的派活会话跟着标 closed，
   * 名额当场空出；随后按成员把被挡下的活按顺序补派出去。
   * 事件在任务中心状态帧里，和通知、hung 收口读的是同一份 events。
   */
  function closeReleasedSessions(centerView) {
    const events = Array.isArray(centerView?.events) ? centerView.events : [];
    const RELEASE_EVENTS = new Set(['lost', 'stuck', 'requeued']);
    const taskIds = new Set();
    for (const item of events) {
      if (!isRecord(item) || !RELEASE_EVENTS.has(str(item['kind']))) continue;
      const id = str(item['taskId']);
      if (id !== '') taskIds.add(id);
    }
    if (taskIds.size === 0) return;
    const matches = (entry) => {
      const taskId = str(entry['taskId']);
      if (taskIds.has(taskId)) return true;
      // 兼容会话号直接按 m9-<任务号> 起的旧登记。
      const sessionId = str(entry['sessionId']);
      return sessionId.startsWith('m9-') && taskIds.has(sessionId.slice(3));
    };
    const closed = closeRegistrySessions(matches);
    for (const memberId of new Set(closed.map((item) => item.memberId))) {
      if (memberId !== '') void shared.planStart.drainDeferred(memberId);
    }
  }
  // 任务中心镜像与同步这一块在 server/mirror.mjs。
  shared.mirror = createMirror(shared);
  // 通知与推送这一块在 server/notices.mjs。
  shared.notices = createNotices(shared);
  // 会话登记、任务中心镜像两块还经 shared.emitNotice 发提示：通知这块拆出去以后照旧挂一份在 shared 上，
  // 等它们改成经 shared.notices 取再撤。
  shared.emitNotice = shared.notices.emitNotice;
  // 中心提交跟踪、换人重派与启动失败兜底这一块在 server/center-followup.mjs。
  shared.centerFollowup = createCenterFollowup(shared);
  // 关机准备与孤儿任务重排这一块在 server/shutdown-orphans.mjs。
  shared.shutdownOrphans = createShutdownOrphans(shared);
  // 派活计划、成员容量、额度闸门与启动链这一块在 server/plan-start.mjs。
  shared.planStart = createPlanStart(shared);
  // 其余块还经 shared 取这些动作：调用时指向新块，不另抄一份。
  shared.tryDispatch = shared.planStart.tryDispatch;
  shared.fengModelLaunch = shared.planStart.fengModelLaunch;
  shared.limitOf = shared.planStart.limitOf;
  shared.restingUntil = shared.planStart.restingUntil;
  shared.drainDeferred = shared.planStart.drainDeferred;
  // 启动链起的会话要挂静默探测的按需定时器；函数定义在本体，调用时才取。
  shared.armSessionScan = armSessionScan;
  // 起来先对一次账：读回会话登记，认领还活着的成员会话，没进程的问成员判活。
  await shared.sessions.restore();
  // 再读回成员额度冷却：挑人闸门和回执在下面接线时就读到恢复前的名单。
  await restoreCooldowns();
  // 重启对账：经 dispatch_task 派出的会话（m9-<任务号>）没标关、又没有活进程的登记一律标 closed，
  // 别留着空占名额。成员自己起、按会话号问成员判活的那类（pid 0 的如 Marvis）照旧走问活，不动它们。
  closeRegistrySessions((entry) => {
    const sessionId = str(entry['sessionId']);
    if (!sessionId.startsWith('m9-')) return false;
    const pid = Number(entry['pid']);
    return !(pid > 0) || isPidAlive(pid) !== true;
  });
  const selfRelease = createSelfRelease({
    run: (repo, logFile) => {
      if (typeof resources?.exec?.run !== 'function') {
        return Promise.reject(new Error('风的后台服务还没开启安全执行功能，暂时无法运行'));
      }
      // 到 3 小时只发预警、不强杀进程：超时报警由 createSelfRelease 自己的定时器走 onTimeoutAlert。
      // 这里不传 timeoutMs，只有外部 signal（插件卸载、风关掉）才由基座的受控执行结束进程。
      return resources.exec
        .run(process.execPath, [RUNNER, repo, logFile], {
          cwd: repo,
          env: { ELECTRON_RUN_AS_NODE: '1' },
        })
        .then((result) => ({
          code: result.code,
          timedOut: result.timedOut === true || result.code === null,
        }));
    },
    isFengSource: async (repo) => {
      try {
        const fs = ctx.fs({ readonlyAllow: [repo] });
        return isFengSourceManifest(await fs.readText(join(repo, 'package.json')));
      } catch {
        return false;
      }
    },
    readRelease: async (repo) => {
      const fs = ctx.fs({ readonlyAllow: [repo] });
      const manifest = JSON.parse(await fs.readText(join(repo, '发布', RELEASE_MANIFEST_NAME)));
      const text = (key) =>
        isRecord(manifest) && typeof manifest[key] === 'string' ? manifest[key] : '';
      return { version: text('version'), builtAt: text('builtAt') };
    },
    readText: (path) => ctx.fs().readText(path),
    readState: () => ctx.fs().readText(join(pluginDataDir, SELF_RELEASE_STATE_FILE)),
    writeState: (text) =>
      ctx.fs().writeTextAtomic(join(pluginDataDir, SELF_RELEASE_STATE_FILE), text),
    logFile: (now) => join(pluginDataDir, SELF_RELEASE_LOG_DIR, logFileName(now)),
    emitNotice: (kind, message, details) => shared.notices.emitNotice(kind, message, details),
    onTimeoutAlert: (alert) => {
      const center = centerOf();
      if (center === null || typeof center['watchAlert'] !== 'function') return;
      const minutes = Math.round(Number(alert?.elapsedMs ?? 0) / 60_000);
      const tail = typeof alert?.tailOutput === 'string' ? alert.tailOutput : '';
      for (const taskId of alert?.taskIds ?? []) {
        try {
          center['watchAlert'](shared.DISPATCHER_ACTOR, {
            taskId,
            kind: 'release_timeout',
            reason: 'release_timeout',
            detail: `做新版 ${minutes} 分钟还没完，已报上级请定夺，没强杀进程。${tail === '' ? '' : `\n最后输出：\n${tail}`}`,
            elapsedMs: Number(alert?.elapsedMs) || 0,
            tailOutput: tail,
          });
        } catch {
          // 这件刚好被改掉了：跳过。
        }
      }
    },
    note: (taskIds, text) => noteTasks(taskIds, text),
    changed: () => shared.stateEmit.emitState(),
    now: () => Date.now(),
  });
  // 状态发射要读新版的进度：状态发射块经 shared 取这一份（见 server/state-emit.mjs 的 emitState）。
  shared.selfRelease = selfRelease;
  // 上级下令停会话且明说 discardWorktree 时，才把工作副本标脏；默认保留现场。
  shared.markDirtyWorktree = (taskId) => {
    shared.centerDispatcher?.markDirty?.(taskId);
  };
  // 派活执行、双派、群消息与命令这一块在 server/run-commands.mjs。
  shared.runCommands = createRunCommands(shared);

  /** 往任务中心那几件任务上记一条：出新版开始了、出好了、没出成。任务中心没起来就不记。 */
  function noteTasks(taskIds, text) {
    let center;
    try {
      const reflect = ctx['reflect'];
      center =
        isRecord(reflect) && typeof reflect['get'] === 'function'
          ? reflect['get'](TASK_CENTER_SERVICE)
          : ctx[TASK_CENTER_SERVICE];
    } catch {
      return;
    }
    if (!isRecord(center) || typeof center['note'] !== 'function') return;
    for (const taskId of taskIds) {
      try {
        center['note']({ role: 'dispatcher' }, { taskId, kind: 'self_release', text });
      } catch {
        // 任务删掉了、存不上：出新版照样出，只是任务上少一条记录。
      }
    }
  }

  /** 任务中心服务：热重载后取到的是新登记的那份，没起来就是 null。 */
  function centerOf() {
    try {
      const reflect = ctx['reflect'];
      const center =
        isRecord(reflect) && typeof reflect['get'] === 'function'
          ? reflect['get'](TASK_CENTER_SERVICE)
          : ctx[TASK_CENTER_SERVICE];
      return isRecord(center) ? center : null;
    } catch {
      return null;
    }
  }

  /**
   * 派活命令里写了改哪些文件就照写；只读件保持空。
   * 明确写了个空范围的非只读件不再记成 ['*']（任务中心的 within 把 * 当整仓，等于没核），
   * 交调用方按「缺改哪些文件（只读的活写 readOnly）」拒绝。
   * 老调用压根没带这个字段的还按整仓办，免得老派法全被挡下。
   */
  function centerWriteScope(record, readOnly) {
    if (readOnly) return [];
    if (!Array.isArray(record['writeScope'])) return ['*'];
    return record['writeScope'].filter((item) => typeof item === 'string' && item !== '');
  }

  /** 任务中心里同编号的那件；没有就是 null。 */
  function centerTaskOf(center, taskId) {
    try {
      const current = typeof center['view'] === 'function' ? center['view']() : null;
      const tasks = Array.isArray(current?.tasks) ? current.tasks : [];
      return tasks.find((item) => isRecord(item) && item['id'] === taskId) ?? null;
    } catch {
      return null;
    }
  }

  const settings = ctx['settings:service'];
  shared.settings = settings;
  // 每次用时再取：注册表插件热重载后拿到的是新登记的那份。
  const registry = () => ctx[MEMBER_REGISTRY_SERVICE] ?? null;
  // 成员叫法要读注册表：注册表这块还留在本体，经 shared 取。
  shared.registry = registry;

  // 风是常驻成员：装好就登记，建群时就勾得到；派活时再按群换成管家或风自己的模型。
  const startupRegistry = registry();
  if (startupRegistry !== null) {
    registerFengMember(startupRegistry, () => ({
      env: {
        ...fengModelEnv(shared.planStart.fengModelLaunch('feng')),
        ...shared.planStart.fengMemoryEnv(),
      },
    }));
  }
  // 定时任务插件到点经这个口子派活；宿主可以换一份实现（测试和离线补写用）。
  const scheduledDispatchTask =
    typeof resources?.dispatchTask === 'function' ? resources.dispatchTask : null;
  let lastReadOnlySnapshot = '';
  const queuedTaskTitles = new Map();
  let readOnlyStartedAt = null;
  let readOnlyDetails = [];
  const seenReadOnlyCards = new Set();

  // 会话登记、任务中心镜像、成员健康、关机、中心提交跟踪几块还经 shared.emitState 发状态：
  // 状态发射拆到 server/state-emit.mjs 以后照旧挂一份在 shared 上，等它们改成经 shared.stateEmit 取再撤。
  shared.emitState = shared.stateEmit.emitState;
  // 中心提交跟踪那块要按空位再派一轮：tickCenter 在 server/state-emit.mjs，经 shared 取。
  shared.tickCenter = shared.stateEmit.tickCenter;

  function durationText(startedAt, now = Date.now()) {
    if (startedAt === null) return '不到 1 分钟';
    const durationMs = Math.max(0, now - startedAt);
    // 数字两侧留半角空格：恢复提示模板里的「只读了」紧贴本函数返回值。
    return durationMs < 60_000
      ? '不到 1 分钟'
      : ` ${Math.max(1, Math.floor(durationMs / 60_000))} 分钟`;
  }

  function fileFor(value, memberId) {
    if (isRecord(value)) {
      return str(value[memberId]);
    }
    if (typeof value === 'string' && value !== '') {
      return value.replaceAll('{memberId}', memberId).replaceAll('*', memberId);
    }
    return '';
  }

  /** 单次覆盖只交给注册表判断；不支持的成员照样启动，但参数一个都不加。 */
  function launchOverridesFor(config, memberId) {
    const requests = {};
    const model = str(config.model);
    const effort = str(config.effort);
    if (model !== '') {
      requests.model = model;
    }
    if (effort !== '') {
      requests.effort = effort;
    }
    if (Object.keys(requests).length === 0) {
      return {};
    }
    const resolved = registry()?.resolveLaunchWithOverrides(memberId, requests) ?? {};
    if (resolved.unsupported) {
      shared.notices.emitNotice('model_override', resolved.message);
      return {};
    }
    const configOverrides = isRecord(resolved['configOverrides'])
      ? resolved['configOverrides']
      : {};
    if (Object.keys(configOverrides).length > 0) {
      return { configOverrides: { ...configOverrides } };
    }
    return requests;
  }

  /** 出方案稿的会话只出方案不动手：成员登记了出稿模式就切过去，没登记的照常起（话里也写明只出方案）。 */
  function withDraftMode(overrides, config, memberId) {
    if (config.draft !== true) return overrides;
    const mode = registry()?.get?.(memberId)?.draftMode;
    if (typeof mode !== 'string' || mode === '') return overrides;
    const configOverrides = isRecord(overrides['configOverrides'])
      ? overrides['configOverrides']
      : {};
    return { ...overrides, configOverrides: { ...configOverrides, mode } };
  }

  function emitTaskBoard(op, payload) {
    ctx.emit(TASK_BOARD_COMMAND_EVENT, { ...payload, op });
  }

  function emitAcp(op, payload) {
    ctx.emit(ACP_COMMAND_EVENT, {
      ...payload,
      type: ACP_COMMAND_EVENT,
      [PLUGIN_TARGET_FIELD]: ACP_DRIVER_PLUGIN_ID,
      op,
    });
  }

  /** 把请求原样交给派活规则算方案；算不出来返回 null，由调用方回退到旧行为并提示。 */

  // 任务中心：有能领的活、成员有空位就替它领一件起会话，说完交上去等调度验收。
  // 上次风在出新版时被关掉的，接上来标成没出成，「关于与更新」里能再出一次。
  if (pluginDataDir !== '' && typeof ctx?.fs === 'function') void selfRelease.restore();
  shared.centerDispatcher = wireCenterDispatcher({
    ctx,
    resources,
    startAndPrompt: shared.planStart.startAndPrompt,
    emitAcp,
    emitWorktree: shared.worktrees.emitWorktree,
    promptCheckpoint: shared.worktrees.promptCheckpoint,
    // 改动并回去了：并回的是 Feng 的源码就排队出新版。
    onMerged: (task, repo) => {
      selfRelease.request(repo, task.id).catch((error) => {
        shared.notices.emitNotice(
          'self_release_failed',
          `新版没排上：${error instanceof Error ? error.message : String(error)}`,
        );
      });
    },
    // 队列见底：走本体这份带任务中心镜像的通知块，发给最近派过活的那段对话。
    notifyQueueLow: (text) => shared.notices.notifyQueueLow(text),
    dispatchRulesService: shared.planStart.dispatchRulesService,
    runningCountsByMember: shared.membersHealth.runningCountsByMember,
    limitOf: shared.planStart.limitOf,
    duty: shared.planStart.centerDuty,
    resting: (memberId) => shared.planStart.restingUntil(memberId) !== null,
    labelOf: shared.membersHealth.memberLabel,
    // 任务中心也认额度窗口：quotaView 现算 exhausted，重置时刻一到自动放行。
    quotaView,
    currentAccount: (memberId) => currentAccount(memberId, process.env),
    // 成员最后一句报额度用完挂的冷却：恢复前点名给它的件留在队里，界面和回执读到的原因同一份。
    memberCooldownIds: () => memberCooldownIds(state),
    memberCooldownOf: (memberId) => memberCooldownOf(state, memberId),
    paused: () => state.paused,
    // 没派成的件和原因进派活状态；emitState 按 dispatcher.skipped() 报最新的 50 条。
    recordSkipped: (entry) => {
      state.skipped.unshift({ ...entry });
      if (state.skipped.length > SKIPPED_STATE_LIMIT) state.skipped.length = SKIPPED_STATE_LIMIT;
      shared.stateEmit.emitState();
    },
    log: (message) =>
      ctx.emit('plugin/log', { type: 'plugin/log', pluginId: 'dispatch', level: 'info', message }),
  });
  // 启动时认领回来的活会话（或正在问活的会话）：调度器接好了，补记进它的会话表，
  // 免得第一拍任务中心状态帧进来时被 requeueOrphans 误当孤儿放回队里、甚至标脏工作副本。
  const startupCenter = centerOf();
  if (startupCenter !== null) {
    for (const entry of shared.sessions.entries()) {
      if (!shared.sessions.entryAliveNow(entry)) continue;
      const taskId = str(entry['taskId']);
      const sessionId = str(entry['sessionId']);
      const memberId = str(entry['memberId']);
      if (taskId === '' || sessionId === '' || memberId === '') continue;
      const task = centerTaskOf(startupCenter, taskId);
      if (
        task !== null &&
        str(task['status']) === 'claimed' &&
        str(task['claim']?.['sessionId']) === sessionId
      ) {
        shared.sessions.rememberCenterSession(task, sessionId, taskId, memberId, true);
      }
    }
  }
  // 启动时排队的重派：调度器接好了，补记会话表，再按待派队列起会话。
  for (const [
    queuedTaskId,
    { nextTask, sessionId, memberId },
  ] of shared.sessions.takeStartupRedispatch()) {
    shared.sessions.rememberCenterSession(nextTask, sessionId, queuedTaskId, memberId);
  }
  for (const memberId of new Set(
    [...state.deferredDispatches.values()].map((item) => item.config.memberId),
  )) {
    void shared.planStart.drainDeferred(memberId);
  }
  const runCenter = (job) => {
    if (shared.shutdownOrphans.isStoppingForShutdown()) return;
    void Promise.resolve()
      .then(job)
      .catch((error) => {
        shared.notices.emitNotice(
          'task_center',
          `任务中心派活出错：${error instanceof Error ? error.message : String(error)}`,
        );
      });
  };
  // 中心提交跟踪那块要按空位再派一轮：runCenter 还留在本体，经 shared 取。
  shared.runCenter = runCenter;
  /**
   * 静默会话探测的按需定时器：没有周期轮询——只有还有会话在跑（或还有派活镜像）时才挂一个单次定时器，
   * 到点探一次没人判过的会话、对一次账、续一次镜像租，再挂下一次；会话全结束就清掉，空闲时零 setInterval。
   * 派活本身不等这个定时器：任务中心状态、会话起停、命令回执、交回收尾各推各的（见下面的接线）。
   */
  const SESSION_SCAN_EVERY_MS = 30_000;
  const sessionScan = { handle: null };
  function hasLiveSessions() {
    if (shared.centerMirror.size > 0) return true;
    if (state.runningSessions.some((item) => item.status !== 'closed')) return true;
    return shared.sessions.anyAlive();
  }
  function clearSessionScan() {
    if (sessionScan.handle === null) return;
    sessionScan.handle?.dispose?.();
    sessionScan.handle = null;
  }
  function armSessionScan() {
    if (shared.shutdownOrphans.isStoppingForShutdown() || !hasLiveSessions()) {
      clearSessionScan();
      return;
    }
    if (sessionScan.handle !== null) return;
    const run = () => {
      sessionScan.handle = null;
      if (shared.shutdownOrphans.isStoppingForShutdown()) return;
      shared.sessions.probeSilentSessions();
      shared.sessions.reconcileSessions();
      shared.mirror.syncCenterMirrors();
      armSessionScan();
    };
    const timer = resources?.timer;
    if (typeof timer?.setTimeout === 'function') {
      sessionScan.handle = timer.setTimeout(run, SESSION_SCAN_EVERY_MS) ?? null;
      return;
    }
    const id = globalThis.setTimeout(run, SESSION_SCAN_EVERY_MS);
    id?.unref?.();
    sessionScan.handle = { dispose: () => globalThis.clearTimeout(id) };
  }
  ctx.effect(() => {
    // 起来先查一次连接器入口：连接器插件排在前面起来时，第一次派活就带得上 Gemini。
    void shared.planStart.refreshGeminiEntry();
    const stopShutdownPrepare = ctx.on(
      SHUTDOWN_PREPARE_EVENT,
      shared.shutdownOrphans.beginShutdownPrepare,
    );
    liveShutdownPrepareHandlers.add(shared.shutdownOrphans.beginShutdownPrepare);
    const stopCommand = ctx.on(DISPATCH_COMMAND_EVENT, (payload) => {
      // 把这一条命令的处理结果交回去（ok / error）：哪件没派成、为什么，调用方和测试要看得出；
      // 出错照旧只发提示，不把拒绝抛给宿主。
      const running = shared.runCommands.handleCommand(payload);
      void running.catch((error) => {
        shared.notices.emitNotice(
          'tone_blocked',
          error instanceof Error ? error.message : String(error),
        );
        shared.stateEmit.emitState();
      });
      return running;
    });
    const stopSessionDeleted = ctx.on(GROUPS_SESSION_DELETED_EVENT, (payload) => {
      shared.sessions.forgetDeletedSession(payload);
    });
    // 退回文件要按会话的工作目录找工作副本：acp-driver 一发 session/env 就记一份。
    const stopSessionEnv = ctx.on(SESSION_ENV_EVENT, (payload) => {
      shared.worktrees.rememberSessionCwd(payload);
    });
    const stopReadOnlyExited = ctx.on(APPROVAL_READ_ONLY_EXITED_EVENT, (payload) => {
      const record = isRecord(payload) ? payload : {};
      const remaining = typeof record['remaining'] === 'number' ? record['remaining'] : 0;
      const duration = durationText(readOnlyStartedAt);
      const arrived = readOnlyDetails.length;
      // 数是 0 的那半句不写：先落时长，再按有数的分句补，计数为 0 的半句整句省去。
      let message = `已允许改文件，之前禁止了${duration}`;
      if (arrived > 0) {
        message += `。期间来了 ${arrived} 件事`;
      }
      if (remaining > 0) {
        message += `，还有 ${remaining} 条在等你批`;
      }
      message += '。';
      shared.notices.emitNotice('read_only', message, readOnlyDetails);
      readOnlyStartedAt = null;
      readOnlyDetails = [];
      seenReadOnlyCards.clear();
    });
    const stopApprovals = ctx.on(APPROVAL_STATE_EVENT, (payload) => {
      if (!state.readOnly || readOnlyStartedAt === null) return;
      const record = isRecord(payload) ? payload : {};
      const view = isRecord(record['state']) ? record['state'] : {};
      const queue = Array.isArray(view['queue']) ? view['queue'] : [];
      for (const item of queue) {
        if (!isRecord(item) || item['readOnly'] !== true) continue;
        const id = str(item['approvalId'], str(item['id']));
        if (id === '' || seenReadOnlyCards.has(id)) continue;
        seenReadOnlyCards.add(id);
        const command = str(item['command']).split(/\r?\n/)[0]?.trim() ?? '';
        readOnlyDetails.push(
          command === '' ? `待批：${str(item['taskId'], id)}` : command.slice(0, 160),
        );
      }
    });
    const stopReadOnly = ctx.on(ACP_READ_ONLY_EVENT, (payload) => {
      const record = isRecord(payload) ? payload : {};
      const enabled = record['enabled'] === true;
      const pending = record['pending'] === true;
      const stoppedMembers = Array.isArray(record['stoppedMembers'])
        ? record['stoppedMembers'].filter((member) => typeof member === 'string')
        : [];
      const snapshot = JSON.stringify([enabled, stoppedMembers]);
      const wasReadOnly = state.readOnly;
      if (enabled && !wasReadOnly) {
        readOnlyStartedAt = Date.now();
        readOnlyDetails = [];
        seenReadOnlyCards.clear();
      }
      setReadOnly(state, enabled);
      if (!enabled && wasReadOnly) readOnlyStartedAt = null;
      state.readOnlyPending = pending;
      state.readOnlyStoppedMembers = stoppedMembers;
      if (pending) {
        shared.notices.emitNotice('read_only', '已排队，恢复后生效');
      } else if (record['announce'] !== false && enabled && snapshot !== lastReadOnlySnapshot) {
        const stopped = stoppedMembers.join('、');
        shared.notices.emitNotice(
          'read_only',
          stopped === '' ? '已禁止改文件' : `已禁止改文件；这几个成员没法禁止，已停：${stopped}`,
        );
      }
      if (!pending && (record['announce'] !== false || !enabled)) {
        lastReadOnlySnapshot = snapshot;
      }
      const modeFailures = Array.isArray(record['modeFailures'])
        ? record['modeFailures'].filter((member) => typeof member === 'string')
        : [];
      if (!enabled && modeFailures.length > 0) {
        shared.notices.emitNotice(
          'read_only',
          `允许改文件后没能恢复原来的模式：${modeFailures.join('、')}`,
        );
      }
      shared.stateEmit.emitState();
    });
    const stopPause = ctx.on(ACP_PAUSE_EVENT, (payload) => {
      const record = isRecord(payload) ? payload : {};
      const wasPaused = state.paused;
      const nextPaused = record['paused'] === true;
      state.pauseStoppedRounds =
        typeof record['stoppedRounds'] === 'number'
          ? record['stoppedRounds']
          : state.pauseStoppedRounds;
      state.pauseBlockedPrompts =
        typeof record['blockedPrompts'] === 'number'
          ? record['blockedPrompts']
          : state.pauseBlockedPrompts;
      if (wasPaused && !nextPaused) {
        const stoppedMembers = Array.isArray(record['stoppedMembers'])
          ? record['stoppedMembers'].filter((member) => typeof member === 'string')
          : [];
        const details = Array.isArray(record['details'])
          ? record['details'].filter((item) => typeof item === 'string')
          : [];
        for (const taskId of state.queuedTasks) {
          details.push(`排队任务：${queuedTaskTitles.get(taskId) ?? '这件排队的活'}`);
        }
        const ended = endPause(state, Date.now(), { stoppedMembers, details });
        shared.notices.emitNotice('resumed', ended.message, ended.details);
      } else {
        state.paused = nextPaused;
        state.pauseStartedAt =
          typeof record['startedAt'] === 'number' ? record['startedAt'] : state.pauseStartedAt;
      }
      shared.stateEmit.emitState();
    });
    const stopAcpState = ctx.on(ACP_STATE_EVENT, (payload) => {
      const record = isRecord(payload) ? payload : {};
      const status = record['status'];
      const session = {
        sessionId: str(record['sessionId']),
        memberId: str(record['memberId'], 'fake-member'),
        status: status === 'closed' || status === 'idle' ? status : 'running',
      };
      const runningBefore = JSON.stringify(shared.membersHealth.runningCountsByMember());
      const stored = upsertRunningSession(state, session);
      // 收到回帧就记一笔：续租前要看这条会话真有动静（见 syncCenterMirrors）。
      if (isRecord(stored)) stored['lastFrameAt'] = Date.now();
      if (JSON.stringify(shared.membersHealth.runningCountsByMember()) !== runningBefore) {
        // 在跑数变了：让任务中心重发一次状态，右栏「在做 N」当场跟上，不靠定时轮询。
        emitTaskBoard('state', {});
      }
      if (session.status === 'running') shared.sessions.noteSessionAlive(session.sessionId);
      if (session.status === 'closed') {
        shared.sessions.noteSessionEnded(session.sessionId, payload);
        shared.sessions.settleStopWaiters(session.sessionId);
        void shared.planStart.drainDeferred(session.memberId);
        // 会话关闭即没有再做的一轮：还有派活镜像就按失败作废（完成的那件上面已删镜像，这里不重复动）。
        shared.centerFollowup.followCenterMirror(
          { sessionId: session.sessionId, title: '', body: '会话已关闭，没交回结果' },
          true,
        );
      }
      // ACP 回帧就是派活这一拍：按节流续一次镜像租，不再等 30 秒那班车。
      shared.mirror.syncCenterMirrorsOnFrame();
      if (session.status === 'running') {
        shared.centerDispatcher.onAlive(session.sessionId);
      } else {
        // 有会话停下或关了，空出位置：看看任务中心有没有能派的，补上了立刻跟派活方说一声。
        runCenter(async () => {
          const before = shared.notices.claimedSnapshot();
          await shared.stateEmit.tickCenter();
          shared.notices.notifySlotFilled(before);
        });
      }
      // 还有会话在跑才挂扫描定时器，全结束了当场清掉。
      armSessionScan();
      if (!state.paused) {
        shared.stateEmit.emitState();
      }
    });
    const stopGroups = ctx.on(GROUPS_STATE_EVENT, (payload) => {
      const record = isRecord(payload) ? payload : {};
      const view = isRecord(record['state']) ? record['state'] : {};
      if (!Array.isArray(view['groups'])) {
        return;
      }
      for (const group of view['groups']) {
        if (!isRecord(group) || str(group['id']) === '') {
          continue;
        }
        const roster = Array.isArray(group['roster'])
          ? group['roster']
          : Array.isArray(group['members'])
            ? group['members']
            : [];
        const seen = new Set();
        const merged = [];
        for (const member of [
          ...shared.runCommands.normalizeGroupMembers(roster),
          ...shared.runCommands.normalizeGroupMembers(view['availableMembers']),
        ]) {
          if (seen.has(member.id)) continue;
          seen.add(member.id);
          merged.push(member);
        }
        shared.groupRosters.set(str(group['id']), merged);
      }
    });
    const stopHealth = ctx.on(HEALTH_REPORT_EVENT, shared.membersHealth.applyHealthReport);
    const stopBoard = ctx.on(TASK_BOARD_STATE_EVENT, (payload) => {
      const record = isRecord(payload) ? payload : {};
      // 状态帧必须来自任务清单自身：别处的状态快照里也有 tasks，
      // 拿它当回帧会让派出去却没进任务清单的任务被当成已接收。
      if (str(record['pluginId']) !== 'task-board') {
        return;
      }
      const board = isRecord(record['state']) ? record['state'] : {};
      if (isRecord(board['center'])) {
        shared.sessions.handleHungEvents(board['center']);
        // 上级的 watch_decision（stop_session）：只有明确下令才受控停会话，其余一律保留现场。
        shared.sessions.handleWatchDecisions(board['center']);
        // 失联、卡住、放回队里：同任务编号的会话当场标关、名额空出。
        closeReleasedSessions(board['center']);
        // 失联、卡住、没进展、疑似卡死：事件一出现就推给派活方，不等下一拍。
        shared.notices.notifyBoardEvents(board['center']);
        // 成员起不来、会话崩、换人：失败每多一条就推一条，派活方不用干等到交回。
        shared.notices.notifyMemberFailures(board['center']);
        // 每回收一次任务中心状态都对一次账：成员没关会话、任务已交回的登记在这里收口。
        shared.sessions.probeSilentSessions();
        shared.sessions.reconcileSessions();
        // 任务中心状态帧就是派活这一拍：跑一轮派活，进出停摆各补发一次状态。
        runCenter(async () => {
          await shared.centerDispatcher.onCenterChanged();
          shared.stateEmit.reportStall();
        });
        // 风重启后第一次拿到任务中心状态：把对不上会话的在做任务放回队里，只做一次。
        shared.shutdownOrphans.requeueOrphanedCenterTasksOnce();
      }
      const tasks = Array.isArray(board['tasks']) ? board['tasks'] : [];
      for (const task of tasks) {
        if (isRecord(task) && str(task['id']) !== '') {
          queuedTaskTitles.set(str(task['id']), str(task['title'], str(task['id'])));
        }
      }
      const queuedBefore = new Set(state.queuedTasks);
      setQueuedTasks(state, tasks);
      // 同一件重复派只留最新一条：按任务编号去重，队列顺序保持第一次出现的先后。
      state.queuedTasks = [...new Set(state.queuedTasks)];
      // 任务中心里已通过、作废、放回队里的活不再排着等派：按中心的在册状态撤掉待派记录。
      const centerTasks = Array.isArray(board['center']?.tasks) ? board['center'].tasks : [];
      for (const [taskId] of [...state.deferredDispatches]) {
        const row = centerTasks.find((item) => isRecord(item) && str(item['id']) === taskId);
        const status = str(row?.['status']);
        if (status === '' || (!DONE_STATUSES.has(status) && !RELEASED.has(status))) continue;
        state.deferredDispatches.delete(taskId);
        for (const record of state.dispatchRecords) {
          if (record.taskId === taskId) record.queued = false;
        }
      }
      // 队列里来了新活：被挡下的派活（名额满、Magpie 连不上）马上再试一次，不等 Magpie 那支 60 秒补派定时器。
      if (
        state.deferredDispatches.size > 0 &&
        tasks.some(
          (task) =>
            isRecord(task) && str(task['status']) === 'open' && !queuedBefore.has(str(task['id'])),
        )
      ) {
        for (const memberId of new Set(
          [...state.deferredDispatches.values()].map((item) => item.config.memberId),
        )) {
          void shared.planStart.drainDeferred(memberId);
        }
      }
      // 任务中心里已经通过、作废或放回队里的活：不再留着等派，排队记录也撤掉。
      const boardTasks = new Map(
        tasks
          .filter((task) => isRecord(task) && str(task['id']) !== '')
          .map((task) => [str(task['id']), task]),
      );
      for (const taskId of [...state.deferredDispatches.keys()]) {
        const status = boardTasks.get(taskId)?.['status'];
        if (typeof status !== 'string' || (!DONE_STATUSES.has(status) && !RELEASED.has(status))) {
          continue;
        }
        state.deferredDispatches.delete(taskId);
        for (const record of state.dispatchRecords) {
          if (record.taskId === taskId) record.queued = false;
        }
      }
      // 直派会话（dispatch_task 起的）在任务离手后要让出成员名额：会话交回一轮以后进程还活着，
      // 在跑表里一直记着 running，名额满了以后同一成员的新活只能排着没人取（t2105 卡成这样）。
      // 先关会话、再按空位补派，别让名额被一条用不上的会话占着。
      // 离没离手照任务中心内存里的真状态判，不传这一帧里的旧队列 tasks：交回待验收时旧队列还写着 queued，
      // 会话就永远不让位（12-11 t2116 交回待验收后再派，90 秒没建会话）。
      for (const item of shared.runCommands.releaseFinishedDirectSessions?.() ?? []) {
        shared.emitAcp('close', { sessionId: item.sessionId, memberId: item.memberId });
        shared.sessions.forgetSessionAlive(item.sessionId);
        shared.sessions.forgetSession(item.sessionId);
        shared.ctx.emit('plugin/log', {
          type: 'plugin/log',
          pluginId: PLUGIN_ID,
          level: 'info',
          message: `${item.taskId} 已离手，关掉会话 ${item.sessionId} 让出 ${item.memberId} 的名额`,
        });
        void shared.planStart.drainDeferred(item.memberId);
      }
      shared.stateEmit.emitState();
      for (const [taskId, config] of [...state.pendingDispatches]) {
        const task = tasks.find((item) => isRecord(item) && item['id'] === taskId);
        if (!isRecord(task) || task['status'] !== 'queued' || config['waitingDecision'] === true) {
          continue;
        }
        state.pendingDispatches.delete(taskId);
        if (!state.paused) {
          void shared.planStart.tryDispatch(config, `【任务卡】${config.title}\n${config.text}`);
        }
      }
    });
    const stopWorktrees = ctx.on(WORKTREES_STATE_EVENT, (payload) => {
      const record = isRecord(payload) ? payload : {};
      const view = isRecord(record['state']) ? record['state'] : {};
      if (
        str(view['op']) !== 'diff' ||
        (Array.isArray(view['errors']) && view['errors'].length > 0)
      ) {
        return;
      }
      const merge = isRecord(view['merge']) ? view['merge'] : null;
      if (merge === null) {
        return;
      }
      const childTaskId = str(merge['taskId']);
      let plan = null;
      for (const candidate of state.dualPlans.values()) {
        if (candidate['childTaskIds'].includes(childTaskId)) {
          plan = candidate;
          break;
        }
      }
      if (plan === null || plan['decisionId'] === '') {
        return;
      }
      plan['diffs'].set(childTaskId, {
        stat: str(merge['stat']),
        files: Array.isArray(merge['files'])
          ? merge['files'].filter((item) => typeof item === 'string')
          : [],
      });
      if (plan['diffs'].size !== plan['memberIds'].length) {
        return;
      }
      // 两份都交回：摘要写回任务中心父件（propose 已经让它挂着「等拍板」），
      // 右栏撤了旧表也看得见这件在等选哪份。
      const center = centerOf();
      if (center !== null && typeof center['edit'] === 'function') {
        const summaries = plan['memberIds'].map((memberId, index) => {
          const diff = plan['diffs'].get(plan['childTaskIds'][index]);
          return `${shared.membersHealth.memberLabel(memberId)}：${str(diff?.['stat'], '没有改动摘要')}`;
        });
        center['edit'](shared.SCHEDULER_ACTOR, {
          taskId: plan['taskId'],
          note: '两套方案都交回了，等用户拍板',
          changes: {
            notes: `双方案两套都交回，等主助手拍板：\n${summaries.join('\n')}`,
          },
        });
      }
      const options = buildDualPlanOptions({
        memberIds: plan['memberIds'],
        diffs: Object.fromEntries(
          plan['childTaskIds'].map((id, index) => [
            plan['memberIds'][index],
            plan['diffs'].get(id),
          ]),
        ),
        labelOf: shared.membersHealth.memberLabel,
      });
      emitTaskBoard('decision', {
        taskId: plan['taskId'],
        decisionId: plan['decisionId'],
        options,
      });
      shared.notices.emitNotice('plan_merged', '双方案并排放好，等用户选一份');
      shared.stateEmit.emitState();
    });
    const stopHandoff = ctx.on(TASK_BOARD_HANDOFF_EVENT, (payload) => {
      const event = isRecord(payload) ? payload : {};
      const taskId = str(event['taskId']);
      const config = state.pendingHandoffs.get(taskId);
      if (config === undefined) {
        return;
      }
      state.pendingHandoffs.delete(taskId);
      const memberId = str(event['memberId'], config.memberId);
      const recap = str(event['recap']);
      // S28：接手提示先落进会话（在成员回话之前），界面照它画提示和提要；
      // 提要原文只有这里和任务清单有，不让界面自己再编一份摘要。
      ctx.emit(GROUPS_COMMAND_EVENT, {
        op: 'handoff',
        sessionId: config.sessionId,
        memberId,
        text: recap,
        taskTitle: str(event['taskTitle'], config.title),
        detail: {
          taskId,
          taskTitle: str(event['taskTitle'], config.title),
          previousMemberId: str(event['previousMemberId']),
          previousSessionId: str(event['previousSessionId']),
          recap,
        },
        at: Date.now(),
      });
      // 起不来当场记失败、把任务放回队里：这条路上没人接这个错，不许它变成未处理的拒绝。
      void shared.planStart
        .startAndPrompt({ ...config, memberId }, `${recap}\n请接着做：${config.title}`)
        .catch((error) => {
          shared.planStart.failMemberStart({ ...config, memberId }, memberId, error);
        });
    });

    // 成员会话没起来：先按失败收口（标已关、记派活失败、中心那件放回队里），
    // 下面那条 attention 处理再看时镜像已经删了，不会把同一件事当会话中断再作废一遍。
    const stopAcpStartFailed = ctx.on(MEMBER_ATTENTION_EVENT, (payload) => {
      shared.centerFollowup.handleAcpStartFailed(payload);
    });

    const stopMemberUpdate = ctx.on('member/update', (payload) => {
      shared.membersHealth.rememberQuotaEvent(shared.membersHealth.quotaEventFields(payload) ?? {});
      shared.centerDispatcher.onUpdate(payload);
    });
    const stopMemberQuota = ctx.on('member/quota', (payload) => {
      shared.membersHealth.rememberQuotaEvent(shared.membersHealth.quotaEventFields(payload) ?? {});
    });
    const stopMemberAttention = ctx.on('member/attention', (payload) => {
      const attention = isRecord(payload) ? payload : {};
      const attentionSessionId = str(attention['sessionId']);
      if (attentionSessionId !== '' && str(attention['reason']) !== 'completed') {
        const text =
          [str(attention['title']), str(attention['body'])]
            .filter((item) => item !== '')
            .join('：') || str(attention['reason']);
        if (text !== '') shared.sessions.noteSessionError(attentionSessionId, text);
      }
      shared.centerFollowup.followCenterMirror(payload);
      runCenter(() => shared.centerDispatcher.onAttention(payload));
    });

    return () => {
      stopShutdownPrepare?.();
      // 关掉再打开时 Magpie 可能已经起停过：探活结果不带着走，下次派活重新探。
      resetMagpieProbe();
      liveShutdownPrepareHandlers.delete(shared.shutdownOrphans.beginShutdownPrepare);
      // 发话前打点的回帧监听还在等的、会话工作目录表，卸载时一并收掉。
      shared.worktrees.dispose();
      stopMemberUpdate?.();
      stopMemberQuota?.();
      stopMemberAttention?.();
      stopAcpStartFailed?.();
      stopCommand?.();
      stopSessionDeleted?.();
      stopSessionEnv?.();
      stopReadOnlyExited?.();
      stopApprovals?.();
      stopReadOnly?.();
      stopPause?.();
      stopAcpState?.();
      stopGroups?.();
      stopHealth?.();
      stopBoard?.();
      stopWorktrees?.();
      stopHandoff?.();
      // 派活到点核对的定时器先撤：卸载后再到点会拿新插件（或空）的状态判，误报「派出去没起来」。
      shared.runCommands.dispose?.();
      // 等停下的定时器和等它的人、问活的定时器一并收掉：插件关了不再占着会话，也不留悬着的 Promise。
      shared.sessions.dispose();
      clearSessionScan();
      stopService?.();
      // 体检额度重置和 Magpie 连不上挡下的补派定时器卸载前先收，别让它们在收尾途中又派活。
      shared.membersHealth.disposeQuotaReset?.();
      shared.membersHealth.dispose();
    };
  }, 'dispatch:events');

  // 对外提供主会话用的任务中心 MCP 配置；端口、令牌、脚本路径都留在本插件里。
  const stopService =
    isRecord(resources) && typeof resources.provide === 'function'
      ? resources.provide('service', {
          schedulerMcpServers(payload) {
            return shared.planStart.mcpServersFor({
              ...(isRecord(payload) ? payload : {}),
              mcpRole: 'scheduler',
            });
          },
          /**
           * 体检问管家用的模型连没连上：走本机 Magpie 时报地址并探活（up 是连没连上），
           * 管家改用自建模型服务时回 magpie: false，由体检去模型服务插件测那条服务。
           * 判断「走不走 Magpie」照 members-health.mjs 给风成员判活的那一套：地址、模型选用两边比对。
           */
          async probeButlerModel() {
            const address = await shared.membersHealth.magpieAddressFor(FENG_MEMBER_ID, {
              groupId: BUTLER_GROUP_ID,
            });
            if (address === '') return { magpie: false };
            const probe =
              typeof shared.resources?.magpieProbe === 'function'
                ? shared.resources.magpieProbe
                : probeMagpie;
            let up;
            try {
              up = (await probe(address)) === true;
            } catch {
              up = false;
            }
            return { magpie: true, address, up };
          },
          /** 任务中心右栏逐成员名额（只读）：随取随算，插件卸载时随服务一起撤掉。 */
          memberCapacity() {
            return shared.membersHealth.memberCapacity();
          },
          /** 定时任务插件问：派活整体暂停了吗？暂停时到点的活留到恢复后再补。 */
          paused() {
            return state.paused;
          },
          /**
           * 右栏「停下」：任务中心按任务编号停会话，等停完（或超时）拿到回执，
           * 找不到会话时只把任务放回排队，并在回执和通知里写清。
           */
          async stopTask(payload) {
            return await shared.runCommands.stopTaskCommand(isRecord(payload) ? payload : {});
          },
          /**
           * 定时任务插件到点派活用：走派活的正常路子派一件，先按成员忙闲和额度挡一次。
           * 挡下时回 { ok: false, reason }，由它自己排下一次、只提醒一次，这次不记运行时间。
           */
          async dispatchScheduled(payload) {
            const record = isRecord(payload) ? payload : {};
            // 定时条目带的目标会话透传给派活：按派活方会话记进镜像和派活记录，
            // 成员交回时现有 notifyRequester 就发回那个会话，任务中心照常留痕。
            const resultSessionId = str(record['resultSessionId']);
            const forwarded =
              resultSessionId === '' || str(record['requesterConversationId']) !== ''
                ? record
                : { ...record, requesterConversationId: resultSessionId };
            const memberId = str(forwarded['memberId'], DEFAULT_MEMBER_ID);
            if (shared.membersHealth.quotaBlocked(memberId)) {
              return { ok: false, reason: 'quota' };
            }
            if (shared.membersHealth.hasRunningSessionFor(memberId)) {
              return { ok: false, reason: 'busy' };
            }
            const runDispatch = scheduledDispatchTask ?? shared.runCommands.dispatchTask;
            await runDispatch(forwarded);
            return { ok: true };
          },
        })
      : null;

  shared.stateEmit.emitState();
  return undefined;
}
