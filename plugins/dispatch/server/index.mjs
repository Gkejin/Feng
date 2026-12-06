/** M9 派活插件：MCP 工具后端、口吻检查、决策门编排、暂停/只读开关与假成员交接。 */
import {
  ACP_DRIVER_PLUGIN_ID,
  BUTLER_GROUP_ID,
  EXTRA_SKILL_DIRS_ENV,
  FENG_MODEL_LAUNCH_SERVICE,
  GROUPS_SESSION_DELETED_EVENT,
  HEALTH_REPORT_EVENT,
  MEMBER_ATTENTION_EVENT,
  MEMORY_COMPOSE_SERVICE,
  MEMORY_MCP_DIR_NAME,
  MEMORY_SKILLS_DIR_NAME,
  PLUGIN_TARGET_FIELD,
  RELEASE_MANIFEST_NAME,
  SESSION_ENV_EVENT,
  USER_MCP_DIR_ENV,
  fengModelEnv,
  parseDispatchQuota,
  parseGroupsSessionDeletedEvent,
  restStatusAt,
} from '@feng/contracts';
import { killProcessTree, readProcessCreationTime } from '../../../packages/job-object/index.mjs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout, clearTimeout } from 'node:timers';
import { fileURLToPath } from 'node:url';
import {
  SESSION_PROBE_TIMEOUT_MS,
  SESSION_REGISTRY_FILE,
  beginPause,
  createDispatchState,
  endPause,
  parseSessionRegistry,
  reclaimLiveSessions,
  reconcileSessionRegistry,
  recordDecisionRejection,
  recordDispatchFailure,
  recordDispatchPlan,
  recordOperation,
  removeSessionRegistry,
  serializeSessionRegistry,
  sessionExitInfo,
  setMcpServers,
  setReadOnly,
  setQueuedTasks,
  setToneScript,
  sessionsToProbe,
  upsertRunningSession,
  upsertSessionRegistry,
  viewState,
} from '../state.mjs';
import { closeOrphanRunningSessions, isFinishedTaskStatus } from '../session-registry.mjs';
import { checkToneCard } from '../tone-check.mjs';
import { wireCenterDispatcher } from '../center-wiring.mjs';
import { classifyFailure } from '../center-dispatch.mjs';
import { currentAccount, currentAccountDisplay } from '../quota-account.mjs';
import { QUOTA_WINDOWS, createQuotaWindows } from '../quota-windows.mjs';
import { parseQuotaReset } from '../../../packages/contracts/dist/error-guidance.js';
import {
  MAGPIE_PROBE_CACHE_MS,
  magpieAddressIn,
  probeMagpie,
  resetMagpieProbe,
} from '../magpie-probe.mjs';
import {
  LOG_DIR as SELF_RELEASE_LOG_DIR,
  RELEASE_TIMEOUT_MS,
  RUNNER,
  STATE_FILE as SELF_RELEASE_STATE_FILE,
  createSelfRelease,
  isFengSourceManifest,
  logFileName,
} from '../self-release.mjs';
import {
  concurrencyLimit,
  concurrencyBlockedMessage,
  concurrencyMessage,
  countRunningSessions,
  buildDualPlanOptions,
  restBlockedMessage,
  restMessage,
} from '../concurrency.mjs';
import { FENG_LABEL, FENG_MEMBER_ID, registerFengMember } from '../../member-feng/register.mjs';
import { normalizeGroupMembers, resolveMentions } from '../../groups/mentions.mjs';
import { TASK_BOARD_HANDOFF_EVENT, validateDecision } from '../../task-board/state.mjs';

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
const ACP_COMMAND_EVENT = 'acp/command';
const ACP_STATE_EVENT = 'acp/state';
const ACP_PAUSE_EVENT = 'acp/pause';
const ACP_READ_ONLY_EVENT = 'acp/read-only';
const APPROVAL_READ_ONLY_EXITED_EVENT = 'approvals/read-only-exited';
const APPROVAL_STATE_EVENT = 'approvals/state';
const WORKTREES_COMMAND_EVENT = 'worktrees/command';
const WORKTREES_STATE_EVENT = 'worktrees/state';
/** 发话前打点后等多久回帧：没等到就收掉监听，不算失败也不挡活。 */
const CHECKPOINT_WATCH_TIMEOUT_MS = 30_000;
/** 退回文件时等工作副本回帧：找恢复点、预览都算快的；撤回要等人批审批卡，等得久些。 */
const RESTORE_FIND_TIMEOUT_MS = 30_000;
const RESTORE_UNDO_TIMEOUT_MS = 600_000;
/** 会话工作目录表只留最近这么多条：只看在场的对话，攒着不清理会一直涨。 */
const SESSION_CWD_LIMIT = 500;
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
const WORKTREES_STORE_SERVICE = 'worktrees:store';
const DISPATCH_RULES_SERVICE = 'dispatch-rules:service';
/** Magpie 探活失败时记的那一句：只在状态变了时记一次，不每轮刷屏。 */
const MAGPIE_DOWN_NOTICE = 'Magpie 连不上，风成员先不派';
/** 成员注册表经服务取，不直接 import 注册表插件的文件；清单 requires 写了它，装载器先装注册表。 */
const MEMBER_REGISTRY_SERVICE = 'member-registry:registry';
/**
 * 成员会不会自己读项目规则文件（AGENTS.md）：风、Claude Code、Codex、Antigravity 开会话时自己带；
 * Marvis 不会，派活卡要在开头提醒它先读仓库根的那份。
 */
/** 当前实例的额度窗口；状态接口经 quotaView 读到它，插件关掉时清空。 */
let activeQuotaStore = null;

/** 给状态接口看的两档额度：每档带 exhausted，账号行带打码显示名和换号疑点。 */
export function quotaView(now = Date.now()) {
  return activeQuotaStore === null ? {} : activeQuotaStore.view(now);
}

export const MEMBERS_READ_PROJECT_RULES = {
  feng: true,
  claude: true,
  codex: true,
  antigravity: true,
  marvis: false,
};

/**
 * 拼卡片正文：不会自己读项目规则的成员（Marvis），仓库根有 AGENTS.md 时在卡开头加一句提醒。
 * 风、Claude Code、Codex、Antigravity 自己会读，不加；卡里已经写过 AGENTS.md 的不重复加。
 * exists(path) 由调用方注入：插件里走 ctx.fs，测试里换成假的。
 */
export async function withProjectRulesCard(prompt, memberId, cwd, exists) {
  if (MEMBERS_READ_PROJECT_RULES[memberId] !== false) return prompt;
  if (typeof cwd !== 'string' || cwd === '') return prompt;
  if (prompt.includes('AGENTS.md')) return prompt;
  let hit;
  try {
    hit = (await exists(join(cwd, 'AGENTS.md'))) === true;
  } catch {
    return prompt;
  }
  return hit ? `动手前先读 ${cwd}/AGENTS.md，照里面的规矩做\n${prompt}` : prompt;
}

/** .git/index.lock 的修改时间超过这么久，才算死掉的 git 留下的死锁。 */
const STALE_INDEX_LOCK_MINUTES = 2;
const STALE_INDEX_LOCK_MS = STALE_INDEX_LOCK_MINUTES * 60 * 1000;

/**
 * .git/index.lock 该不该清：没有任何 git 进程在跑，锁文件修改时间又超过 2 分钟，就是死掉的 git 留下的死锁，
 * 清掉再提交；有 git 进程在跑说明有人在正常提交，只能等。
 * gitProcessCount：本机在跑的 git 进程数；lockMtimeMs：锁文件修改时间；nowMs：现在（都是毫秒）。
 * 数不清有没有 git 进程时（传 undefined 或非数字）当作还在跑，不清锁。
 */
export function shouldRecycleIndexLock({ gitProcessCount, lockMtimeMs, nowMs }) {
  if (!Number.isFinite(gitProcessCount) || gitProcessCount > 0) return false;
  if (!Number.isFinite(lockMtimeMs) || !Number.isFinite(nowMs)) return false;
  return nowMs - lockMtimeMs > STALE_INDEX_LOCK_MS;
}

/**
 * 清死锁那条命令：把 .git/index.lock 送回收站，不用 rm / del / Remove-Item 直接删。
 * 只给成员照着跑，风自己不执行；跑之前先按 shouldRecycleIndexLock 判定确实是死锁。
 */
export function recycleIndexLockCommand(lockPath = '.git/index.lock') {
  return `Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile((Resolve-Path '${lockPath}').Path,'OnlyErrorDialogs','SendToRecycleBin')`;
}

/**
 * 拼卡首规矩（口径照派满风 cardOf，对照表见 docs/诊断/内置派活收编派满风缺口.md「卡开头加的规矩」行）：
 * 所有成员的卡开头都加统一规矩：交回第一行写「状态：做完」或「状态：没做完：原因」、做完写提交号；
 * 有写范围（task.writeScope 非空且 task.readOnly 不是 true）的再加提交规矩——只用
 * git commit -m "<说明>" -- <文件> 提交、不 git add；碰到 .git/index.lock 被占，先看有没有 git 进程在跑，
 * 没有 git 进程且锁文件修改时间超过 2 分钟（死掉的 git 留下的死锁）就把锁送回收站再提交，
 * 有 git 进程在跑才照旧每 15 秒重试、最多等 10 分钟、不删锁；
 * 不启动、不操作浏览器；删文件一律送回收站（附 Windows 自带 FileSystem + SendToRecycleBin 的写法，
 * 不写本机脚本路径），只有测试代码自己建的临时目录由测试收尾时自己删；单测只跑改动碰到的文件，
 * 不跑整个 tests/unit，不跑全量端到端。
 * 只读件（writeScope 空或 readOnly）不加提交那句；Marvis 另加「先读 AGENTS.md」（现有那句）。
 * task：{ cwd?, exists?, writeScope?, readOnly? }；cwd/exists 给 Marvis 那句用，缺了就不加。
 */
export async function cardWithRules(memberId, card, task) {
  const readOnly =
    task?.readOnly === true || (Array.isArray(task?.writeScope) && task.writeScope.length === 0);
  const head = ['交回第一行写「状态：做完」或「状态：没做完：原因」，做完写提交号。'];
  if (!readOnly) {
    head.push(
      `只用 git commit -m "<说明>" -- <文件> 提交、不 git add；碰到 .git/index.lock 被占，先看有没有 git 进程在跑（tasklist | findstr /i git）：没有 git 进程、锁文件修改时间又超过 ${STALE_INDEX_LOCK_MINUTES} 分钟，就是死掉的 git 留下的死锁，先把锁送回收站再照原样提交（${recycleIndexLockCommand()}）；有 git 进程在跑才照旧每 15 秒重试一次、最多等 10 分钟，不删锁。`,
    );
  }
  head.push('不启动、不操作浏览器（Chrome、Edge），浏览器没开就在交回写卡住。');
  head.push(
    "删文件一律送回收站，不用 rm、del、Remove-Item、rimraf；只有测试代码自己建的临时目录由测试收尾时自己删。送法：PowerShell 先 Add-Type -AssemblyName Microsoft.VisualBasic，再用 [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile('<路径>','OnlyErrorDialogs','SendToRecycleBin') 删文件、DeleteDirectory('<路径>','OnlyErrorDialogs','SendToRecycleBin') 删目录。",
  );
  head.push('单测只跑改动碰到的文件，不跑整个 tests/unit，不跑全量端到端。');
  let text = `${head.join('\n')}\n${card}`;
  if (typeof task?.cwd === 'string' && task.cwd !== '') {
    const exists = typeof task?.exists === 'function' ? task.exists : async () => false;
    text = await withProjectRulesCard(text, memberId, task.cwd, exists);
  }
  return text;
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value, fallback = '') {
  return typeof value === 'string' && value !== '' ? value : fallback;
}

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

export default async function apply(ctx, resources) {
  /** 派活跳过表只留最近 50 条，新的在前。 */
  const SKIPPED_STATE_LIMIT = 50;
  const state = createDispatchState();
  // 风改自己：改 Feng 源码的活并回去以后排队出新版（self-release.mjs），状态跟着派活状态发出去。
  const pluginDataDir =
    isRecord(resources) && typeof resources.dataDir === 'string' ? resources.dataDir : '';
  // 成员额度窗口按账号落在这个插件的数据目录；重启后照原样读回。
  const quotaStore = createQuotaWindows(pluginDataDir);
  activeQuotaStore = quotaStore;
  // 会话登记存插件数据目录（和出新版那份状态一样）：风重启后据此认领还活着的成员会话。
  const sessionRegistry = [];
  /** 成员报错（Marvis 那类）先按会话留一句，关会话时写进退出原因。 */
  const sessionErrors = new Map();
  const SCHEDULER_ACTOR = Object.freeze({ role: 'scheduler' });
  const DISPATCHER_ACTOR = Object.freeze({ role: 'dispatcher' });
  const centerMirror = new Map();
  /** 已经记过「派出后一帧都没有」的会话：同一会话只记一次日志。 */
  const noFrameRenewNotes = new Set();
  /** 同一件任务意外退出过几次、每次什么原因：第一次接着原会话重派，第二次标卡住等人看。 */
  const unexpectedExits = new Map();
  /** 任务收口或会话彻底关闭：把这件任务的意外退出账清掉，不再只加不删。 */
  function forgetUnexpectedExits(taskId) {
    const id = str(taskId);
    if (id !== '') unexpectedExits.delete(id);
  }
  /** 已经处理过的 hung 事件（任务号|发生时间）：任务中心每次回状态都会重放最近的事件。 */
  const handledHung = new Set();
  /** 因卡死被本程序结束的会话：随后那个关闭事件不再当成又一次意外退出。 */
  const suppressedExits = new Set();
  /** 中心调度器在下面才接好；启动时对账重派先排进待派队列，接好后再起会话。 */
  let centerDispatcher = null;
  /** 启动时重派的会话：调度器接好后补记它的会话表，免得被当成没会话的又放回队里。 */
  const startupRedispatchSessions = new Map();
  const registryPath = join(pluginDataDir, SESSION_REGISTRY_FILE);
  const registryFs = typeof ctx.fs === 'function' ? ctx.fs() : null;
  let registryWrites = Promise.resolve();
  function saveSessionRegistry() {
    if (
      registryFs === null ||
      (typeof registryFs.writeTextAtomic !== 'function' &&
        typeof registryFs.writeText !== 'function')
    ) {
      return Promise.resolve();
    }
    const text = serializeSessionRegistry(sessionRegistry);
    registryWrites = registryWrites.then(async () => {
      try {
        if (typeof registryFs.writeTextAtomic === 'function') {
          await registryFs.writeTextAtomic(registryPath, text);
        } else {
          await registryFs.writeText(registryPath, text);
        }
      } catch {
        // 登记写不进去不影响派活，只是重启后认不回来。
      }
    });
    return registryWrites;
  }
  /**
   * 会话判活：有 pid 的看进程；认不出 pid 的（Marvis 那类）问成员插件，等不到回话就按失联收口。
   * 问活只问自己会回答的成员：其余成员的会话由 acp-driver 起进程、回 acp/state 帧，对不上就不用问。
   */
  const PROBE_ALIVE_MEMBERS = new Set(['marvis']);
  /** 本程序确认过还活着的会话：回帧说在跑、成员答「还在」都记这里。 */
  const memberAliveSessions = new Set();
  /** 问过成员、还没回话的会话：到点就按失联收口。 */
  const probeDeadlines = new Map();
  /** 问活的定时器：插件关掉时一起收掉。 */
  const probeTimers = new Set();
  /** 进程表可注入：单测塞假表，不真读进程、不真杀；生产走 job-object 的真 Windows 进程表。 */
  const processTable =
    isRecord(resources) && isRecord(resources['processTable'])
      ? resources['processTable']
      : undefined;
  /** 问成员等多久：默认 20 秒；单测经 resources 调小。 */
  const probeTimeoutMs = durationFromResources('sessionProbeTimeoutMs', SESSION_PROBE_TIMEOUT_MS);
  /** 右栏「停下」的软停等多久：这段时间没关会话就硬停。单测经 resources 调小。 */
  const stopSoftTimeoutMs = durationFromResources('stopSoftTimeoutMs', 5_000);
  /** 硬停再等多久：等不到关闭回帧就照实说明，不一直挂着。 */
  const stopHardTimeoutMs = durationFromResources('stopHardTimeoutMs', 5_000);
  /** 等会话停下的登记：会话编号 → 各个等它关闭的人，关闭帧一到一起结。 */
  const stopWaiters = new Map();
  /** 等停下的定时器：插件关掉时一起收掉。 */
  const stopWaiterTimers = new Set();
  /** 从 resources 取毫秒数：没给、不是有限数或负数就照默认。 */
  function durationFromResources(key, fallback) {
    const given = isRecord(resources) ? resources[key] : undefined;
    return typeof given === 'number' && Number.isFinite(given) && given >= 0 ? given : fallback;
  }
  /** pid 从派活命令里带；没带就从 pid 文件读（数字或 { pid/ grand }）。读不到记 0，改问成员插件判活。 */
  function readPidFromFile(pidFile) {
    if (pidFile === '' || registryFs === null || typeof registryFs.readText !== 'function') {
      return Promise.resolve(0);
    }
    return Promise.resolve(registryFs.readText(pidFile))
      .then((text) => {
        let parsed;
        try {
          parsed = JSON.parse(String(text));
        } catch {
          parsed = Number(String(text).trim());
        }
        const pid = Number(
          isRecord(parsed) ? (parsed['pid'] ?? parsed['grand'] ?? parsed['child']) : parsed,
        );
        return Number.isInteger(pid) && pid > 0 ? pid : 0;
      })
      .catch(() => 0);
  }
  /**
   * 会话起步：把这条会话连同进程创建时刻登记进登记表。
   * 命令里已经带着进程号（进程早起来了）就当场登记，不排到异步那一步——报卡死的事件可能紧跟着派活来，
   * 登记和结束不能靠先后碰运气；进程号只能等 pid 文件读出来的时候，读完再登记。
   */
  function noteSessionStarted(config) {
    if (!isRecord(config)) return;
    const sessionId = str(config['sessionId']);
    if (sessionId === '') return;
    // 同一个会话编号重派：上一次的问活结论不算数，按这次的回帧重新判。
    memberAliveSessions.delete(sessionId);
    probeDeadlines.delete(sessionId);
    const entry = {
      taskId: str(config['taskId']),
      memberId: str(config['memberId'], 'fake-member'),
      sessionId,
      startedAt: Date.now(),
    };
    // 一条登记连创建时刻一起落进内存登记。创建时刻只放内存（序列化不保留）：
    // 重启后认领的旧登记没这个字段，按老办法单进程结束。
    const remember = (pid) => {
      upsertSessionRegistry(sessionRegistry, { ...entry, pid });
      if (pid > 0) {
        // 记下进程创建时刻：卡死结束前据此认出编号被复用的进程，不误杀新人。
        const createdAt = processTable
          ? readProcessCreationTime(pid, processTable)
          : readProcessCreationTime(pid);
        const stored = sessionRegistry.find((row) => row.sessionId === sessionId);
        if (stored !== undefined && createdAt > 0) stored['createdAt'] = createdAt;
      }
      return saveSessionRegistry();
    };
    const directPid = Number(config['pid']);
    if (Number.isInteger(directPid) && directPid > 0) {
      void remember(directPid);
      return;
    }
    void readPidFromFile(
      fileFor(config['pidFile'], entry.memberId) ||
        (typeof config['pidFile'] === 'string' ? config['pidFile'] : ''),
    ).then(remember);
  }
  /** 退出原因是不是意外断：没登录、额度用完、起不来、被叫停照原来的失败计数走，不算。 */
  function isUnexpectedExit(reason) {
    // 没写原因的普通关闭不当成意外断：那种多半是会话正常收尾，照原来的登记清理走。
    if (reason === '' || reason === '会话进程退出') return false;
    return classifyFailure('', reason) === 'crashed';
  }

  /**
   * 意外断了又接着原会话：任务中心那件已经失联，先放回待领，再用同一个会话编号领回来。
   * 顺手记进调度器的会话表，免得下一拍被当成没会话跟着的又放回队里。
   */
  function redispatchInSameSession(center, task, sessionId, reason, reasons, markStuck) {
    const taskId = str(task['id']);
    const memberId = str(task['lastMemberId']) || str(task['claim']?.['memberId']);
    if (taskId === '' || memberId === '' || sessionId === '') return false;
    const reopened = center['reassign']?.(SCHEDULER_ACTOR, { taskId, memberId: '' });
    if (reopened?.ok !== true) return false;
    const claimed = center['claim']?.(DISPATCHER_ACTOR, { taskId, memberId, sessionId });
    if (claimed?.ok !== true) return false;
    const nextTask = isRecord(claimed['task']) ? claimed['task'] : {};
    if (markStuck) {
      center['stuck']?.(DISPATCHER_ACTOR, {
        taskId,
        reason: `两次意外退出：第 1 次：${reasons[0] ?? ''}；第 2 次：${reasons[1] ?? ''}`,
      });
      emitNotice(
        'dispatch_exit_stuck',
        `「${str(nextTask['title'], taskId)}」两次意外退出，标成卡住等人看`,
        [],
        taskId,
      );
      // 标了卡住这件就到头了：退出账跟着清掉，别在内存里一直攒着。
      forgetUnexpectedExits(taskId);
      return true;
    }
    const card = typeof center['card'] === 'function' ? center['card'](taskId) : '';
    const config = {
      taskId,
      sessionId,
      memberId,
      title: str(nextTask['title'], taskId),
      text: card,
    };
    const prompt = `【任务中心】会话意外中断（${reason}），接着原会话重做这一件：\n${card}`;
    if (centerDispatcher === null) {
      // 派活程序刚起、成员还没就绪：排进待派队列，接好后再起，不当场失败。
      startupRedispatchSessions.set(taskId, { nextTask, sessionId, memberId });
      state.deferredDispatches.set(taskId, { config, prompt });
    } else {
      rememberCenterSession(nextTask, sessionId, taskId, memberId);
      // 走普通派活那条路：成员还没就绪（不在岗、休息、额度、并发满了）就排进待派队列，等空出来再起。
      void tryDispatch(config, prompt);
    }
    emitNotice(
      'dispatch_exit_redispatch',
      `「${str(nextTask['title'], taskId)}」意外退出，接着原会话重派一次`,
      [],
      taskId,
    );
    return true;
  }

  /**
   * 把会话记进调度器会话表，免得下一拍被当成没会话跟着的又放回队里。
   * external：这条会话是派活按中心里已有的编号领下来起的，交回由派活这一侧写回中心，那边只续租、放登记。
   */
  function rememberCenterSession(nextTask, sessionId, taskId, memberId, external = false) {
    if (centerDispatcher === null) return;
    centerDispatcher.sessions.set(sessionId, {
      ...(external ? { external: true } : {}),
      taskId,
      memberId,
      model: str(nextTask['claim']?.['model']),
      worktreePath: str(nextTask['claim']?.['worktreePath']),
      targetBranch: str(nextTask['workspace']?.['targetBranch']),
      baseline: null,
      reply: '',
      round: null,
      version: Number(nextTask['version']) || 0,
      reviewAt: Number(nextTask['review']?.['at']) || 0,
      renewedAt: Date.now(),
      pausedAt: 0,
      waitingAt: 0,
      busy: true,
      seenRunning: false,
      settling: false,
    });
  }

  /** 进程退出报完中心后：意外断的第一次原会话重派、第二次标卡住；其余照原来的失败计数走。 */
  function handleUnexpectedExit(center, taskId, reason, sessionId, allowRedispatch) {
    if (!allowRedispatch || !isUnexpectedExit(reason)) return;
    let task;
    try {
      const current = typeof center['view'] === 'function' ? center['view']() : null;
      task = (Array.isArray(current?.tasks) ? current.tasks : []).find(
        (item) => isRecord(item) && item['id'] === taskId,
      );
    } catch {
      return;
    }
    if (task === undefined) return;
    const reasons = unexpectedExits.get(taskId) ?? [];
    reasons.push(reason);
    unexpectedExits.set(taskId, reasons);
    redispatchInSameSession(
      center,
      task,
      str(sessionId) || str(task['lastSessionId']),
      reason,
      reasons,
      reasons.length >= 2,
    );
  }

  /** 会话进程没交回就退了：当场报任务中心，还在做的标失联、放开文件；已交的中心不动作。 */
  function reportProcessExited(taskId, reason, tail, sessionId = '', allowRedispatch = true) {
    if (taskId === '') return false;
    const center = centerOf();
    if (center === null || typeof center['processExited'] !== 'function') return false;
    let current;
    try {
      current = typeof center['view'] === 'function' ? center['view']() : null;
    } catch {
      return false;
    }
    const tasks = Array.isArray(current?.tasks) ? current.tasks : [];
    if (
      !tasks.some((item) => isRecord(item) && item['id'] === taskId && item['status'] === 'claimed')
    ) {
      return false;
    }
    try {
      const result = center['processExited'](DISPATCHER_ACTOR, { taskId, reason, tail });
      if (result?.ok !== true) return false;
      if (sessionId !== '') {
        const mirror = centerMirror.get(sessionId);
        if (mirror !== undefined) mirror.exited = true;
      }
      handleUnexpectedExit(center, taskId, reason, sessionId, allowRedispatch);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * 任务中心记了 hung（90 秒没报平安）：只结束登记里这个会话的进程，再按进程退出那条路走。
   * 事件会随任务状态反复回帧，按任务号加发生时间记下处理过的，不重复结束。
   */
  function handleHungEvents(centerView) {
    const events = Array.isArray(centerView?.events) ? centerView.events : [];
    const tasks = Array.isArray(centerView?.tasks) ? centerView.tasks : [];
    for (const item of events) {
      if (!isRecord(item) || item['kind'] !== 'hung') continue;
      const taskId = str(item['taskId']);
      const key = `${taskId}|${Number(item['at'])}`;
      if (handledHung.has(key)) continue;
      handledHung.add(key);
      const task = tasks.find((row) => isRecord(row) && row['id'] === taskId);
      if (task?.['status'] !== 'claimed') continue;
      const sessionId = str(task['claim']?.['sessionId']);
      const entry = sessionRegistry.find((row) => row.sessionId === sessionId);
      // 没在本程序登记里的（主脑自己接的、别处起的）不碰别人的进程。
      if (sessionId === '' || entry === undefined || entry.pid <= 0 || entry.pid === process.pid)
        continue;
      suppressedExits.add(sessionId);
      const createdAt = Number(entry['createdAt']);
      if (Number.isFinite(createdAt) && createdAt > 0) {
        // 记下了创建时刻：核过一致才整棵结束，编号被复用就不杀。
        const options = processTable ? { createdAt, processTable } : { createdAt };
        killProcessTree(entry.pid, options);
      } else {
        // 没记创建时刻的（重启后从盘上认领的旧登记）：按老办法只结束单个 pid。
        try {
          process.kill(entry.pid, 'SIGTERM');
        } catch {
          // 进程已经没了也照旧报退出，任务中心那件不会一直挂在做。
        }
      }
      reportProcessExited(taskId, '会话卡死，派活程序结束了会话进程', str(item['text']), sessionId);
    }
  }

  function noteSessionEnded(sessionId, payload) {
    const suppressed = suppressedExits.delete(sessionId);
    const entry = sessionRegistry.find((item) => item.sessionId === sessionId);
    if (!suppressed && entry !== undefined && str(entry['taskId']) !== '') {
      const info = sessionExitInfo(payload, str(sessionErrors.get(sessionId)));
      reportProcessExited(str(entry['taskId']), info.reason, info.tail, sessionId);
    }
    sessionErrors.delete(sessionId);
    forgetSessionAlive(sessionId);
    // 登记一律清掉：卡死那条也是本程序结束的，留着它下次启动还会被认成在跑。
    if (removeSessionRegistry(sessionRegistry, sessionId)) void saveSessionRegistry();
  }

  function registryEntryOf(sessionId) {
    return sessionRegistry.find((item) => item.sessionId === sessionId);
  }

  /** 这条登记现在还活着吗：pid 认得出就看进程；认不出就看成员回帧、问活的结果。 */
  function entryAliveNow(entry) {
    if (!isRecord(entry)) return false;
    if (entry.status === 'closed' || entry.status === 'idle') return false;
    if (entry.pid > 0) {
      try {
        return pidIsAlive(entry.pid) === true;
      } catch {
        return false;
      }
    }
    if (memberAliveSessions.has(entry.sessionId)) return true;
    const deadline = probeDeadlines.get(entry.sessionId);
    if (deadline !== undefined) return Date.now() < deadline;
    // 刚起的会话还没回帧：留一个问活的窗口，别当场判失联。
    return entry.startedAt > 0 && Date.now() - entry.startedAt <= probeTimeoutMs;
  }

  /** 会话回帧说还在跑：记下来，问活的等待当场结掉。 */
  function noteSessionAlive(sessionId) {
    const id = str(sessionId);
    if (id === '') return;
    memberAliveSessions.add(id);
    probeDeadlines.delete(id);
  }

  /** 会话关了或重开了：上一次的判活结论作废。 */
  function forgetSessionAlive(sessionId) {
    const id = str(sessionId);
    if (id === '') return;
    memberAliveSessions.delete(id);
    probeDeadlines.delete(id);
  }

  /**
   * 等会话真停下：关闭帧一到就结；到点还没关就算没停，由调用方硬停。
   * 单测和停机都不会留定时器在外面：句柄记在 stopWaiterTimers，卸载时一并收掉。
   */
  function waitSessionStopped(sessionId, timeoutMs) {
    if (sessionId === '' || !isSessionAlive(sessionId)) return Promise.resolve(true);
    return new Promise((resolve) => {
      let timer = null;
      const settle = (stopped) => {
        const waiters = stopWaiters.get(sessionId);
        waiters?.delete(settle);
        if (waiters !== undefined && waiters.size === 0) stopWaiters.delete(sessionId);
        if (timer !== null) {
          clearTimeout(timer);
          stopWaiterTimers.delete(timer);
        }
        resolve(stopped);
      };
      timer = setTimeout(() => settle(!isSessionAlive(sessionId)), Math.max(0, timeoutMs));
      timer?.unref?.();
      stopWaiterTimers.add(timer);
      const waiters = stopWaiters.get(sessionId) ?? new Set();
      waiters.add(settle);
      stopWaiters.set(sessionId, waiters);
    });
  }

  /** 这个会话关了：等它停下的人当场结掉。 */
  function settleStopWaiters(sessionId) {
    const waiters = stopWaiters.get(sessionId);
    if (waiters === undefined) return;
    for (const settle of [...waiters]) settle(true);
  }

  /** 问成员插件这些没有 pid 的会话还在吗：活着的会回 acp/state 帧，到点没回话就算失联。 */
  function probeMemberSessions(entries) {
    const now = Date.now();
    const byMember = new Map();
    for (const entry of entries) {
      probeDeadlines.set(entry.sessionId, now + probeTimeoutMs);
      if (!PROBE_ALIVE_MEMBERS.has(entry.memberId)) continue;
      const list = byMember.get(entry.memberId) ?? [];
      list.push(entry.sessionId);
      byMember.set(entry.memberId, list);
    }
    for (const [memberId, sessionIds] of byMember) {
      ctx.emit(ACP_COMMAND_EVENT, { op: 'probe-alive', memberId, sessionIds });
    }
    const timer = resources?.timer?.setTimeout?.(() => {
      probeTimers.delete(timer);
      reconcileSessions();
    }, probeTimeoutMs);
    if (timer !== undefined && timer !== null) probeTimers.add(timer);
  }

  /** 扫一遍没人判过的登记：没有 pid、本程序又没有它的回帧的会话，问成员插件。 */
  function probeSilentSessions() {
    const now = Date.now();
    const candidates = sessionsToProbe(sessionRegistry).filter(
      (entry) =>
        !memberAliveSessions.has(entry.sessionId) &&
        !probeDeadlines.has(entry.sessionId) &&
        !(entry.startedAt > 0 && now - entry.startedAt <= probeTimeoutMs),
    );
    if (candidates.length > 0) probeMemberSessions(candidates);
  }

  /**
   * 会话登记对账：成员说会话不在了、或任务中心说这件已交回，登记和在跑表一起收 closed，
   * 不再算在跑；收掉的是失联（不是已交回）的，把任务放回队里重派，不一挂着就一直算在跑。
   * 在跑表里不在登记、任务又已经收口（或查不到这件）的孤儿行一并收掉，别一直占着名额。
   */
  function reconcileSessions() {
    const center = centerOf();
    let tasks = [];
    if (center !== null && typeof center['view'] === 'function') {
      try {
        const view = center['view']();
        tasks = Array.isArray(view?.tasks) ? view.tasks : [];
      } catch {
        tasks = [];
      }
    }
    const statusOf = (taskId) => {
      const row = tasks.find((item) => isRecord(item) && item['id'] === taskId);
      return isRecord(row) ? str(row['status']) : '';
    };
    // 任务中心查不到这件也算收口：登记和会话都不可信的孤儿行，留着只会一直算在跑。
    const taskFinishedOrGone = (taskId) => {
      const row = tasks.find((item) => isRecord(item) && item['id'] === taskId);
      return isRecord(row) ? isFinishedTaskStatus(str(row['status'])) : true;
    };
    const closedSessions = [
      ...reconcileSessionRegistry({
        registry: sessionRegistry,
        state,
        sessionAlive: (sessionId) => entryAliveNow(registryEntryOf(sessionId)),
        taskStatusOf: statusOf,
      }),
      ...closeOrphanRunningSessions({
        runningSessions: state.runningSessions,
        registry: sessionRegistry,
        taskFinished: taskFinishedOrGone,
      }),
    ];
    if (closedSessions.length === 0) return [];
    // 会话彻底收口：对应的意外退出账一并清掉。
    for (const sessionId of closedSessions) {
      const taskId =
        str(registryEntryOf(sessionId)?.['taskId']) ||
        str(
          tasks.find(
            (item) =>
              isRecord(item) &&
              isRecord(item['claim']) &&
              str(item['claim']['sessionId']) === sessionId,
          )?.['id'],
        );
      forgetUnexpectedExits(taskId);
    }
    for (const sessionId of closedSessions) forgetSessionAlive(sessionId);
    void saveSessionRegistry();
    for (const sessionId of closedSessions) {
      const row = tasks.find(
        (item) =>
          isRecord(item) &&
          isRecord(item['claim']) &&
          str(item['claim']['sessionId']) === sessionId,
      );
      if (!isRecord(row) || str(row['status']) !== 'claimed') continue;
      try {
        center['requeue']?.(DISPATCHER_ACTOR, {
          taskId: str(row['id']),
          reason: '成员会话失联，放回队里重派',
        });
      } catch {
        // 这一件刚好被改掉了：跳过，别拦着其余的。
      }
    }
    emitState();
    return closedSessions;
  }
  /**
   * 会话被彻底删掉（不是进「最近删除」）：登记里这条跟着去掉并落盘，别等重启再认领一个已经不存在的会话。
   * 别的插件各清各的，这里只管派活自己的登记和留着的报错。
   */
  function forgetDeletedSession(payload) {
    const deleted = parseGroupsSessionDeletedEvent(payload);
    if (deleted === null) return;
    sessionErrors.delete(deleted.sessionId);
    if (removeSessionRegistry(sessionRegistry, deleted.sessionId)) void saveSessionRegistry();
  }
  const pidIsAlive =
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
  if (registryFs !== null && typeof registryFs.readText === 'function') {
    try {
      const text = await registryFs.readText(registryPath);
      sessionRegistry.push(...parseSessionRegistry(text));
    } catch {
      // 没有登记文件就按老办法对账。
    }
  }
  const reclaimed = reclaimLiveSessions(state, sessionRegistry, pidIsAlive);
  // 没有 pid 的登记不判死：先问成员插件还在不在，等不到回话由问活定时器收口。
  if (reclaimed.pending.length > 0) probeMemberSessions(reclaimed.pending);
  if (reclaimed.dead.length > 0) {
    for (const entry of reclaimed.dead) {
      reportProcessExited(
        str(entry['taskId']),
        '派活程序重启时发现会话进程已经没了',
        '',
        str(entry['sessionId']),
      );
    }
    await saveSessionRegistry();
  }
  const selfRelease = createSelfRelease({
    run: (repo, logFile) => {
      if (typeof resources?.exec?.run !== 'function') {
        return Promise.reject(new Error('风的后台服务还没开启安全执行功能，暂时无法运行'));
      }
      return resources.exec.run(process.execPath, [RUNNER, repo, logFile], {
        cwd: repo,
        env: { ELECTRON_RUN_AS_NODE: '1' },
        timeoutMs: RELEASE_TIMEOUT_MS,
      });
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
    emitNotice: (kind, message, details) => emitNotice(kind, message, details),
    note: (taskIds, text) => noteTasks(taskIds, text),
    changed: () => emitState(),
    now: () => Date.now(),
  });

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

  /**
   * 经 dispatch_task 派出的活同时记进任务中心（旧任务队列那件照发）。
   * 任务中心只有调度能改任务，所以这几笔用调度身份记：发布、标成在做、做完验收、失败作废。
   * sessionId 到任务中心那件的对照留着，成员那一轮出了结果照着改它。
   */
  /** 续租最多一分钟一次：和任务中心派活那边一样，不每拍都写盘。 */
  const MIRROR_RENEW_EVERY_MS = 60_000;

  /**
   * 派出后这么久一帧回帧都没有（也没有进展、心跳）：不再替它续租，
   * 租期到了让任务中心照常回收成失联、放回队里，不再假装在跑。
   */
  const NO_FRAME_RENEW_LIMIT_MS = 10 * 60_000;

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

  /** 某一步没挂上任务中心：落一条事件进事件表（事后查得到），再发一句提示，不静默吞掉。 */
  function noteCenterStep(center, taskId, title, kind, text) {
    if (center !== null && typeof center['note'] === 'function') {
      try {
        center['note'](DISPATCHER_ACTOR, { taskId, kind, text });
      } catch {
        // 连事件也记不上：下面的提示照发，不因为记不上就不报。
      }
    }
    emitNotice('task_center', `任务中心没记上「${title}」：${text}`);
  }

  /**
   * 中心里已经有这个编号（用户先在任务中心建好这件，再让派活按编号派）：替成员领下来接着做。
   * 领不到就退回标成「自己在做」，免得中心那件一直停在待领、被任务中心派活再派一遍。
   * 会话登记进调度器会话表，让那条路认得出这条会话、替它续租，不把它当成丢了会话的孤儿。
   * 按编号点名派的是手动派（manual）：自动派关着也照领，暂停只挡自动派。
   * 中心不让接（依赖没通过、文件撞车这类）回 { ok:false, error }，由 dispatchTask 当场回失败、不起会话。
   */
  function attachToCenter(center, record, taskId, sessionId, memberId, title) {
    const claimed = center['claim']?.(DISPATCHER_ACTOR, {
      taskId,
      memberId,
      sessionId,
      manual: true,
    });
    const started =
      claimed?.ok === true
        ? claimed
        : center['startBySelf']?.(SCHEDULER_ACTOR, {
            taskId,
            who: memberId,
            sessionId,
            note: `经 dispatch_task 派出，${memberLabel(memberId)} 在做`,
          });
    if (started?.ok !== true) {
      const reason = `任务中心不让接：领不下来（${str(claimed?.error, '没回应')}），标成在做也没成（${str(started?.error, '没回应')}）`;
      noteCenterStep(center, taskId, title, 'dispatch_attach_failed', reason);
      return { ok: false, error: reason };
    }
    const task = isRecord(started['task']) ? started['task'] : {};
    const mirror = {
      taskId,
      memberId,
      title: str(task['title'], title),
      doing: true,
      source: 'claim',
      startedAt: Date.now(),
      renewedAt: Date.now(),
      requesterConversationId: str(record['requesterConversationId']),
    };
    centerMirror.set(sessionId, mirror);
    // 真领下来的才登记会话：退回「自己在做」的那件没有成员会话，交回由派活这一侧写回中心。
    if (claimed?.ok === true) rememberCenterSession(task, sessionId, taskId, memberId, true);
    return mirror;
  }

  /**
   * 发旧队列的同时往任务中心挂一件：中心里已经有同编号的（用户先建的）就领下来，查不到才发布。
   * 返回的镜像记着这件是发布来的还是领来的，成员那一轮出结果时按来源收尾；
   * 中心不让接那件时回 { ok:false, error }，调用方据此当场回失败，不起成员会话。
   */
  function publishToCenter(record, taskId, sessionId, memberId) {
    const center = centerOf();
    if (center === null || typeof center['publish'] !== 'function') return null;
    const title = str(record['title'], '未命名任务');
    const text = str(record['text']);
    // 编号已经有了：发布会被「任务编号已经有了」挡下，中心那件就永远停在待领，还会被再派一遍。
    if (centerTaskOf(center, taskId) !== null) {
      return attachToCenter(center, record, taskId, sessionId, memberId, title);
    }
    const readOnly = record['readOnly'] === true;
    if (
      !readOnly &&
      Array.isArray(record['writeScope']) &&
      centerWriteScope(record, false).length === 0
    ) {
      return {
        ok: false,
        error: '任务写得不够清楚，不能派：缺改哪些文件（只读的活写 readOnly）',
      };
    }
    // 明确写了空的怎么验也当场拒绝；只有没带这个字段的直派件才用占位的验法。
    if ('verify' in record && str(record['verify']) === '') {
      return { ok: false, error: '任务写得不够清楚，不能派：缺怎么验' };
    }
    const published = center['publish'](SCHEDULER_ACTOR, {
      id: taskId,
      title,
      goal: text === '' ? title : text,
      readOnly,
      writeScope: centerWriteScope(record, readOnly),
      steps: [`按派活说明做（说明在旧任务队列那件 ${taskId} 里）`],
      // 占位的怎么验只给经 dispatch_task 直派、没绑任务中心的件用；中心里已有的件照中心写的验。
      verify: str(record['verify']) || '成员做完由派活按会话结果记验收',
      pinnedMember: memberId,
      taskType: '派活',
      notes: `经 dispatch_task 派出；同一件也记在旧任务队列里（${taskId}）`,
      // 这几笔是派活程序替成员记的，不算主脑（主会话）在场。
      fromDispatch: true,
    });
    if (published?.ok !== true) {
      const reason = str(published?.error, '没回应');
      noteCenterStep(center, taskId, title, 'dispatch_attach_failed', `发布没成：${reason}`);
      // 中心没收这件（缺改哪些文件、缺怎么验这类）就当场回失败，不照样起会话。
      return { ok: false, error: `任务中心不让接：${reason}` };
    }
    const mirror = {
      taskId,
      memberId,
      title,
      doing: false,
      source: 'publish',
      startedAt: Date.now(),
      renewedAt: 0,
      requesterConversationId: str(record['requesterConversationId']),
    };
    centerMirror.set(sessionId, mirror);
    return mirror;
  }

  /** 派出去就标成在做：任务中心别再把这件当待领的活派一遍（同一件活起两个会话白花钱）。 */
  function markCenterDoing(mirror) {
    // 照中心里已有的编号领下来的那件已经在做，不再标一遍（再标会被「这件是在做」挡下）。
    if (mirror.doing === true) return;
    const center = centerOf();
    if (center === null || typeof center['startBySelf'] !== 'function') return;
    const started = center['startBySelf'](SCHEDULER_ACTOR, {
      taskId: mirror.taskId,
      who: mirror.memberId,
      note: `经 dispatch_task 派出，${memberLabel(mirror.memberId)} 在做`,
    });
    mirror.doing = started?.ok === true;
  }

  /** 这条会话记下的起始时刻：会话登记里记的派出时间，没有就用镜像建出来时记的。 */
  function sessionStartedAt(sessionId, mirror) {
    const fromEntry = Number(registryEntryOf(sessionId)?.['startedAt']);
    if (Number.isFinite(fromEntry) && fromEntry > 0) return fromEntry;
    const fromMirror = Number(mirror?.['startedAt']);
    return Number.isFinite(fromMirror) && fromMirror > 0 ? fromMirror : 0;
  }

  /** 这条会话真有动静吗：收到过 acp/state 回帧，或者派出还不满 NO_FRAME_RENEW_LIMIT_MS。 */
  function sessionHasTraffic(sessionId, mirror, now) {
    const running = state.runningSessions.find((item) => item.sessionId === sessionId);
    const lastFrameAt = Number(running?.['lastFrameAt']);
    if (Number.isFinite(lastFrameAt) && lastFrameAt > 0) return true;
    const startedAt = sessionStartedAt(sessionId, mirror);
    // 起始时刻不知道（重启后认领的旧登记）：照老办法续，别把真在跑的判成失联。
    if (startedAt <= 0) return true;
    return now - startedAt < NO_FRAME_RENEW_LIMIT_MS;
  }

  /**
   * 没标成在做的接着标，在做着的续上租，别让任务中心把还在跑的那件当成失联。
   * 续租前先看这条会话真有动静：派出后收到过 acp/state 回帧才续；
   * 一帧都没有又过了 NO_FRAME_RENEW_LIMIT_MS 就不续，租期到了由任务中心照常回收成失联、放回队里。
   */
  function syncCenterMirrors() {
    const center = centerOf();
    if (center === null) return;
    const now = Date.now();
    for (const [sessionId, mirror] of centerMirror) {
      if (!mirror.doing) {
        markCenterDoing(mirror);
        continue;
      }
      // 会话已经关了：不再续租，让任务中心照常把它当无响应，别一直挂着「在做」。
      if (state.runningSessions.find((item) => item.sessionId === sessionId)?.status === 'closed') {
        continue;
      }
      if (!sessionHasTraffic(sessionId, mirror, now)) {
        // 同一会话只记一次：这一拍之后每 30 秒还会走到这里。
        if (!noFrameRenewNotes.has(sessionId)) {
          noFrameRenewNotes.add(sessionId);
          emitNotice(
            'center_renew_skipped',
            `「${mirror.title}」派出去 ${NO_FRAME_RENEW_LIMIT_MS / 60_000} 分钟一点动静都没有，先不等了，任务中心会按失联收回重排`,
            [mirror.memberId],
          );
        }
        continue;
      }
      if (now - mirror.renewedAt < MIRROR_RENEW_EVERY_MS) continue;
      center['renew']?.(DISPATCHER_ACTOR, { taskId: mirror.taskId, memberId: mirror.memberId });
      mirror.renewedAt = now;
    }
    // 镜像已经收了的会话不再留着记号。
    for (const sessionId of noFrameRenewNotes) {
      if (!centerMirror.has(sessionId)) noFrameRenewNotes.delete(sessionId);
    }
  }

  /** ACP 回帧来了顺手对一次镜像：续租按节流走，别每一帧都去问任务中心。 */
  const MIRROR_SYNC_EVERY_MS = 5_000;
  let lastMirrorSyncAt = 0;
  function syncCenterMirrorsOnFrame() {
    const now = Date.now();
    const pending = [...centerMirror.values()].some((mirror) => mirror.doing !== true);
    if (!pending && now - lastMirrorSyncAt < MIRROR_SYNC_EVERY_MS) return;
    lastMirrorSyncAt = now;
    syncCenterMirrors();
  }

  /** 成员交回结果时，往派活方的对话发一句；memberId 用 app，以风的名义说，不冒充成员。 */
  function notifyRequester(mirror, text) {
    const conversationId = mirror['requesterConversationId'];
    if (typeof conversationId !== 'string' || conversationId === '') return;
    ctx.emit(GROUPS_COMMAND_EVENT, {
      op: 'message',
      sessionId: conversationId,
      memberId: 'app',
      text,
      at: Date.now(),
    });
  }

  /**
   * 这件活的派活方会话：镜像还在就看镜像，镜像已经收了照派活记录里的 requesterConversationId 找；
   * 两处都没有（任务中心自己发的活、主脑没经 dispatch_task）回空串。
   */
  function requesterConversationOf(taskId, sessionId = '') {
    if (sessionId !== '') {
      const mirror = centerMirror.get(sessionId);
      if (mirror !== undefined) return str(mirror['requesterConversationId']);
    }
    for (const mirror of centerMirror.values()) {
      if (mirror.taskId === taskId) return str(mirror['requesterConversationId']);
    }
    const record = state.dispatchRecords.find((item) => str(item?.['taskId']) === taskId);
    return str(record?.['requesterConversationId']);
  }

  /** 任务中心这几种事要立刻跟派活方说：失联、卡住、没进展、疑似卡死。 */
  const BOARD_EVENT_LABELS = {
    lost: '失联了',
    stuck: '卡住了',
    no_progress: '没进展',
    hung: '疑似卡死',
  };
  /** 同一件事只推一次：任务中心状态帧会反复带着同一条事件。 */
  const notifiedBoardEvents = new Set();
  const NOTIFIED_BOARD_EVENT_LIMIT = 200;

  /**
   * 任务中心报失联、卡住、没进展、疑似卡死：事件一到就推给派活方那个对话，
   * 镜像没了照派活记录里的 requesterConversationId 推，不再等下一拍轮询；
   * 查不到派活方的发一条通知，界面和主会话都看得见。
   */
  function notifyBoardEvents(centerView) {
    const events = Array.isArray(centerView?.events) ? centerView.events : [];
    const tasks = Array.isArray(centerView?.tasks) ? centerView.tasks : [];
    for (const item of events) {
      if (!isRecord(item)) continue;
      const kind = str(item['kind']);
      const label = BOARD_EVENT_LABELS[kind];
      if (label === undefined) continue;
      const taskId = str(item['taskId']);
      if (taskId === '') continue;
      const key = `${taskId}|${kind}|${Number(item['at'])}`;
      if (notifiedBoardEvents.has(key)) continue;
      notifiedBoardEvents.add(key);
      if (notifiedBoardEvents.size > NOTIFIED_BOARD_EVENT_LIMIT) {
        const oldest = notifiedBoardEvents.values().next().value;
        if (typeof oldest === 'string') notifiedBoardEvents.delete(oldest);
      }
      const row = tasks.find((task) => isRecord(task) && str(task['id']) === taskId);
      const title = str(row?.['title'], taskId);
      const detail = str(item['text']);
      const text = detail === '' ? `「${title}」${label}` : `「${title}」${label}：${detail}`;
      const conversationId = requesterConversationOf(taskId);
      if (conversationId !== '') {
        notifyRequester({ requesterConversationId: conversationId }, text);
        continue;
      }
      emitNotice(`center_${kind}`, text, [], taskId);
    }
  }

  /** 这一轮领下了哪些活（编号 → 谁在做、叫什么）：用来认出空位补位补上了哪一件。 */
  function claimedSnapshot() {
    const center = centerOf();
    const snapshot = new Map();
    if (center === null || typeof center['view'] !== 'function') return snapshot;
    let tasks;
    try {
      const view = center['view']();
      tasks = Array.isArray(view?.tasks) ? view.tasks : [];
    } catch {
      return snapshot;
    }
    for (const task of tasks) {
      if (!isRecord(task) || str(task['status']) !== 'claimed') continue;
      snapshot.set(str(task['id']), {
        title: str(task['title'], str(task['id'])),
        memberId: str(isRecord(task['claim']) ? task['claim']['memberId'] : ''),
      });
    }
    return snapshot;
  }

  /** 空位补上了活：立刻跟派活方说一句；查不到派活方的发一条通知。 */
  function notifySlotFilled(before) {
    for (const [taskId, row] of claimedSnapshot()) {
      if (before.has(taskId)) continue;
      const text = `空位补位：${memberLabel(row.memberId)}接下了「${row.title}」`;
      const conversationId = requesterConversationOf(taskId);
      if (conversationId !== '') {
        notifyRequester({ requesterConversationId: conversationId }, text);
        continue;
      }
      emitNotice('slot_filled', text);
    }
  }

  /**
   * 一件活上次看到失败了几条：只用来认出这一拍新记下的那几条。
   * 每帧重算一张新表，换了容器的件按第一眼见处理，不翻旧账补推。
   */
  let seenTaskFailures = new Map();

  /** 任务中心只给了种类、没写原因时，照种类说句人话。 */
  const FAILURE_KIND_LABELS = Object.freeze({
    cannot_start: '起不来',
    crashed: '会话崩了',
    paused: '会话被叫停',
    not_logged_in: '没登录',
    quota: '额度用完了',
  });

  /**
   * 一条失败怎么跟派活方说：谁出的事、为什么、现在换给谁了还是不再派给他。
   * 说不清成员就写「成员」，没写原因就照种类说，两样都没有才说没报原因。
   */
  function failureNoticeText(title, failure, task) {
    const memberId = str(failure?.['memberId']);
    const kind = str(failure?.['kind']);
    const message = str(failure?.['message']);
    const reason =
      message !== ''
        ? message
        : FAILURE_KIND_LABELS[kind] !== undefined
          ? FAILURE_KIND_LABELS[kind]
          : kind !== ''
            ? kind
            : '没报原因';
    const claim = isRecord(task?.['claim']) ? task['claim'] : null;
    const nextBy = str(claim?.['memberId']);
    const tail =
      failure?.['final'] === true
        ? '不再派给他'
        : nextBy !== '' && nextBy !== memberId
          ? `已换给${memberLabel(nextBy)}`
          : '已放回队里换人重派';
    const who = memberId === '' ? '成员' : memberLabel(memberId);
    return `「${title}」${who}这边出了错：${reason}（${tail}）`;
  }

  /** 从成员事件里挑出额度事件：本身带着 window/resetAt，或套在 quota/update 里都认。 */
  function quotaEventFields(payload) {
    const record = isRecord(payload) ? payload : {};
    const sources = [record, record['quota'], record['update'], record['payload']];
    for (const candidate of sources) {
      if (!isRecord(candidate)) continue;
      const window = str(candidate['window']);
      const resetAt = candidate['resetAt'];
      if (!QUOTA_WINDOWS.includes(window)) continue;
      if (typeof resetAt !== 'number' || !Number.isFinite(resetAt)) continue;
      return {
        memberId: str(record['memberId'], str(candidate['memberId'])),
        window,
        resetAt,
        source: str(candidate['source']) || 'auto_error',
        usedPercent:
          typeof candidate['usedPercent'] === 'number' && Number.isFinite(candidate['usedPercent'])
            ? candidate['usedPercent']
            : undefined,
      };
    }
    return null;
  }

  /** 把当前账号那档并进 state.memberQuota.members[id].windows，给设置/界面读。 */
  function syncMemberQuotaWindows() {
    const quota = state.memberQuota;
    if (!isRecord(quota) || !isRecord(quota['members'])) return;
    for (const [memberId, raw] of Object.entries(quota['members'])) {
      if (!isRecord(raw)) continue;
      const digest = currentAccount(memberId, process.env);
      const account = digest ?? 'unknown';
      const rows = quotaStore.data[memberId];
      const row = rows !== undefined && isRecord(rows[account]) ? rows[account] : rows?.['unknown'];
      if (!isRecord(row)) continue;
      const windows = {};
      for (const window of QUOTA_WINDOWS) {
        const entry = row[window];
        if (!isRecord(entry) || typeof entry['resetAt'] !== 'number') continue;
        windows[window] = {
          resetAt: entry['resetAt'],
          source: str(entry['source']) || 'auto_error',
          observedAt: typeof entry['observedAt'] === 'number' ? entry['observedAt'] : Date.now(),
          account,
        };
      }
      if (Object.keys(windows).length === 0) continue;
      raw['windows'] = windows;
    }
  }

  /** 收到成员的额度事件或失败原文：按账号落盘，再并进名额状态。 */
  function rememberQuotaEvent(fields, extra = {}) {
    const memberId = str(fields['memberId']);
    if (memberId === '') return;
    const now = Date.now();
    const digest = currentAccount(memberId, process.env);
    quotaStore.merge({
      ...fields,
      memberId,
      account: digest ?? 'unknown',
      display: currentAccountDisplay(memberId, process.env),
      now,
      ...extra,
    });
    quotaStore.save();
    syncMemberQuotaWindows();
  }

  /** 一条额度失败：原文能认出重置时刻就记下那一档耗尽时刻，认不出只记耗尽。 */
  function recordQuotaFailure(failure, title) {
    const memberId = str(failure?.['memberId']);
    if (memberId === '') return;
    const now = Date.now();
    const raw = [title, str(failure?.['message']), str(failure?.['body'])]
      .filter((item) => item !== '')
      .join('\n');
    const found = parseQuotaReset(raw, now);
    if (found === null) return;
    const windows = QUOTA_WINDOWS.includes(found.window) ? [found.window] : QUOTA_WINDOWS;
    const digest = currentAccount(memberId, process.env);
    for (const window of windows) {
      quotaStore.merge({
        memberId,
        account: digest ?? 'unknown',
        display: currentAccountDisplay(memberId, process.env),
        window,
        resetAt: found.resetAt,
        source: 'auto_error',
        now,
        exhaustedAt: now,
      });
    }
    quotaStore.save();
    syncMemberQuotaWindows();
  }

  /**
   * 任务的失败每多一条（起不来、会话崩、换人，含还没到最终态的那些）就推给派活方那个对话：
   * 派活方不用等交回就知道这件出过什么事；查不到派活方的发一条通知，界面和主会话都看得见。
   */
  function notifyMemberFailures(centerView) {
    const tasks = Array.isArray(centerView?.tasks) ? centerView.tasks : [];
    const seenNow = new Map();
    for (const task of tasks) {
      if (!isRecord(task)) continue;
      const taskId = str(task['id']);
      if (taskId === '') continue;
      const failures = Array.isArray(task['failures']) ? task['failures'] : [];
      const before = seenTaskFailures.get(taskId);
      seenNow.set(taskId, failures.length);
      // 头一回见到的、条数没涨的、被重新打开清零过的都只更新基线，不补推旧的。
      if (before === undefined || failures.length <= before) continue;
      const title = str(task['title'], taskId);
      for (const failure of failures.slice(before)) {
        if (!isRecord(failure)) continue;
        // 额度失败：原文认得出的重置时刻按账号落盘，耗尽时刻就是这一刻。
        if (str(failure['kind']) === 'quota') recordQuotaFailure(failure, title);
        const text = failureNoticeText(title, failure, task);
        const conversationId = requesterConversationOf(taskId);
        if (conversationId !== '') {
          notifyRequester({ requesterConversationId: conversationId }, text);
          continue;
        }
        const memberId = str(failure['memberId']);
        emitNotice('member_failed', text, memberId === '' ? [] : [memberId], taskId);
      }
    }
    seenTaskFailures = seenNow;
  }

  /** 交回正文：成员这一轮报上来的话；没正文就明说，不拿空串糊过去。 */
  function centerSubmitSummary(record) {
    const detail = [str(record['title']), str(record['body'])]
      .filter((item) => item !== '')
      .join('：')
      .trim();
    return detail === '' ? '成员没写交回正文' : detail.slice(0, 2000);
  }

  /**
   * 成员那一轮出了结果：任务中心那件跟着变——发布来的那件做完验收带说明，
   * 照已有编号领来的那件交上去等验收，失败作废带原因。
   */
  function followCenterMirror(payload, sessionClosedWithoutResult = false) {
    const record = isRecord(payload) ? payload : {};
    const sessionId = str(record['sessionId']);
    const mirror = centerMirror.get(sessionId);
    if (mirror === undefined) return;
    // 走自己通道的成员（Marvis）收尾失败时只发 dispatch/notice，不发 member/attention；
    // 会话关了还没交回结果就按作废收尾，别让中心那件一直挂在「在做」、旧队列一直 queued。
    const reason = sessionClosedWithoutResult ? 'aborted' : str(record['reason']);
    // 等用户批准、等回答：会话还在，不动作。
    if (reason !== 'completed' && reason !== 'aborted') return;
    const center = centerOf();
    if (center === null) return;
    centerMirror.delete(sessionId);
    if (reason === 'completed') {
      const handoff = str(record['body']).split('\n')[0].slice(0, 80);
      notifyRequester(
        mirror,
        `${memberLabel(mirror.memberId)}做完了「${mirror.title}」：${handoff}`,
      );
      // 照中心里已有的编号领下来的这件：交上去等调度验收，不替调度直接打勾（打勾会跳过待验收）。
      if (mirror.source === 'claim') {
        const submitted = center['submit']?.(DISPATCHER_ACTOR, {
          taskId: mirror.taskId,
          summary: centerSubmitSummary(record),
          fromDispatch: true,
        });
        if (submitted?.ok !== true) {
          const status = str(centerTaskOf(center, mirror.taskId)?.['status']);
          // 已经交过的（重复收尾）不再记一笔，其余落事件，别静默。
          if (status !== 'submitted' && status !== 'accepted') {
            noteCenterStep(
              center,
              mirror.taskId,
              mirror.title,
              'dispatch_submit_failed',
              `交回没记上：${str(submitted?.error, '没回应')}`,
            );
          }
        }
        forgetUnexpectedExits(mirror.taskId);
        runCenter(tickCenter);
        return;
      }
      const accepted = center['accept']?.(SCHEDULER_ACTOR, {
        taskId: mirror.taskId,
        note: `成员做完，按会话结果验收（经 dispatch_task 派出）：${mirror.title}`,
        fromDispatch: true,
      });
      if (accepted?.ok !== true) {
        // 已经验收过的（重复验收）不再记，只有真没记上才提示。
        const current = typeof center['view'] === 'function' ? center['view']() : null;
        const alreadyAccepted =
          current?.tasks?.find((item) => item['id'] === mirror.taskId)?.status === 'accepted';
        if (!alreadyAccepted) {
          noteCenterStep(
            center,
            mirror.taskId,
            mirror.title,
            'dispatch_accept_failed',
            `验收没成：${str(accepted?.error, '没回应')}`,
          );
        }
      }
      // 这件验收完到头了：意外退出账跟着清掉。
      forgetUnexpectedExits(mirror.taskId);
      // 验收完名额让出来了：立刻按空位再派一轮。
      runCenter(tickCenter);
      return;
    }
    const detail = [str(record['title']), str(record['body'])]
      .filter((item) => item !== '')
      .join('：');
    const cancelReason = detail === '' ? '会话中断，没交回结果' : detail;
    notifyRequester(
      mirror,
      `${memberLabel(mirror.memberId)}没做完「${mirror.title}」：${cancelReason.slice(0, 80)}`,
    );
    if (mirror.exited !== true) {
      // 已经报过进程退出的不用再作废：任务中心那件已是失联，再作废会盖掉退出原因。
      const cancelled = center['cancel']?.(SCHEDULER_ACTOR, {
        taskId: mirror.taskId,
        reason: cancelReason,
        fromDispatch: true,
      });
      if (cancelled?.ok !== true) {
        noteCenterStep(
          center,
          mirror.taskId,
          mirror.title,
          'dispatch_cancel_failed',
          `取消没成：${str(cancelled?.error, '没回应')}`,
        );
      }
      // 真正作废（不是意外退出后原会话重派）：这件到头了，退出账清掉。
      forgetUnexpectedExits(mirror.taskId);
    }
    // 这件离手了：名额让出来，立刻按空位再派一轮。
    runCenter(tickCenter);
  }

  /**
   * 成员会话没起来（acp-driver 那条「ACP 命令失败」的 attention，reason 是 aborted）：
   * 派活记着在跑的这条标成已关、记一笔派活失败（dispatch_task 回执据此报 failed 带原因），
   * 中心那件放回队里——syncCenterMirrors 看不到在跑的会话，不再替它续租。
   * 在跑表里没有这条会话的不理：别把别处的失败算到派活头上。
   */
  /** 起会话当场就失败的那些说法：没启动、连不上、进程起不来、ACP 命令失败、stdout 已关闭、OpenProcess 失败等。别的一律当会话中途出毛病，照原来的路收口。 */
  const START_FAILURE_TEXT =
    /没启动|起不来|连不上|启动失败|无法启动|找不到命令|ENOENT|spawn|ACP 命令失败|stdout 已关闭|OpenProcess|EACCES|ETIMEDOUT/iu;

  function handleAcpStartFailed(payload) {
    const attention = isRecord(payload) ? payload : {};
    if (str(attention['reason']) !== 'aborted') return false;
    const sessionId = str(attention['sessionId']);
    if (sessionId === '') return false;
    const running = state.runningSessions.find((item) => item.sessionId === sessionId);
    const mirror = centerMirror.get(sessionId);
    const startFailure = START_FAILURE_TEXT.test(
      `${str(attention['title'])}\n${str(attention['body'])}`,
    );
    if (running === undefined) {
      // 会话当场就没起来（ACP 命令失败、stdout 已关闭、OpenProcess 失败等）：在跑表里还没有这条，
      // 但派活自己派出去的那件有镜像、一轮都没跑过，就不靠文案猜，按起会话失败收口。
      if (mirror === undefined) return false;
      if (attention['round'] !== 0 && !startFailure) return false;
    } else if (!startFailure) {
      // 在跑表里有的：文案认得出才算起会话失败，别的一律当会话中途出毛病，照原来的路收口。
      return false;
    }
    const memberId = str(
      running?.memberId,
      str(mirror?.['memberId'], str(attention['memberId'], 'fake-member')),
    );
    upsertRunningSession(state, { sessionId, memberId, status: 'closed' });
    // 这条会话再没有回帧了：上一次的判活结论作废，别让它接着算在跑。
    forgetSessionAlive(sessionId);
    const taskId =
      mirror === undefined ? str(registryEntryOf(sessionId)?.['taskId']) : mirror.taskId;
    const reason =
      [str(attention['title']), str(attention['body'])].filter((item) => item !== '').join('：') ||
      'ACP 命令失败';
    recordDispatchFailure(state, { taskId, memberId, reasons: [reason] });
    if (mirror !== undefined) {
      centerMirror.delete(sessionId);
      // 派活方也告诉一声：这件没起来、已经放回队里，别让它以为派出去了在等。
      notifyRequester(
        mirror,
        `${memberLabel(mirror.memberId)}没做完「${mirror.title}」：${reason.slice(0, 80)}`,
      );
      const center = centerOf();
      if (center !== null) {
        // 放回队里：会话没起来等于没派成，等下一拍重新派给能做的成员。
        const putBack = center['reassign']?.(SCHEDULER_ACTOR, {
          taskId: mirror.taskId,
          memberId: '',
        });
        if (putBack?.ok !== true) {
          noteCenterStep(
            center,
            mirror.taskId,
            mirror.title,
            'dispatch_reassign_failed',
            `放回队里没成：${str(putBack?.error, '没回应')}`,
          );
        }
      }
    }
    emitState();
    return true;
  }

  /** 会话还在不在：风重启后会话表是空的，闭掉的也不算。 */
  function isSessionAlive(sessionId) {
    if (sessionId === '') return false;
    if (
      state.runningSessions.some((item) => item.sessionId === sessionId && item.status !== 'closed')
    ) {
      return true;
    }
    // 没有 pid 的会话还没回帧：登记里认得出活着就不当孤儿重排。
    const entry = registryEntryOf(sessionId);
    return entry !== undefined && entryAliveNow(entry);
  }

  /** 回给基座的在跑会话数：closed / idle 不算还占着成员。 */
  function activeShutdownSessionCount() {
    return state.runningSessions.filter(
      (session) => session.status !== 'closed' && session.status !== 'idle',
    ).length;
  }

  function reportShutdownRunning(requestId) {
    const payload = {
      pluginId: 'dispatch',
      count: activeShutdownSessionCount(),
      ...(typeof requestId === 'string' && requestId !== '' ? { requestId } : {}),
    };
    if (typeof process !== 'undefined' && typeof process.emit === 'function') {
      process.emit(SHUTDOWN_RUNNING_EVENT, payload);
    }
    if (typeof ctx.emit === 'function') ctx.emit(SHUTDOWN_RUNNING_EVENT, payload);
  }

  function beginShutdownPrepare(payload) {
    const requestId = isRecord(payload) ? str(payload['requestId']) : '';
    if (!stoppingForShutdown) {
      stoppingForShutdown = true;
      emitState();
    }
    reportShutdownRunning(requestId);
  }

  /**
   * 风重启后对账：任务中心里在做、却对不上现有会话的任务（派活程序领的），放回队里重派，不算谁失败。
   * 主助手自己标在做的（claim.bySelf 为 true）没有成员会话，不在此列，留着不动。
   * 写法照任务中心派活那边（center-dispatch.mjs 的 requeueOrphans）。
   */
  function requeueOrphanedCenterTasks() {
    const center = centerOf();
    if (center === null || typeof center['view'] !== 'function') return;
    if (typeof center['requeue'] !== 'function') return;
    let view;
    try {
      view = center['view']();
    } catch {
      return;
    }
    const tasks = Array.isArray(view?.tasks) ? view.tasks : [];
    for (const task of tasks) {
      if (!isRecord(task) || task['status'] !== 'claimed') continue;
      const claim = isRecord(task['claim']) ? task['claim'] : {};
      // 主助手自己标在做的没有成员会话，不算孤儿。
      if (claim['bySelf'] === true) continue;
      if (isSessionAlive(str(claim['sessionId']))) continue;
      try {
        center['requeue'](DISPATCHER_ACTOR, {
          taskId: str(task['id']),
          reason: '风重启，原会话没了，放回队里',
        });
      } catch {
        // 这一件刚好被改掉了：跳过，别拦着其余的。
      }
    }
  }

  const settings = ctx['settings:service'];
  // 每次用时再取：注册表插件热重载后拿到的是新登记的那份。
  const registry = () => ctx[MEMBER_REGISTRY_SERVICE] ?? null;

  /** 风的家：和风自己一样，设了 FENG_HOME 就用它，否则是仓库里的 apps/风/。 */
  function fengHomeDir() {
    return process.env['FENG_HOME'] ?? fileURLToPath(new URL('../../../apps/风/', import.meta.url));
  }

  /**
   * 风走 Magpie 时设置里「模型.地址」那一段：最多 30 秒读一次盘，派活一秒好几件也只读一次。
   * 读不到（风没接 Magpie、插件拿不到文件）给空串，调用方据此不探。
   */
  let magpieAddressAt = -MAGPIE_PROBE_CACHE_MS;
  let magpieAddressText = '';
  function magpieAddress() {
    const now = Date.now();
    if (now - magpieAddressAt < MAGPIE_PROBE_CACHE_MS) return magpieAddressText;
    magpieAddressAt = now;
    magpieAddressText = '';
    try {
      const fs = typeof ctx.fs === 'function' ? ctx.fs({ readonlyAllow: [fengHomeDir()] }) : null;
      if (fs !== null && typeof fs.readText === 'function') {
        magpieAddressText = magpieAddressIn(fs.readText(join(fengHomeDir(), '设置.json')));
      }
    } catch {
      magpieAddressText = '';
    }
    return magpieAddressText;
  }

  /** 地址结尾的斜杠不算区别。 */
  function withoutSlash(value) {
    return String(value ?? '')
      .trim()
      .replace(/\/+$/u, '');
  }

  /**
   * 这个成员的模型是不是走本机 Magpie：只有风这个成员默认走（它的设置里「模型.地址」就是 Magpie），
   * 别的成员各走自己的命令行。风改用自己接入的模型服务时请求不经过 Magpie，不用探。
   * 返回要探的地址，空串表示不探。
   */
  function magpieAddressFor(memberId, config) {
    if (memberId !== FENG_MEMBER_ID) return '';
    const address = magpieAddress();
    if (address === '') return '';
    const role = config?.groupId === BUTLER_GROUP_ID ? 'butler' : 'feng';
    const launch = fengModelLaunch(role);
    if (launch !== null && withoutSlash(launch.baseUrl) !== withoutSlash(address)) return '';
    return address;
  }

  /** Magpie 上一次探活是连不上还是连得上：只记状态变了那一次，免得每 30 秒刷一条通知。 */
  let magpieWasDown = false;

  /**
   * Magpie 这会儿连不上没有：探一次（结果缓存 30 秒），连不上时状态变了才记一条通知。
   * 只在真要探的成员上调用，别的成员连拿地址这一步都不走，派活快慢不受影响。
   */
  async function magpieDown(address) {
    const probe =
      typeof resources?.magpieProbe === 'function' ? resources.magpieProbe : probeMagpie;
    let up;
    try {
      up = (await probe(address)) === true;
    } catch {
      up = false;
    }
    if (up) {
      magpieWasDown = false;
      return false;
    }
    if (!magpieWasDown) {
      magpieWasDown = true;
      emitNotice('duty_blocked', MAGPIE_DOWN_NOTICE);
    }
    return true;
  }
  /** 成员显示名：注册表登记的名字优先；风、Marvis 没登记时也叫得出名字。 */
  function memberLabel(memberId) {
    const label = registry()?.get?.(memberId)?.label;
    if (typeof label === 'string' && label !== '') return label;
    if (memberId === FENG_MEMBER_ID) return FENG_LABEL;
    return memberId === 'marvis' ? 'Marvis' : String(memberId ?? '');
  }
  // 风是常驻成员：装好就登记，建群时就勾得到；派活时再按群换成管家或风自己的模型。
  const startupRegistry = registry();
  if (startupRegistry !== null) {
    registerFengMember(startupRegistry, () => ({
      env: { ...fengModelEnv(fengModelLaunch('feng')), ...fengMemoryEnv() },
    }));
  }
  // 口吻检查的临时任务卡与脚本执行都借用基座的受控能力，不在插件里直接用 fs / child_process。
  const toneDeps =
    typeof ctx?.fs === 'function' &&
    resources?.exec !== null &&
    typeof resources?.exec === 'object' &&
    typeof resources.exec.run === 'function'
      ? { fs: ctx.fs({ allow: [tmpdir()] }), exec: resources.exec }
      : null;
  const groupRosters = new Map();
  // 定时任务插件到点经这个口子派活；宿主可以换一份实现（测试和离线补写用）。
  const scheduledDispatchTask =
    typeof resources?.dispatchTask === 'function' ? resources.dispatchTask : null;
  /** 风重启后对账只做一次：拿到任务中心状态后，把对不上会话的在做任务放回队里。 */
  let orphanRequeueStarted = false;
  /** 收到准备关停就一直保持收手：不领新活、不起新会话，手上这轮照跑完。 */
  let stoppingForShutdown = false;
  let lastReadOnlySnapshot = '';
  const queuedTaskTitles = new Map();
  let readOnlyStartedAt = null;
  let readOnlyDetails = [];
  const seenReadOnlyCards = new Set();
  const quotaBlockedMembers = new Set();

  /** 用 worktrees 插件现有 store 服务把 worktree 编号/任务号解析成工作副本路径。 */
  function worktreeCwdOf(worktree) {
    if (worktree === undefined || worktree === null || worktree === '') {
      return { ok: true, cwd: undefined };
    }
    const key = typeof worktree === 'string' ? worktree : '';
    if (key === '') {
      return { ok: false, message: '工作副本编号无效，任务未派发' };
    }
    const store = ctx[WORKTREES_STORE_SERVICE];
    if (store === null || typeof store !== 'object') {
      return { ok: false, message: `工作副本记录暂时不可用，任务未派发（编号：${key}）` };
    }
    let row = null;
    try {
      if (typeof store.getById === 'function') {
        row = store.getById(key);
      }
      if ((row === null || row === undefined) && typeof store.getByTask === 'function') {
        row = store.getByTask(key);
      }
      if ((row === null || row === undefined) && typeof store.list === 'function') {
        const rows = store.list();
        if (Array.isArray(rows)) {
          row =
            rows.find(
              (item) =>
                isRecord(item) &&
                (item['worktreePath'] === key || item['id'] === key || item['taskId'] === key),
            ) ?? null;
        }
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return { ok: false, message: `查看工作副本失败（原因：${reason}）` };
    }
    if (!isRecord(row) || typeof row['worktreePath'] !== 'string' || row['worktreePath'] === '') {
      return { ok: false, message: `找不到工作副本（编号：${key}），任务未派发` };
    }
    return { ok: true, cwd: row['worktreePath'] };
  }

  function hasRunningSessionFor(memberId) {
    return state.runningSessions.some(
      (session) =>
        session.memberId === memberId && session.status !== 'closed' && session.status !== 'idle',
    );
  }

  function quotaBlocked(memberId) {
    return quotaBlockedMembers.has(memberId);
  }

  function applyHealthReport(payload) {
    const report = isRecord(payload?.['report']) ? payload['report'] : {};
    const rows = Array.isArray(report['rows']) ? report['rows'] : [];
    const blocked = new Set();
    for (const row of rows) {
      if (!isRecord(row) || typeof row['id'] !== 'string') continue;
      const checks = Array.isArray(row['checks']) ? row['checks'] : [];
      if (
        checks.some(
          (check) => isRecord(check) && check['name'] === 'quota' && check['status'] === '有问题',
        )
      ) {
        blocked.add(row['id']);
      }
    }
    quotaBlockedMembers.clear();
    for (const memberId of blocked) quotaBlockedMembers.add(memberId);
    for (const memberId of new Set(
      [...blocked, ...state.deferredDispatches.values()].map((item) =>
        typeof item === 'string' ? item : item.config.memberId,
      ),
    )) {
      if (!quotaBlocked(memberId)) void drainDeferred(memberId);
    }
    emitState();
  }

  function emitState(extra = null) {
    ctx.emit(DISPATCH_STATE_EVENT, {
      type: DISPATCH_STATE_EVENT,
      pluginId: PLUGIN_ID,
      state: {
        ...viewState(state),
        ...(extra === null ? {} : extra),
        stall: centerDispatcher?.stall() ?? null,
        quotaWindows: quotaView(),
        skipped: (centerDispatcher?.skipped() ?? state.skipped)
          .slice(0, SKIPPED_STATE_LIMIT)
          .map((item) => ({ ...item })),
        selfRelease: selfRelease.view(),
        // 诊断用：意外退出计数（任务收口后清零），用例据此核对没有只加不删。
        unexpectedExits: Object.fromEntries(unexpectedExits),
      },
    });
  }

  /** 上一回报出去的停摆（空串表示没停摆）：停摆是 tick 末尾才定的，进出时各补发一次状态。 */
  let lastStallKey = '';

  function stallKeyOf(item) {
    const stall = item ?? null;
    return stall === null ? '' : `${stall.since}|${stall.reason}`;
  }

  /**
   * 跑一轮任务中心派活，再看停摆进没进出没出：state 的停摆只由派活那边在每轮末尾定，
   * 这一轮没派出件、也没新记的没派原因时没人发状态，所以进出停摆时这里补发一次，停摆没变就不发。
   */
  function reportStall() {
    const key = stallKeyOf(centerDispatcher?.stall?.());
    if (key === lastStallKey) return;
    lastStallKey = key;
    emitState();
  }

  function tickCenter() {
    if (centerDispatcher === null) return Promise.resolve();
    return Promise.resolve()
      .then(() => centerDispatcher.tick())
      .finally(reportStall);
  }

  function emitNotice(kind, message, details = [], taskId = '') {
    ctx.emit(DISPATCH_NOTICE_EVENT, {
      type: DISPATCH_NOTICE_EVENT,
      pluginId: PLUGIN_ID,
      kind,
      message,
      ...(details.length > 0 ? { details } : {}),
      // 认得出任务编号就带上：基座据此给管道推送填 taskId，只等这件活的人才会被叫醒。
      ...(taskId === '' ? {} : { taskId }),
      at: Date.now(),
    });
  }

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
      emitNotice('model_override', resolved.message);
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

  /** 发话前打点的回帧监听：挂着的都记在这，回帧、超时或卸载时收掉。 */
  const checkpointWatches = new Set();

  function emitWorktree(op, payload) {
    ctx.emit(WORKTREES_COMMAND_EVENT, { ...payload, op });
  }

  /** 发话轮数按任务记：同一件活每发一次话就算一轮，退回重说、接着做都接着涨。 */
  const promptRounds = new Map();
  function nextPromptRound(taskId) {
    const round = (promptRounds.get(taskId) ?? 0) + 1;
    promptRounds.set(taskId, round);
    return round;
  }

  /** 同一个目录在 Windows 上可能大小写、斜杠写法不同，比之前先规范一下。 */
  function samePath(left, right) {
    if (left === '' || right === '') return false;
    const a = resolve(left);
    const b = resolve(right);
    return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
  }

  /** 发话用的 cwd 是不是工作副本：按路径在 worktrees 存档里找那一行；原仓库、默认目录找不到，不打点。 */
  function worktreeRowForCwd(cwd) {
    if (cwd === '') return null;
    const store = ctx[WORKTREES_STORE_SERVICE];
    if (store === null || typeof store !== 'object') return null;
    try {
      if (typeof store.list === 'function') {
        const rows = store.list();
        if (Array.isArray(rows)) {
          return (
            rows.find((item) => isRecord(item) && samePath(str(item['worktreePath']), cwd)) ?? null
          );
        }
      }
      if (typeof store.getById === 'function') {
        const row = store.getById(cwd);
        if (isRecord(row)) return row;
      }
      if (typeof store.getByTask === 'function') {
        const row = store.getByTask(cwd);
        if (isRecord(row)) return row;
      }
    } catch {
      return null;
    }
    return null;
  }

  /** 检查点成没成要等 worktrees 回帧：挂一支一次性监听，失败帧到了发通知；超时没回帧就收掉。 */
  function watchCheckpointFailure(taskId, round) {
    let stop = null;
    let cancel = null;
    const settle = () => {
      cancel?.dispose?.();
      if (stop !== null) {
        checkpointWatches.delete(settle);
        stop();
        stop = null;
      }
    };
    stop = ctx.on(WORKTREES_STATE_EVENT, (payload) => {
      const state = isRecord(payload?.state) ? payload.state : {};
      if (state.op !== 'checkpoint') return;
      settle();
      const errors = Array.isArray(state.errors) ? state.errors : [];
      if (errors.length === 0) return;
      emitNotice(
        'checkpoint_failed',
        `「第 ${round} 轮开始前」恢复点没打上${taskId === '' ? '' : `（任务 ${taskId}）`}：${errors.join('；')}，这一轮照常发话`,
      );
    });
    checkpointWatches.add(settle);
    cancel = resources?.timer?.setTimeout?.(settle, CHECKPOINT_WATCH_TIMEOUT_MS);
  }

  /**
   * 会话的工作目录：acp-driver 发 session/env 时记一份。
   * 「回到这句之前」退文件要按它找工作副本，这里只留最近这几百个会话。
   */
  const sessionCwds = new Map();
  function rememberSessionCwd(payload) {
    const record = isRecord(payload) ? payload : {};
    const sessionId = str(record['sessionId']);
    if (sessionId === '') return;
    const cwd = str(record['cwd']);
    if (cwd === '') {
      sessionCwds.delete(sessionId);
      return;
    }
    sessionCwds.set(sessionId, cwd);
    while (sessionCwds.size > SESSION_CWD_LIMIT) {
      const oldest = sessionCwds.keys().next();
      if (oldest.done === true || typeof oldest.value !== 'string') break;
      sessionCwds.delete(oldest.value);
    }
  }

  /** 这个会话在哪干活：没收到过 session/env 就当不知道，退回文件时按不在工作副本里回。 */
  function cwdOfSession(sessionId) {
    if (sessionId === '') return '';
    return sessionCwds.get(sessionId) ?? '';
  }

  /** 等工作副本回一帧指定动作的状态；到点没回就当没等到（null），监听随手收掉。 */
  function waitWorktreesView(op, timeoutMs) {
    return new Promise((resolveWait) => {
      let finished = false;
      let stop = null;
      let timer = null;
      const settle = (view) => {
        if (finished) return;
        finished = true;
        if (typeof stop === 'function') stop();
        stop = null;
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
        resolveWait(view);
      };
      stop = ctx.on(WORKTREES_STATE_EVENT, (payload) => {
        const view = isRecord(payload?.['state']) ? payload['state'] : null;
        if (view === null || str(view['op']) !== op) return;
        settle(view);
      });
      timer = setTimeout(() => settle(null), timeoutMs);
    });
  }

  /** 发一条工作副本命令再等它的回帧：先挂监听后发，免得回帧早到漏掉。 */
  function emitWorktreeAndWait(op, payload, timeoutMs) {
    const waiting = waitWorktreesView(op, timeoutMs);
    emitWorktree(op, payload);
    return waiting;
  }

  /** 回帧里带回来的错：拼成一句，供退回文件写进「没能退回文件：原因」。 */
  function worktreeErrorsOf(view) {
    const errors = Array.isArray(view?.['errors']) ? view['errors'] : [];
    return errors.filter((item) => typeof item === 'string' && item !== '').join('；');
  }

  /**
   * 「回到这句之前」共用的第一段：只按 messageId 到所有工作副本里找发这句之前钉住的恢复点。
   * 只查，不发预览和撤回；查到给 id、标签和打点时间，查不到给一句大白话原因。
   * 会话工作目录只在内存，重启后就没了，所以不能拿它当必经之路：先在所有副本里按消息找；
   * 找不到时会话工作目录知道又不在副本里，回「没用工作副本」，否则照 worktrees 给的原因。
   */
  async function findRestorePoint(sessionId, messageId) {
    const found = await emitWorktreeAndWait(
      'findCheckpointForMessage',
      { messageId: str(messageId) },
      RESTORE_FIND_TIMEOUT_MS,
    );
    if (found === null) {
      return { ok: false, reason: '工作副本那边没回话，没找到这句的恢复点' };
    }
    const foundProblem = worktreeErrorsOf(found);
    if (foundProblem !== '') return { ok: false, reason: foundProblem };
    const anchor = isRecord(found['checkpointForMessage']) ? found['checkpointForMessage'] : null;
    const checkpointId = anchor === null ? '' : str(anchor['id']);
    if (checkpointId === '') {
      const cwd = cwdOfSession(str(sessionId));
      const row = cwd === '' ? null : worktreeRowForCwd(cwd);
      if (cwd !== '' && row === null) {
        return { ok: false, reason: '这个对话没用工作副本，不留恢复点' };
      }
      const reason = anchor === null ? '' : str(anchor['reason']);
      return { ok: false, reason: reason === '' ? '这句之前没有恢复点' : reason };
    }
    return {
      ok: true,
      checkpointId,
      label: str(anchor['label']),
      createdAt: typeof anchor['createdAt'] === 'number' ? anchor['createdAt'] : 0,
    };
  }

  /**
   * 「回到这句之前」退文件：先共用那段找恢复点，再照现有规矩预览、
   * 过审批卡撤回到那棵树；哪一步不成把原因照实写出来，文件不动。
   */
  async function rewindWorktree(sessionId, memberId, messageId) {
    const refuse = (reason) => ({ ok: false, reason: `没能退回文件：${reason}` });
    const found = await findRestorePoint(sessionId, messageId);
    if (found.ok !== true) return refuse(found.reason);
    const checkpointId = str(found['checkpointId']);
    const label = str(found['label']);
    const createdAt = typeof found['createdAt'] === 'number' ? found['createdAt'] : 0;
    const previewView = await emitWorktreeAndWait(
      'previewUndoCheckpoint',
      { id: checkpointId, memberId: str(memberId) },
      RESTORE_FIND_TIMEOUT_MS,
    );
    if (previewView === null) return refuse('预览没回话，文件没动');
    const previewProblem = worktreeErrorsOf(previewView);
    if (previewProblem !== '') return refuse(previewProblem);
    const preview = isRecord(previewView['undoPreview']) ? previewView['undoPreview'] : null;
    if (preview === null) return refuse('这个恢复点预览不出来，文件没动');
    if (preview['blocked'] === true) {
      const blockedReason = str(preview['reason']);
      return refuse(blockedReason === '' ? '这个恢复点里有撤不回的改动' : blockedReason);
    }
    const expectedCurrentTree = str(preview['expectedCurrentTree']);
    if (expectedCurrentTree === '') return refuse('预览没给出此刻的版本，文件没动');
    const undone = await emitWorktreeAndWait(
      'undoCheckpoint',
      { id: checkpointId, expectedCurrentTree },
      RESTORE_UNDO_TIMEOUT_MS,
    );
    if (undone === null) return refuse('撤回没回话，文件没动');
    const undoProblem = worktreeErrorsOf(undone);
    if (undoProblem !== '') return refuse(undoProblem);
    const notice = str(undone['notice']);
    if (notice.startsWith('没能撤回')) {
      return refuse(notice.slice('没能撤回：'.length) || '审批没通过，文件保持原样');
    }
    return { ok: true, label, createdAt };
  }

  /** checkpoint 回帧里挑刚打上的那条：同一副本里标签相同、最新的恢复点；挑不出来取这个副本最新的。 */
  function checkpointIdFromView(view, worktreeId, label) {
    const items = Array.isArray(view?.['checkpoints']) ? view['checkpoints'] : [];
    const createdAtOf = (item) => (typeof item['createdAt'] === 'number' ? item['createdAt'] : 0);
    let sameLabel = null;
    let newest = null;
    for (const item of items) {
      if (!isRecord(item) || str(item['worktreeId']) !== worktreeId) continue;
      if (newest === null || createdAtOf(item) > createdAtOf(newest)) newest = item;
      if (label === '' || str(item['label']) !== label) continue;
      if (sameLabel === null || createdAtOf(item) > createdAtOf(sameLabel)) sameLabel = item;
    }
    const picked = sameLabel ?? newest;
    return picked === null ? '' : str(picked['id']);
  }

  /**
   * 发话前给这句话钉恢复点：会话的工作目录在工作副本里才打，不在（含会话还没起、
   * 没收到 session/env）马上回一句原因和结果帧，一条 worktrees 命令都不发。在就先回一帧 pending，
   * 再发 worktrees checkpoint（带 messageId、label）等回帧，最后按 requestId 发一帧结果。
   */
  async function checkpointForMessage(sessionId, memberId, messageId, label, requestId) {
    const rid = str(requestId);
    const emitCheckpoint = (frame) => emitState({ checkpoint: { requestId: rid, ...frame } });
    const cwd = cwdOfSession(str(sessionId));
    const row = cwd === '' ? null : worktreeRowForCwd(cwd);
    if (row === null) {
      const result = { ok: false, reason: '这个对话没用工作副本，不留恢复点' };
      emitCheckpoint(result);
      return result;
    }
    const worktreeId = str(row['id']);
    const message = str(messageId);
    const labelText = str(label);
    emitCheckpoint({ pending: true });
    const view = await emitWorktreeAndWait(
      'checkpoint',
      {
        id: worktreeId,
        messageId: message,
        memberId: str(memberId),
        label: labelText,
      },
      RESTORE_FIND_TIMEOUT_MS,
    );
    if (view === null) {
      const result = { ok: false, reason: '工作副本那边没回话，恢复点没打上' };
      emitCheckpoint(result);
      return result;
    }
    const problem = worktreeErrorsOf(view);
    if (problem !== '') {
      const result = { ok: false, reason: problem };
      emitCheckpoint(result);
      return result;
    }
    const checkpointId = checkpointIdFromView(view, worktreeId, labelText);
    if (checkpointId === '') {
      const result = { ok: false, reason: '恢复点没打上' };
      emitCheckpoint(result);
      return result;
    }
    const result = { ok: true, checkpointId };
    emitCheckpoint(result);
    return result;
  }

  /** 发话前给在工作副本里干活的成员打一个检查点；打不上不挡活，回帧说没打上再补一条通知。 */
  function checkpointBeforePrompt(config) {
    const taskId = str(config?.taskId);
    const row = worktreeRowForCwd(str(config?.cwd));
    if (taskId === '' || row === null) return;
    const worktreeTaskId = str(row['taskId']);
    if (worktreeTaskId === '') return;
    const round = nextPromptRound(taskId);
    emitWorktree('checkpoint', {
      taskId: worktreeTaskId,
      label: `第 ${round} 轮开始前`,
      memberId: str(config?.memberId),
    });
    watchCheckpointFailure(taskId, round);
  }

  /** 任务中心续聊前也打点：轮数和普通派活记在同一处，按任务接着涨。 */
  function promptCheckpoint(payload) {
    checkpointBeforePrompt({
      taskId: payload?.taskId,
      cwd: payload?.worktreePath,
      memberId: payload?.memberId,
    });
  }

  /** 在不在岗：命令里带了（外壳从界面派活时带上）就照命令，没带就照外壳交来的名额；都没有算在岗。 */
  function dutyOf(record) {
    if (isRecord(record?.['duty'])) return record['duty'];
    return state.memberQuota?.duty ?? {};
  }

  /** 这个成员此刻在不在休息：名额里给它设了休息时段、此刻落在里面，就给出休到几点；否则 null。 */
  function restingUntil(memberId, now = Date.now()) {
    const rule = state.memberQuota?.members?.[memberId]?.rest ?? null;
    if (rule === null) return null;
    const status = restStatusAt(rule, now);
    return status?.resting === true ? status.until : null;
  }

  /** 交给任务中心挑成员用的在岗表：休息中的成员也当不在岗，这一件先给别人或等它休完。 */
  function centerDuty() {
    const duty = { ...(state.memberQuota?.duty ?? {}) };
    for (const memberId of Object.keys(state.memberQuota?.members ?? {})) {
      if (restingUntil(memberId) !== null) duty[memberId] = false;
    }
    return duty;
  }

  function emitTimelineNotice(sessionId, memberId, messageText, detail) {
    if (sessionId === '' || sessionId === 'idle') return;
    ctx.emit(GROUPS_COMMAND_EVENT, {
      op: 'message',
      sessionId,
      groupId: groupRosters.has(sessionId) ? sessionId : undefined,
      memberId,
      role: 'concurrency',
      text: messageText,
      detail,
      at: Date.now(),
    });
  }

  /** 并发上限：先照外壳交来的派活配置，没写的照设置里的兜底（只有 Marvis 有），再没有就 2。 */
  function limitOf(memberId) {
    const configured = state.memberQuota?.members?.[memberId]?.limit;
    if (Number.isInteger(configured) && configured > 0) return configured;
    return concurrencyLimit(settings, memberId, 2);
  }

  /** 到上限就留排队并提示；提示里的数字来自设置，文案不写死 2。 */
  async function tryDispatch(config, prompt) {
    const memberId = str(config.memberId, 'fake-member');
    const duty = dutyOf(config);
    if (duty[memberId] === false) {
      state.deferredDispatches.delete(config.taskId);
      emitNotice('duty_blocked', '点名的成员不在岗，这次没有派活');
      return false;
    }
    // 休息时段里不派新活：先排着，每 30 秒那一拍会再试，休完就派出去。
    const restUntil = restingUntil(memberId);
    if (restUntil !== null) {
      state.deferredDispatches.set(config.taskId, { config, prompt });
      if (config['resting'] !== true) {
        config['resting'] = true;
        emitNotice('rest', restMessage(memberLabel(memberId), restUntil));
        emitTimelineNotice(
          config.sessionId,
          memberId,
          restBlockedMessage(memberLabel(memberId), restUntil),
          { kind: 'rest', memberId, until: restUntil },
        );
      }
      return false;
    }
    config['resting'] = false;
    if (quotaBlocked(memberId)) {
      state.deferredDispatches.set(config.taskId, { config, prompt });
      if (config['quotaBlocked'] !== true) {
        config['quotaBlocked'] = true;
        emitNotice(
          'quota_blocked',
          `${memberLabel(memberId)} 的额度有问题，这件先排队，恢复后自动派`,
        );
      }
      return false;
    }
    config['quotaBlocked'] = false;
    const limit = limitOf(memberId);
    if (countRunningSessions(state.runningSessions, memberId) >= limit) {
      state.deferredDispatches.set(config.taskId, { config, prompt });
      if (config['limited'] !== true) {
        config['limited'] = true;
        emitNotice('concurrency', concurrencyMessage(memberLabel(memberId), limit));
        emitTimelineNotice(
          config.sessionId,
          memberId,
          concurrencyBlockedMessage(memberLabel(memberId), limit),
          { kind: 'concurrency', memberId, limit },
        );
      }
      return false;
    }
    config['limited'] = false;
    // 走 Magpie 的成员先探一下 Magpie 开没开：连不上就留着排队，不白白起一条会话再烧成卡住。
    // 先取地址（同步）：不走 Magpie 的成员一个 await 都不多花，派活照旧顺手。
    const magpieAddress = magpieAddressFor(memberId, config);
    if (magpieAddress !== '' && (await magpieDown(magpieAddress))) {
      state.deferredDispatches.set(config.taskId, { config, prompt });
      return false;
    }
    state.deferredDispatches.delete(config.taskId);
    try {
      await startAndPrompt(config, prompt);
    } catch (error) {
      // 起不来（Marvis 没启动、连不上、题目投不进去）：当场记失败、把中心那件放回队里，
      // 不把任务留在「在做」里干等看门狗。
      failMemberStart(config, memberId, error);
      return false;
    }
    return true;
  }

  /** 一个会话关闭后，把这家被挡下的任务按原顺序补派出去。 */
  async function drainDeferred(memberId) {
    if (stoppingForShutdown) return;
    for (const [taskId, deferred] of [...state.deferredDispatches]) {
      if (deferred.config.memberId !== memberId) {
        continue;
      }
      // 不在岗的成员照旧排着：tryDispatch 遇 duty 为 false 会把这件从待派队列删掉，等它回岗再说。
      if (dutyOf(deferred.config)[memberId] === false) {
        continue;
      }
      if (!(await tryDispatch(deferred.config, deferred.prompt))) {
        // 这一件被挡住只是它自己的事，后面那几件照排。
        continue;
      }
      state.deferredDispatches.delete(taskId);
    }
  }

  /**
   * 连接器插件给的 Gemini MCP 启动配置：command、参数、环境变量照搬 connectorLaunch；
   * 插件没装、服务还没起来、形状不对就是 null，不报错也不挡派活。
   */
  function geminiConnectorLaunch() {
    let service = undefined;
    const reflect = ctx['reflect'];
    if (isRecord(reflect) && typeof reflect['get'] === 'function') {
      try {
        service = reflect['get'](GEMINI_SERVICE);
      } catch {
        service = undefined;
      }
    }
    if (service === undefined) {
      try {
        service = ctx[GEMINI_SERVICE];
      } catch {
        service = undefined;
      }
    }
    if (!isRecord(service)) return null;
    let launch;
    try {
      launch = service['connectorLaunch'];
    } catch {
      return null;
    }
    if (!isRecord(launch)) return null;
    const command = typeof launch['command'] === 'string' ? launch['command'] : '';
    const args = Array.isArray(launch['args'])
      ? launch['args'].filter((item) => typeof item === 'string')
      : [];
    if (command === '' || (args[0] ?? '') === '') return null;
    return { command, args, env: isRecord(launch['env']) ? { ...launch['env'] } : {} };
  }

  /**
   * 连接器入口文件在不在：插件服务端不能直接碰 fs，走 ctx.fs 异步查一次、按入口路径缓存结论。
   * 查不到（没服务、越界、文件不在）一律当没有。
   */
  const geminiEntryReady = new Map();

  async function refreshGeminiEntry() {
    const launch = geminiConnectorLaunch();
    if (launch === null) {
      geminiEntryReady.clear();
      return;
    }
    const entry = launch.args[0];
    try {
      geminiEntryReady.set(
        entry,
        (await ctx.fs({ readonlyAllow: [entry] }).exists(entry)) === true,
      );
    } catch {
      geminiEntryReady.set(entry, false);
    }
  }

  /** 挂给成员和主会话的那一项：入口文件确认在才给；这一拍还没查到就先不挂，查到后下一次就带上。 */
  function geminiMcpServer() {
    const launch = geminiConnectorLaunch();
    if (launch === null) return null;
    if (geminiEntryReady.get(launch.args[0]) !== true) {
      void refreshGeminiEntry();
      return null;
    }
    return { name: 'gemini', ...launch };
  }

  function mcpServersFor(payload) {
    const port = str(payload?.['basePort'], process.env['FENG_BASE_PORT'] ?? '');
    const token = str(payload?.['baseToken'], process.env['FENG_BASE_TOKEN'] ?? '');
    const role = taskMcpRoleOf(payload);
    const executor = role === 'executor';
    // 主会话（群里被设为主会话的成员）和管家群里的风（指挥）：拿完整的调度工具，身份交给任务中心认。
    const scheduler = role === 'scheduler';
    // 管家群里的风是管家：多给它读日志、跑体检、改设置（要你确认）这些修复工具，卡挂在这个会话里。
    const butler =
      payload?.['groupId'] === BUTLER_GROUP_ID && str(payload?.['memberId']) === 'feng';
    const servers = [
      {
        name: state.mcpServerName,
        command: process.execPath,
        args: [join(resources.pluginDir, 'mcp', 'server.mjs')],
        env: {
          FENG_BASE_PORT: port,
          FENG_BASE_TOKEN: token,
          // 任务中心派出去的会话只当辅助蜂群：工具只剩看任务卡、报卡住、报一声还在做；
          // 指挥拿全表，风命令行按 FENG_TASK_ROLE 拼指挥规矩，对话编号交给任务中心认。
          ...(executor || scheduler
            ? {
                FENG_TASK_ROLE: role,
                FENG_MEMBER_ID: str(payload?.['memberId']),
                FENG_SESSION_ID: str(payload?.['sessionId']),
                ...(scheduler ? { FENG_CONVERSATION_ID: str(payload?.['conversationId']) } : {}),
              }
            : {}),
          ...(butler
            ? {
                FENG_BUTLER_TOOLS: '1',
                FENG_SESSION_ID: str(payload?.['sessionId']),
                FENG_CONVERSATION_ID: str(payload?.['conversationId']),
              }
            : {}),
        },
      },
    ];
    // 群聊里直接对话的成员、主会话、管家都经连接器用 Gemini；任务中心派出去的辅助蜂群不挂，省内存。
    if (!executor) {
      const gemini = geminiMcpServer();
      if (gemini !== null) servers.push(gemini);
    }
    // 状态里亮出来的是主脑那一份；辅助蜂群那份只给它自己的会话，不盖掉主脑的。
    if (!executor && !scheduler) setMcpServers(state, servers);
    return servers;
  }

  /**
   * 用户给风选的模型（基座内存里的那份）：管家群里的风先用管家那一位，没选再用风这个成员的；
   * 都没选或取不到就是 null，风走默认。
   */
  function fengModelLaunch(role = 'feng') {
    try {
      const service = ctx[FENG_MODEL_LAUNCH_SERVICE];
      if (typeof service?.get !== 'function') return null;
      const own = service.get(role) ?? null;
      return own ?? (role === 'butler' ? (service.get('feng') ?? null) : null);
    } catch {
      return null;
    }
  }

  /** 这张卡照的任务中心那件：按编号找，没编号就按会话号找；没挂中心返回 null。 */
  function centerCardTaskOf(config) {
    const center = centerOf();
    if (center === null) return null;
    const found = centerTaskOf(center, str(config['taskId']));
    if (isRecord(found)) return found;
    if (typeof center['view'] !== 'function') return null;
    try {
      const sessionId = str(config['sessionId']);
      return (
        (center['view']()?.tasks ?? []).find(
          (item) =>
            isRecord(item) && isRecord(item['claim']) && item['claim']?.['sessionId'] === sessionId,
        ) ?? null
      );
    } catch {
      return null;
    }
  }

  /** startAndPrompt 拼卡首规矩用的范围：中心里找得到这件就按中心的只读/写范围，找不到按 config 带上算，再没有就当有写范围。 */
  function cardRuleScopeOf(config) {
    const found = centerCardTaskOf(config);
    const centerWriteScope =
      isRecord(found) && Array.isArray(found['writeScope']) ? found['writeScope'] : null;
    return {
      readOnly: (isRecord(found) && found['readOnly'] === true) || config.readOnly === true,
      writeScope:
        centerWriteScope ?? (Array.isArray(config.writeScope) ? config.writeScope : ['*']),
    };
  }

  /**
   * 发卡前核字段：只核挂在任务中心上的那件（卡首规矩照它写，中心字段才作数）；
   * 没挂中心的是经 dispatch_task 直派，写范围和怎么验在发布那一步已经核过，占位怎么验只给它用。
   * 中心那件非只读却没写范围、或没写怎么验，就不发卡，别让成员照着空范围整仓做。
   */
  function centerCardFieldProblemOf(config) {
    const found = centerCardTaskOf(config);
    if (!isRecord(found)) return '';
    const missing = [];
    if (found['readOnly'] !== true) {
      const scope = Array.isArray(found['writeScope']) ? found['writeScope'] : [];
      if (scope.length === 0) missing.push('改哪些文件（只读的活写 readOnly）');
    }
    if (str(found['verify']) === '') missing.push('怎么验');
    return missing.length === 0 ? '' : `任务写得不够清楚，不能发卡：缺${missing.join('、')}`;
  }

  /** 等成员回话多久：默认 100 秒（Marvis 拉起窗口最多等一分钟），单测经 resources 调小。 */
  const startAckTimeoutMs = durationFromResources('startAckTimeoutMs', 100_000);

  /**
   * 成员自己拉起会话、不发进程的（Marvis 这类，成员定义里写了 startAck）：派活要等它回话，
   * 收到带对话编号的在跑帧才算题目真的投出去了，核实过才算进行中。
   */
  function memberNeedsStartAck(memberId) {
    const members = registry();
    if (members === null || typeof members['get'] !== 'function') return false;
    try {
      return members.get(memberId)?.['startAck'] === true;
    } catch {
      return false;
    }
  }

  /**
   * 等成员确认这一件真的开始了：收到带对话编号的在跑帧就通过；
   * 成员报起不来（attention 里 reason 是 aborted）当场带着原因失败，并标上 handled——
   * 那条 attention 自己已经记过失败、把任务放回队里，调用方不再记第二笔。
   * 到点没回话按没起来算，不把任务挂在「在做」里干等。
   */
  function waitMemberStartAck(sessionId) {
    return new Promise((resolve, reject) => {
      let settled = false;
      let timer = null;
      const stops = [];
      const finish = (error) => {
        if (settled) return;
        settled = true;
        if (timer !== null) clearTimeout(timer);
        for (const stop of stops) {
          try {
            stop();
          } catch {
            // 监听已经没了
          }
        }
        if (error === null) resolve();
        else reject(error);
      };
      stops.push(
        ctx.on(ACP_STATE_EVENT, (payload) => {
          const record = isRecord(payload) ? payload : {};
          if (str(record['sessionId']) !== sessionId) return;
          const state = isRecord(record['state']) ? record['state'] : {};
          // 收到题目才算：带对话编号的在跑帧。
          if (str(record['status']) === 'running' && str(state['conversationId']) !== '') {
            finish(null);
          }
        }),
      );
      stops.push(
        ctx.on(MEMBER_ATTENTION_EVENT, (payload) => {
          const record = isRecord(payload) ? payload : {};
          if (str(record['sessionId']) !== sessionId) return;
          if (str(record['reason']) !== 'aborted') return;
          const text = [str(record['title']), str(record['body'])]
            .filter((item) => item !== '')
            .join('：');
          const error = new Error(text === '' ? '成员没起来' : text);
          error['memberStartHandled'] = true;
          finish(error);
        }),
      );
      timer = globalThis.setTimeout(() => {
        finish(new Error('没回话，会话没起来'));
      }, startAckTimeoutMs);
      timer?.unref?.();
    });
  }

  /**
   * 成员没起来：当场记一笔派活失败（dispatch_task 的回执据此回 failed 带原因）、把中心那件放回队里、
   * 会话标成已关让出名额，不留在「在做」里干等看门狗。attention 那条路已经收过口的不再记第二笔。
   */
  function failMemberStart(config, memberId, error) {
    const sessionId = str(config.sessionId);
    sessionsGivenMemory.delete(sessionId);
    emitAcp('close', { sessionId, memberId });
    // 报 aborted 那条路已经记过失败，但名额要在这里放：先标已关再返回，
    // 别让等回话时收到 abort 的会话一直挂在「在做」里占着成员名额。
    upsertRunningSession(state, { sessionId, memberId, status: 'closed' });
    emitState();
    if (isRecord(error) && error['memberStartHandled'] === true) return;
    const detail = error instanceof Error ? error.message : String(error ?? '');
    const reason = detail === '' ? '没起来，没拿到原因' : detail;
    forgetSessionAlive(sessionId);
    // 会话登记也一并撤掉：没起来的会话没有进程，留着下次启动会被当成还在跑。
    if (removeSessionRegistry(sessionRegistry, sessionId)) void saveSessionRegistry();
    const mirror = centerMirror.get(sessionId);
    const taskId = mirror === undefined ? str(config.taskId) : mirror.taskId;
    if (mirror !== undefined) centerMirror.delete(sessionId);
    recordDispatchFailure(state, { taskId, memberId, reasons: [reason] });
    const center = centerOf();
    if (center !== null && mirror !== undefined) {
      const putBack = center['reassign']?.(SCHEDULER_ACTOR, { taskId, memberId: '' });
      if (putBack?.ok !== true) {
        noteCenterStep(
          center,
          taskId,
          mirror.title,
          'dispatch_reassign_failed',
          `放回队里没成：${str(putBack?.error, '没回应')}`,
        );
      }
    }
    const fieldBlocked = isRecord(error) && error['fieldBlocked'] === true;
    emitNotice(
      fieldBlocked ? 'dispatch_rules_blocked' : 'center_lost',
      fieldBlocked
        ? `这件不发卡：${detail}`
        : `${memberLabel(memberId)} 没起来，这件放回队里：${reason}`,
      [],
      taskId,
    );
  }

  async function startAndPrompt(config, prompt) {
    if (stoppingForShutdown) return;
    // 发卡前核一遍挂中心的那件：字段不齐不发卡，也不塞一张范围为空的卡给成员。
    const cardFieldProblem = centerCardFieldProblemOf(config);
    if (cardFieldProblem !== '') {
      const blocked = new Error(cardFieldProblem);
      blocked['fieldBlocked'] = true;
      throw blocked;
    }
    const memberId = str(config.memberId, 'fake-member');
    // 成员自己拉起会话的（Marvis）：先把等回话的耳朵挂上再发话，免得回帧比监听先到。
    const startAck = memberNeedsStartAck(memberId)
      ? waitMemberStartAck(str(config.sessionId))
      : null;
    const scope = cardRuleScopeOf(config);
    const cardText = await cardWithRules(memberId, prompt, {
      cwd: config.cwd,
      exists: (path) => ctx.fs({ readonlyAllow: [config.cwd] }).exists(path),
      readOnly: scope.readOnly,
      writeScope: scope.writeScope,
    });
    // 起会话前核一次入口文件：连接器没装好或被删了就不挂，别让成员带个起不来的 MCP。
    if (str(config?.['mcpRole']) !== 'executor') await refreshGeminiEntry();
    const servers = mcpServersFor(config);
    const logFile =
      fileFor(config.logFile, memberId) ||
      (typeof config.logFile === 'string' ? config.logFile : '');
    const pidFile =
      fileFor(config.pidFile, memberId) ||
      (typeof config.pidFile === 'string' ? config.pidFile : '');
    const members = registry();
    if (memberId === FENG_MEMBER_ID && members !== null) {
      const role = config.groupId === BUTLER_GROUP_ID ? 'butler' : 'feng';
      // 话和会话编号经 ACP 交给风，启动配置里只有它用哪个模型。
      registerFengMember(members, () => ({
        env: { ...fengModelEnv(fengModelLaunch(role)), ...fengMemoryEnv() },
      }));
    }
    // 发话前给在工作副本里干活的成员打检查点：标签记第几轮；打不上不挡活。
    checkpointBeforePrompt(config);
    emitAcp('start', {
      sessionId: config.sessionId,
      memberId,
      allowSubSessions: config.allowSubSessions === true,
      logFile,
      pidFile,
      mcpServers: servers,
      // 成员自己也挡并发（Marvis 插件），交给它同一个上限，两边不会一个放一个挡。
      limit: limitOf(memberId),
      ...(typeof config.cwd === 'string' && config.cwd !== '' ? { cwd: config.cwd } : {}),
      ...withDraftMode(launchOverridesFor(config, memberId), config, memberId),
    });
    noteSessionStarted(config);
    // 同一条成员会话只在头一件活带规则和记忆：后面接着在这条会话里做的，成员早读过，不再塞一遍。
    const firstText = sessionsGivenMemory.has(config.sessionId)
      ? null
      : firstMessageWithMemory(config, memberId, cardText);
    sessionsGivenMemory.add(config.sessionId);
    emitAcp('prompt', {
      sessionId: config.sessionId,
      memberId,
      text: cardText,
      ...(firstText === null ? {} : { firstText }),
    });
    if (startAck !== null) {
      // 核实会话真起来了、题目真投进去了；没起来就在这一处抛给调用方，不把它当进行中。
      await startAck;
    }
    // 起了会话就挂上静默探测的按需定时器：没有会话时它是空的，不占周期。
    armSessionScan();
  }

  /** 这次运行里已经带过规则和记忆的成员会话（应用重启后，头一件活会再带一次）。 */
  const sessionsGivenMemory = new Set();

  /**
   * 记忆插件拼的新对话第一条（勾了「新对话带上规则」就带规则，再带群记忆、成员私有记忆）。
   * 装载顺序不按依赖排，运行时经 reflect 再取一次；记忆插件关着、取不到或什么都没带上，就是 null，照发原话。
   */
  /** 记忆插件给派活用的那份服务；记忆插件没装、没起来就是 undefined。 */
  function memoryComposeService() {
    let service = undefined;
    const reflect = ctx['reflect'];
    if (isRecord(reflect) && typeof reflect['get'] === 'function') {
      try {
        service = reflect['get'](MEMORY_COMPOSE_SERVICE);
      } catch {
        service = undefined;
      }
    }
    if (service === undefined) {
      try {
        service = ctx[MEMORY_COMPOSE_SERVICE];
      } catch {
        service = undefined;
      }
    }
    return service;
  }

  /**
   * 交给风这个成员的「我的」：里面的「技能」进它的技能索引，「MCP」里打开着的接给它。
   * 还没接上记忆文件夹、记忆插件没起来就什么都不带，风照旧只用自带的。
   */
  function fengMemoryEnv() {
    const service = memoryComposeService();
    if (!isRecord(service) || typeof service['homeDir'] !== 'function') return {};
    let home;
    try {
      home = str(service['homeDir']());
    } catch {
      return {};
    }
    if (home === '') return {};
    return {
      [EXTRA_SKILL_DIRS_ENV]: join(home, MEMORY_SKILLS_DIR_NAME),
      [USER_MCP_DIR_ENV]: join(home, MEMORY_MCP_DIR_NAME),
    };
  }

  function firstMessageWithMemory(config, memberId, prompt) {
    const service = memoryComposeService();
    if (!isRecord(service) || typeof service['firstMessage'] !== 'function') return null;
    try {
      const text = service['firstMessage']({
        groupId: str(config.groupId),
        memberId,
        taskText: prompt,
      });
      return typeof text === 'string' && text !== '' ? text : null;
    } catch {
      return null;
    }
  }

  /**
   * 派活规则服务；规则插件和派活插件的装载顺序不按依赖排序，所以运行时经 reflect 再取一次。
   * 没有或不能用时返回 null，调用方照旧按请求里的成员和模型派活。
   */
  function dispatchRulesService() {
    let service = undefined;
    const reflect = ctx['reflect'];
    if (isRecord(reflect) && typeof reflect['get'] === 'function') {
      try {
        service = reflect['get'](DISPATCH_RULES_SERVICE);
      } catch {
        service = undefined;
      }
    }
    if (service === undefined) {
      try {
        service = ctx[DISPATCH_RULES_SERVICE];
      } catch {
        service = undefined;
      }
    }
    return isRecord(service) && typeof service['plan'] === 'function' ? service : null;
  }

  /** 在跑数按成员数：已关闭或空闲的会话不算占名额。 */
  function runningCountsByMember() {
    const counts = {};
    for (const session of state.runningSessions) {
      if (!isRecord(session)) {
        continue;
      }
      const status = str(session['status']);
      if (status === 'closed' || status === 'idle') {
        continue;
      }
      const memberId = str(session['memberId'], 'fake-member');
      counts[memberId] = (counts[memberId] ?? 0) + 1;
    }
    return counts;
  }

  /**
   * 任务中心右栏用的逐成员名额快照（只读）：上限、在跑数、空着原因，现算不落盘、不对外写。
   * 成员来源：配置里的成员、在岗表、在跑的、额度有问题的。
   */
  function memberCapacity() {
    const running = runningCountsByMember();
    const members = new Set([
      ...Object.keys(state.memberQuota?.members ?? {}),
      ...Object.keys(state.memberQuota?.duty ?? {}),
      ...Object.keys(running),
      ...quotaBlockedMembers,
    ]);
    return [...members].map((id) => ({
      id,
      limit: limitOf(id),
      running: running[id] ?? 0,
      reason: memberIdleReason(id),
    }));
  }

  /** 空着原因：额度问题优先，再休息、不在岗、内存不够；都没有给空串。 */
  function memberIdleReason(memberId) {
    if (quotaBlocked(memberId)) return 'quota';
    if (restingUntil(memberId) !== null) return 'rest';
    if (state.memberQuota?.duty?.[memberId] === false) return 'offDuty';
    if (
      state.dispatchFailures.some(
        (failure) =>
          failure.memberId === memberId &&
          Array.isArray(failure.reasons) &&
          failure.reasons.includes('memory_low'),
      )
    ) {
      return 'memory';
    }
    return '';
  }

  /** 把请求原样交给派活规则算方案；算不出来返回 null，由调用方回退到旧行为并提示。 */
  function planOf(record, text) {
    const service = dispatchRulesService();
    if (service === null) {
      emitNotice('dispatch_rules_missing', '派活规则服务不可用，这次照旧按请求里的成员和模型派活');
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
          effort: str(record['effort']),
          duty: dutyOf(record),
        },
        runningCountsByMember(),
      );
    } catch (error) {
      emitNotice(
        'dispatch_rules_missing',
        `派活规则服务算方案时出错，这次照旧派活：${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    }
    if (!isRecord(result)) {
      emitNotice('dispatch_rules_missing', '派活规则服务没有给出方案，这次照旧派活');
      return null;
    }
    return {
      memberId: str(result['memberId']),
      model: str(result['model']),
      effort: str(result['effort']),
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

  async function dispatchTask(payload) {
    if (stoppingForShutdown) return;
    const record = isRecord(payload) ? payload : {};
    // 标题是占位词或空白就不入队：旧任务队列里那几条「x」「test」是这么来的（docs/诊断/右栏执行中排队任务中心数据乱与不刷新.md）。
    const titleProblem = titleProblemOf(record['title']);
    if (titleProblem !== '') {
      emitNotice('tone_blocked', titleProblem);
      emitState();
      return;
    }
    const taskId = str(record['taskId'], `task-${Date.now()}`);
    const sessionId = str(record['sessionId'], `m9-${taskId}`);
    // 中心里已经有这件（按编号派）：字段不齐当场回失败，不领下来再让成员照空范围做。
    const cardFieldProblem = centerCardFieldProblemOf({ taskId, sessionId });
    if (cardFieldProblem !== '') {
      recordDispatchFailure(state, {
        taskId,
        memberId: str(record['memberId']),
        reasons: [cardFieldProblem],
      });
      emitNotice('dispatch_rules_blocked', cardFieldProblem);
      emitState();
      return { ok: false, error: cardFieldProblem };
    }
    const text = str(record['text']);
    const rulePlan = planOf(record, text);
    const requestedMemberId = str(record['memberId']);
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
      recordDispatchFailure(state, {
        taskId,
        memberId: requestedMemberId,
        ruleId: rulePlan?.ruleId ?? '',
        reasons: rulePlan?.reasons ?? [],
      });
      emitTaskBoard('queue', {
        taskId,
        title: str(record['title'], '未命名任务'),
        groupId: str(record['groupId'], 'unknown'),
        memberIds: requestedMemberId === '' ? [] : [requestedMemberId],
        sessionIds: [sessionId],
        text,
        createdAt: Date.now(),
        status: 'failed',
        failureReason,
      });
      // 没派成也在任务中心记一件再作废：看得见「这件派过、没派出去、为什么」。
      const failedMirror = publishToCenter(record, taskId, sessionId, requestedMemberId);
      if (failedMirror !== null && failedMirror['ok'] !== false) {
        centerMirror.delete(sessionId);
        centerOf()?.['cancel']?.(SCHEDULER_ACTOR, {
          taskId: failedMirror.taskId,
          reason: failureReason,
          fromDispatch: true,
        });
      }
      emitNotice('dispatch_rules_blocked', failureReason);
      emitState();
      return;
    }
    const plannedMemberId =
      requestedMemberId !== ''
        ? requestedMemberId
        : rulePlan === null
          ? 'fake-member'
          : ruleMemberId;
    // 命令带着会话进程号：成员进程已经起来了，登记连同创建时刻当场写，报卡死的事件紧跟着来也认得出；
    // 后面中心那步收不收这件纸面活，都不影响这条会话的进程要能被整棵结束。
    const knownPid = Number(record['pid']);
    if (Number.isInteger(knownPid) && knownPid > 0) {
      noteSessionStarted({ taskId, sessionId, memberId: plannedMemberId, pid: knownPid });
    }
    const plannedModel = rulePlan === null ? record['model'] : str(rulePlan.model) || undefined;
    const plannedEffort = rulePlan === null ? record['effort'] : str(rulePlan.effort) || undefined;
    const plannedAllowSubSessions =
      requestedMemberId === '' && rulePlan !== null && rulePlan.allowSubSessions === true;
    const worktreeCwd = worktreeCwdOf(record['worktree']);
    if (!worktreeCwd.ok) {
      emitNotice('worktree_missing', worktreeCwd.message);
      emitState();
      return;
    }
    const decisionInput = record['decision'];
    const decisionRecord = isRecord(decisionInput) ? decisionInput : null;
    const decisionId =
      decisionRecord === null ? '' : str(decisionRecord['decisionId'], `gate-${taskId}`);
    const tone = await checkToneCard(text, {
      scriptPath: state.toneCheck.scriptPath,
      ...(toneDeps === null ? {} : { deps: toneDeps }),
    });
    state.toneCheck.lastProblem = tone.problems.join('；');
    if (!tone.ok) {
      emitNotice('tone_blocked', `派活被口吻检查挡下：${state.toneCheck.lastProblem}`);
      emitState();
      return;
    }
    if (decisionInput !== undefined) {
      const checked = validateDecision(decisionInput);
      if (!checked.ok) {
        recordDecisionRejection(state, checked.error);
        emitNotice('decision_invalid', checked.error);
        emitState();
        return;
      }
      state.pendingDispatches.set(taskId, {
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
    emitTaskBoard('queue', {
      taskId,
      title: str(record['title'], '未命名任务'),
      groupId: str(record['groupId'], 'unknown'),
      memberIds: Array.isArray(record['memberIds']) ? record['memberIds'] : [],
      sessionIds: [sessionId],
      text,
      createdAt: Date.now(),
    });
    // 旧队列照发，同时也往任务中心记一件，成员做完或失败时它跟着变。
    const centerMirrorOfTask = publishToCenter(record, taskId, sessionId, plannedMemberId);
    if (centerMirrorOfTask !== null && centerMirrorOfTask['ok'] === false) {
      // 中心不让接（依赖没通过、文件撞车这类）：当场回失败带原因，不起成员会话。
      // 记进 dispatchFailures，dispatchOutcome 就会回 failed 带原因，不再是一句 sent。
      const centerReason = str(centerMirrorOfTask['error'], '任务中心不让接这件');
      recordDispatchFailure(state, {
        taskId,
        memberId: plannedMemberId,
        ruleId: rulePlan === null ? '' : rulePlan.ruleId,
        reasons: [centerReason],
      });
      emitState();
      return { ok: false, error: centerReason };
    }
    if (centerMirrorOfTask !== null) markCenterDoing(centerMirrorOfTask);
    emitTaskBoard('staticContext', { taskId, sessionId });
    emitTaskBoard('dynamicContext', { taskId, sessionId, text: `派活前取动态层：${taskId}` });
    if (decisionInput !== undefined) {
      emitTaskBoard('decision', {
        taskId,
        decisionId,
        ...decisionRecord,
      });
      emitNotice('decision_invalid', `任务 ${taskId} 的决策门未决，任务保持阻塞`);
      emitState();
      return;
    }
    const config = {
      taskId,
      sessionId,
      memberId: plannedMemberId,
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
      writeScope: centerWriteScope(record, record['readOnly'] === true),
      readOnly: record['readOnly'] === true,
      verify: str(record['verify']),
    };
    const prompt = `【任务卡】${str(record['title'], '未命名任务')}\n${text}`;
    if (rulePlan !== null) {
      const dispatchRecord = recordDispatchPlan(state, {
        taskId,
        memberId: config.memberId,
        model: str(config.model),
        effort: str(config.effort),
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
      state.deferredDispatches.set(taskId, { config, prompt });
      emitNotice(
        'dispatch_rules_queued',
        `派活规则判定排队，这次先不派：${reasonTextOf(rulePlan)}`,
      );
      emitState();
      return;
    }
    await tryDispatch(config, prompt);
    emitState();
  }

  async function dualDispatch(payload) {
    if (stoppingForShutdown) return;
    const record = isRecord(payload) ? payload : {};
    const taskId = str(record['taskId'], `dual-${Date.now()}`);
    const requested = Array.isArray(record['memberIds'])
      ? record['memberIds'].filter((item) => typeof item === 'string' && item !== '')
      : [];
    const memberIds = [...new Set(requested)];
    const duty = dutyOf(record);
    if (memberIds.some((memberId) => duty[memberId] === false)) {
      emitNotice('duty_blocked', '双方案需要两个在岗成员，这次没有派活');
      emitState();
      return;
    }
    const repoPath = str(record['repoPath']);
    if (memberIds.length !== 2 || repoPath === '') {
      emitNotice(
        'decision_invalid',
        '同时对比两套方案需要选两位不同的群成员，并指定一个文件夹位置',
      );
      emitState();
      return;
    }
    const title = str(record['title'], '未命名任务');
    const text = str(record['text']);
    const targetBranch = str(record['targetBranch'], 'main');
    const decisionId = str(record['decisionId'], `dual-gate-${taskId}`);
    const childTaskIds = memberIds.map((memberId) => `${taskId}-${memberId}`);
    state.dualPlans.set(taskId, {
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
    const center = centerOf();
    const goal = text === '' ? title : text;
    const childReadOnly = record['readOnly'] === true;
    if (center !== null && typeof center['propose'] === 'function') {
      center['propose'](SCHEDULER_ACTOR, {
        id: taskId,
        title,
        goal,
        container: true,
        repoPath,
        notes: `双方案：${memberIds
          .map((memberId) => memberLabel(memberId))
          .join('、')} 各出一版，两份交回后由主助手拍板；旧任务队列编号 ${taskId}`,
        taskType: '双方案',
        fromDispatch: true,
      });
    }
    emitTaskBoard('queue', {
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
      emitWorktree('create', {
        taskId: childTaskId,
        repoPath,
        targetBranch,
        memberId,
      });
      if (center !== null && typeof center['publish'] === 'function') {
        const childTitle = `【双方案】${title} · ${memberLabel(memberId)} 的方案`;
        const childPublished = center['publish'](SCHEDULER_ACTOR, {
          id: childTaskId,
          parentId: taskId,
          title: childTitle,
          goal,
          repoPath,
          readOnly: childReadOnly,
          // 两份方案各在自己那套工作副本里做，写范围分开记，免得中心当成撞文件。
          writeScope: childReadOnly ? [] : [childTaskId],
          steps: [`按 ${memberLabel(memberId)} 的思路做一版`],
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
          centerMirror.set(`dual-${taskId}-${memberId}`, mirror);
          markCenterDoing(mirror);
        }
      }
      void tryDispatch(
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
        `【双方案】${title}\n${text}\n请按 ${memberLabel(memberId)} 的思路做一版。`,
      );
    }
    emitState();
  }

  function compareDualPlans(payload) {
    const record = isRecord(payload) ? payload : {};
    const taskId = str(record['taskId']);
    const plan = state.dualPlans.get(taskId);
    if (plan === undefined) {
      emitNotice('decision_invalid', `找不到双方案任务：${taskId}`);
      emitState();
      return;
    }
    plan['targetBranch'] = str(record['targetBranch'], plan['targetBranch']);
    for (const childTaskId of plan['childTaskIds']) {
      emitWorktree('diff', { taskId: childTaskId, targetBranch: plan['targetBranch'] });
    }
    emitState();
  }

  function runOperation(payload) {
    const record = isRecord(payload) ? payload : {};
    const command = str(record['command']);
    const paths = Array.isArray(record['paths']) ? record['paths'] : [];
    // 不信调用方自报 kind：命令与管道过滤都只放行穷举出的只读子集，拿不准一律按写处理。
    const kind = isReadOnlyCommand(command, paths, record['kind']) ? 'read' : 'write';
    if (kind === 'write' && state.readOnly) {
      const approvalId = `ap-m9-${state.seq + 1}`;
      const approvalTaskId = `${str(record['taskId'], 'task-readonly')}-${approvalId}`;
      ctx.emit(APPROVAL_COMMAND_EVENT, {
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
      recordOperation(state, { kind, command, allowed: false, approvalId });
    } else {
      recordOperation(state, { kind, command, allowed: true, approvalId: '' });
    }
    emitState();
  }

  function resolveDualPlan(record) {
    const decisionId = str(record['decisionId']);
    const optionId = str(record['optionId']);
    let plan = null;
    for (const candidate of state.dualPlans.values()) {
      if (candidate['decisionId'] === decisionId) {
        plan = candidate;
        break;
      }
    }
    if (plan === null) {
      return;
    }
    state.dualPlans.delete(plan['taskId']);
    const selected = plan['memberIds'].includes(optionId) ? optionId : '';
    if (selected === '') {
      emitNotice('decision_invalid', '两套方案都没选中，工作副本里的内容原样保留');
      return;
    }
    for (const memberId of plan['memberIds']) {
      const childTaskId = `${plan['taskId']}-${memberId}`;
      emitWorktree(memberId === selected ? 'merge' : 'discard', {
        taskId: childTaskId,
        targetBranch: plan['targetBranch'],
      });
    }
    const discarded = plan['memberIds'].find((memberId) => memberId !== selected) ?? '';
    emitNotice('plan_merged', `已并回 ${memberLabel(selected)} 的方案`);
    emitNotice('plan_discarded', `已放弃 ${memberLabel(discarded)} 的方案，并清理了它的工作副本`);
  }

  /** 群消息先过点名解析；同一句去掉点名后的正文发给解析出来的每个成员。 */
  async function groupMessage(payload) {
    const record = isRecord(payload) ? payload : {};
    const groupId = str(record['groupId']);
    const text = str(record['text']);
    const members = Array.isArray(record['members'])
      ? record['members']
      : (groupRosters.get(groupId) ?? []);
    // 群名单优先，注册表补在后面；同一编号只认第一次出现的那份。
    const memberRegistry = registry();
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
    ctx.emit(GROUPS_COMMAND_EVENT, {
      op: 'message',
      sessionId: str(record['sessionId'], 'idle'),
      groupId,
      text: parsed.text,
      memberId: str(record['memberId'], 'main-brain'),
      at: Date.now(),
    });
    const baseSessionId = str(record['sessionId'], `m18-${groupId || 'group'}`);
    const duty = dutyOf(record);
    const onDutyIds = parsed.memberIds.filter((memberId) => duty[memberId] !== false);
    if (onDutyIds.length < parsed.memberIds.length) {
      emitNotice('duty_blocked', '点名的成员不在岗，这次没有派活给他');
    }
    for (const [index, memberId] of onDutyIds.entries()) {
      const sessionId =
        baseSessionId.includes('{memberId}') || baseSessionId.includes('*')
          ? baseSessionId.replaceAll('{memberId}', memberId).replaceAll('*', memberId)
          : `${baseSessionId}-${memberId}`;
      void tryDispatch(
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
    for (const [sessionId, mirror] of centerMirror) {
      if (mirror.taskId !== taskId) continue;
      return { sessionId, memberId: mirror.memberId, title: mirror.title };
    }
    const center = centerOf();
    const task = centerTaskOf(center, taskId);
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
    for (const entry of sessionRegistry) {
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
      emitNotice('task_center', '停下要指明是哪一件：命令里没带任务编号');
      return { ok: false, error: '没带任务编号' };
    }
    const center = centerOf();
    const found = sessionOfTask(taskId, str(record['sessionId']));
    let stop = 'none';
    if (found !== null) {
      // 先清镜像再发停止：随后那条关闭回帧就不会把这件按失败作废。
      centerMirror.delete(found.sessionId);
      // 这一次关闭是本程序叫停的：退出照常记，但不算意外断。
      suppressedExits.add(found.sessionId);
      emitAcp('cancel', { sessionId: found.sessionId, memberId: found.memberId });
      if (await waitSessionStopped(found.sessionId, stopSoftTimeoutMs)) {
        stop = 'soft';
      } else if (PROBE_ALIVE_MEMBERS.has(found.memberId)) {
        // 没有进程可杀的成员（Marvis）：硬停用它的 close，不往 acp-driver 发 kill-parent。
        emitAcp('close', { sessionId: found.sessionId, memberId: found.memberId });
        stop = (await waitSessionStopped(found.sessionId, stopHardTimeoutMs))
          ? 'hard'
          : 'hard-wait';
      } else {
        emitAcp('kill-parent', { sessionId: found.sessionId });
        stop = (await waitSessionStopped(found.sessionId, stopHardTimeoutMs))
          ? 'hard'
          : 'hard-wait';
      }
    }
    const title = found?.title ?? str(centerTaskOf(center, taskId)?.['title'], taskId);
    let requeued = false;
    let error = '';
    if (center === null || typeof center['requeue'] !== 'function') {
      error = '任务中心没接上';
    } else {
      try {
        const result = center['requeue'](DISPATCHER_ACTOR, {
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
    emitNotice(requeued ? 'task_stopped' : 'task_center', message);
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

    if (op === 'state' || op === 'summary') {
      // 只读快照；带 taskId 时顺手问一次任务清单，供 MCP query_task 走同一条壳侧白名单。
      if (typeof record['taskId'] === 'string' && record['taskId'] !== '') {
        emitTaskBoard('state', { taskId: record['taskId'] });
      }
    } else if (op === 'configure') {
      setToneScript(state, record['toneCheckScript']);
    } else if (op === 'queue') {
      emitTaskBoard('queue', record);
    } else if (op === 'decision') {
      const checked = validateDecision(record);
      if (!checked.ok) {
        recordDecisionRejection(state, checked.error);
        emitNotice('decision_invalid', checked.error);
      } else {
        emitTaskBoard('decision', record);
      }
    } else if (op === 'resolveDecision') {
      for (const [taskId, config] of [...state.pendingDispatches]) {
        if (config['decisionId'] === record['decisionId']) {
          state.pendingDispatches.set(taskId, { ...config, waitingDecision: false });
        }
      }
      resolveDualPlan(record);
      emitTaskBoard('resolve', record);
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
      state.pendingHandoffs.set(taskId, {
        taskId,
        sessionId: str(record['sessionId'], `m9-handoff-${taskId}`),
        memberId: str(record['memberId'], 'fake-member'),
        logFile: record['logFile'],
        pidFile: record['pidFile'],
        title: str(record['title'], '接着上一位做'),
        basePort: record['basePort'],
        baseToken: record['baseToken'],
      });
      emitTaskBoard('handoff', { taskId, memberId: str(record['memberId'], 'fake-member') });
    } else if (op === 'pause') {
      beginPause(state);
      emitAcp('pause-all');
    } else if (op === 'resume') {
      // 恢复提示由 driver 的 acp/pause 事件生成，那里带的是真杀掉的轮数。
      emitAcp('resume-all');
    } else if (op === 'setReadOnly') {
      const enabled = record['value'] === true;
      emitAcp('set-read-only', { value: enabled });
      if (!enabled) {
        ctx.emit(APPROVAL_COMMAND_EVENT, { op: 'mark-read-only-exited' });
      }
    } else if (op === 'stopTask' || op === 'stopSession') {
      // 右栏「停下」：停掉这件在跑的会话，再以派活身份放回排队；停完（或超时）才继续往下。
      // 两个名字都认：stopTask 是本插件的主叫法，stopSession 照 docs/诊断 里给任务中心的写法。
      await stopTaskCommand(record);
      return;
    } else if (op === 'findRestorePoint') {
      // 「回到这句之前」开菜单时只查这句有没有恢复点：不预览、不撤回、文件不动。
      // 结果按 requestId 发一帧 dispatch/state，别的插件也收得到。
      const found = await findRestorePoint(record['sessionId'], record['messageId']);
      emitState({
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
      // 执行条等的是 dispatch/state 的 state.restore，按 requestId 对上才算回话。
      const restored = await rewindWorktree(
        record['sessionId'],
        record['memberId'],
        record['messageId'],
      );
      emitState({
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
      return await checkpointForMessage(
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
      mcpServersFor(record);
    } else if (op === 'selfRelease') {
      // 「关于与更新」里点「再出一次」：用上次那份源码再出；正在出就不动。
      selfRelease.retry();
    } else if (op === 'memberQuota') {
      // 外壳交来的名额：上限可能调高了、休息可能取消了，排着的活马上按新的再试一遍。
      state.memberQuota = parseDispatchQuota(record['quota']);
      // 外壳重交的名额没带额度窗口：把落盘的当前账号那档并回去。
      syncMemberQuotaWindows();
      for (const memberId of new Set(
        [...state.deferredDispatches.values()].map((item) => item.config.memberId),
      )) {
        // 等这一轮重排走完再报状态：外壳拿到的排队名单和刚派出去的活对得上。
        await drainDeferred(memberId);
      }
    } else {
      return;
    }
    emitState();
  }

  // 任务中心：有能领的活、成员有空位就替它领一件起会话，说完交上去等调度验收。
  // 上次风在出新版时被关掉的，接上来标成没出成，「关于与更新」里能再出一次。
  if (pluginDataDir !== '' && typeof ctx?.fs === 'function') void selfRelease.restore();
  centerDispatcher = wireCenterDispatcher({
    ctx,
    resources,
    startAndPrompt,
    emitAcp,
    emitWorktree,
    promptCheckpoint,
    // 改动并回去了：并回的是 Feng 的源码就排队出新版。
    onMerged: (task, repo) => {
      selfRelease.request(repo, task.id).catch((error) => {
        emitNotice(
          'self_release_failed',
          `新版没排上：${error instanceof Error ? error.message : String(error)}`,
        );
      });
    },
    dispatchRulesService,
    runningCountsByMember,
    limitOf,
    duty: centerDuty,
    resting: (memberId) => restingUntil(memberId) !== null,
    labelOf: memberLabel,
    paused: () => state.paused,
    // 没派成的件和原因进派活状态；emitState 按 dispatcher.skipped() 报最新的 50 条。
    recordSkipped: (entry) => {
      state.skipped.unshift({ ...entry });
      if (state.skipped.length > SKIPPED_STATE_LIMIT) state.skipped.length = SKIPPED_STATE_LIMIT;
      emitState();
    },
    log: (message) =>
      ctx.emit('plugin/log', { type: 'plugin/log', pluginId: 'dispatch', level: 'info', message }),
  });
  // 启动时排队的重派：调度器接好了，补记会话表，再按待派队列起会话。
  for (const [queuedTaskId, { nextTask, sessionId, memberId }] of startupRedispatchSessions) {
    rememberCenterSession(nextTask, sessionId, queuedTaskId, memberId);
  }
  startupRedispatchSessions.clear();
  for (const memberId of new Set(
    [...state.deferredDispatches.values()].map((item) => item.config.memberId),
  )) {
    void drainDeferred(memberId);
  }
  const runCenter = (job) => {
    if (stoppingForShutdown) return;
    void Promise.resolve()
      .then(job)
      .catch((error) => {
        emitNotice(
          'task_center',
          `任务中心派活出错：${error instanceof Error ? error.message : String(error)}`,
        );
      });
  };
  /**
   * 静默会话探测的按需定时器：没有周期轮询——只有还有会话在跑（或还有派活镜像）时才挂一个单次定时器，
   * 到点探一次没人判过的会话、对一次账、续一次镜像租，再挂下一次；会话全结束就清掉，空闲时零 setInterval。
   * 派活本身不等这个定时器：任务中心状态、会话起停、命令回执、交回收尾各推各的（见下面的接线）。
   */
  const SESSION_SCAN_EVERY_MS = 30_000;
  const sessionScan = { handle: null };
  function hasLiveSessions() {
    if (centerMirror.size > 0) return true;
    if (state.runningSessions.some((item) => item.status !== 'closed')) return true;
    return sessionRegistry.some((entry) => entryAliveNow(entry));
  }
  function clearSessionScan() {
    if (sessionScan.handle === null) return;
    sessionScan.handle?.dispose?.();
    sessionScan.handle = null;
  }
  function armSessionScan() {
    if (stoppingForShutdown || !hasLiveSessions()) {
      clearSessionScan();
      return;
    }
    if (sessionScan.handle !== null) return;
    const run = () => {
      sessionScan.handle = null;
      if (stoppingForShutdown) return;
      probeSilentSessions();
      reconcileSessions();
      syncCenterMirrors();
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
    void refreshGeminiEntry();
    const stopShutdownPrepare = ctx.on(SHUTDOWN_PREPARE_EVENT, beginShutdownPrepare);
    liveShutdownPrepareHandlers.add(beginShutdownPrepare);
    const stopCommand = ctx.on(DISPATCH_COMMAND_EVENT, (payload) => {
      // 把这一条命令的处理结果交回去（ok / error）：哪件没派成、为什么，调用方和测试要看得出；
      // 出错照旧只发提示，不把拒绝抛给宿主。
      const running = handleCommand(payload);
      void running.catch((error) => {
        emitNotice('tone_blocked', error instanceof Error ? error.message : String(error));
        emitState();
      });
      return running;
    });
    const stopSessionDeleted = ctx.on(GROUPS_SESSION_DELETED_EVENT, (payload) => {
      forgetDeletedSession(payload);
    });
    // 退回文件要按会话的工作目录找工作副本：acp-driver 一发 session/env 就记一份。
    const stopSessionEnv = ctx.on(SESSION_ENV_EVENT, (payload) => {
      rememberSessionCwd(payload);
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
      emitNotice('read_only', message, readOnlyDetails);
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
        emitNotice('read_only', '已排队，恢复后生效');
      } else if (record['announce'] !== false && enabled && snapshot !== lastReadOnlySnapshot) {
        const stopped = stoppedMembers.join('、');
        emitNotice(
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
        emitNotice('read_only', `允许改文件后没能恢复原来的模式：${modeFailures.join('、')}`);
      }
      emitState();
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
        emitNotice('resumed', ended.message, ended.details);
      } else {
        state.paused = nextPaused;
        state.pauseStartedAt =
          typeof record['startedAt'] === 'number' ? record['startedAt'] : state.pauseStartedAt;
      }
      emitState();
    });
    const stopAcpState = ctx.on(ACP_STATE_EVENT, (payload) => {
      const record = isRecord(payload) ? payload : {};
      const status = record['status'];
      const session = {
        sessionId: str(record['sessionId']),
        memberId: str(record['memberId'], 'fake-member'),
        status: status === 'closed' || status === 'idle' ? status : 'running',
      };
      const runningBefore = JSON.stringify(runningCountsByMember());
      const stored = upsertRunningSession(state, session);
      // 收到回帧就记一笔：续租前要看这条会话真有动静（见 syncCenterMirrors）。
      if (isRecord(stored)) stored['lastFrameAt'] = Date.now();
      if (JSON.stringify(runningCountsByMember()) !== runningBefore) {
        // 在跑数变了：让任务中心重发一次状态，右栏「在做 N」当场跟上，不靠定时轮询。
        emitTaskBoard('state', {});
      }
      if (session.status === 'running') noteSessionAlive(session.sessionId);
      if (session.status === 'closed') {
        noteSessionEnded(session.sessionId, payload);
        settleStopWaiters(session.sessionId);
        void drainDeferred(session.memberId);
        // 会话关闭即没有再做的一轮：还有派活镜像就按失败作废（完成的那件上面已删镜像，这里不重复动）。
        followCenterMirror(
          { sessionId: session.sessionId, title: '', body: '会话已关闭，没交回结果' },
          true,
        );
      }
      // ACP 回帧就是派活这一拍：按节流续一次镜像租，不再等 30 秒那班车。
      syncCenterMirrorsOnFrame();
      if (session.status === 'running') {
        centerDispatcher.onAlive(session.sessionId);
      } else {
        // 有会话停下或关了，空出位置：看看任务中心有没有能派的，补上了立刻跟派活方说一声。
        runCenter(async () => {
          const before = claimedSnapshot();
          await tickCenter();
          notifySlotFilled(before);
        });
      }
      // 还有会话在跑才挂扫描定时器，全结束了当场清掉。
      armSessionScan();
      if (!state.paused) {
        emitState();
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
          ...normalizeGroupMembers(roster),
          ...normalizeGroupMembers(view['availableMembers']),
        ]) {
          if (seen.has(member.id)) continue;
          seen.add(member.id);
          merged.push(member);
        }
        groupRosters.set(str(group['id']), merged);
      }
    });
    const stopHealth = ctx.on(HEALTH_REPORT_EVENT, applyHealthReport);
    const stopBoard = ctx.on(TASK_BOARD_STATE_EVENT, (payload) => {
      const record = isRecord(payload) ? payload : {};
      // 状态帧必须来自任务清单自身：别处的状态快照里也有 tasks，
      // 拿它当回帧会让派出去却没进任务清单的任务被当成已接收。
      if (str(record['pluginId']) !== 'task-board') {
        return;
      }
      const board = isRecord(record['state']) ? record['state'] : {};
      if (isRecord(board['center'])) {
        handleHungEvents(board['center']);
        // 失联、卡住、没进展、疑似卡死：事件一出现就推给派活方，不等下一拍。
        notifyBoardEvents(board['center']);
        // 成员起不来、会话崩、换人：失败每多一条就推一条，派活方不用干等到交回。
        notifyMemberFailures(board['center']);
        // 每回收一次任务中心状态都对一次账：成员没关会话、任务已交回的登记在这里收口。
        probeSilentSessions();
        reconcileSessions();
        // 任务中心状态帧就是派活这一拍：跑一轮派活，进出停摆各补发一次状态。
        runCenter(async () => {
          await centerDispatcher.onCenterChanged();
          reportStall();
        });
        // 风重启后第一次拿到任务中心状态：把对不上会话的在做任务放回队里，只做一次。
        if (!orphanRequeueStarted) {
          orphanRequeueStarted = true;
          requeueOrphanedCenterTasks();
        }
      }
      const tasks = Array.isArray(board['tasks']) ? board['tasks'] : [];
      for (const task of tasks) {
        if (isRecord(task) && str(task['id']) !== '') {
          queuedTaskTitles.set(str(task['id']), str(task['title'], str(task['id'])));
        }
      }
      const queuedBefore = new Set(state.queuedTasks);
      setQueuedTasks(state, tasks);
      // 队列里来了新活：被挡下的派活（名额满、Magpie 连不上）马上再试一次，不等定时器。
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
          void drainDeferred(memberId);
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
      emitState();
      for (const [taskId, config] of [...state.pendingDispatches]) {
        const task = tasks.find((item) => isRecord(item) && item['id'] === taskId);
        if (!isRecord(task) || task['status'] !== 'queued' || config['waitingDecision'] === true) {
          continue;
        }
        state.pendingDispatches.delete(taskId);
        if (!state.paused) {
          void tryDispatch(config, `【任务卡】${config.title}\n${config.text}`);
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
          return `${memberLabel(memberId)}：${str(diff?.['stat'], '没有改动摘要')}`;
        });
        center['edit'](SCHEDULER_ACTOR, {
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
        labelOf: memberLabel,
      });
      emitTaskBoard('decision', {
        taskId: plan['taskId'],
        decisionId: plan['decisionId'],
        options,
      });
      emitNotice('plan_merged', '双方案并排放好，等用户选一份');
      emitState();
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
      void startAndPrompt({ ...config, memberId }, `${recap}\n请接着做：${config.title}`).catch(
        (error) => {
          failMemberStart({ ...config, memberId }, memberId, error);
        },
      );
    });

    // 成员会话没起来：先按失败收口（标已关、记派活失败、中心那件放回队里），
    // 下面那条 attention 处理再看时镜像已经删了，不会把同一件事当会话中断再作废一遍。
    const stopAcpStartFailed = ctx.on(MEMBER_ATTENTION_EVENT, (payload) => {
      handleAcpStartFailed(payload);
    });

    const stopMemberUpdate = ctx.on('member/update', (payload) => {
      rememberQuotaEvent(quotaEventFields(payload) ?? {});
      centerDispatcher.onUpdate(payload);
    });
    const stopMemberQuota = ctx.on('member/quota', (payload) => {
      rememberQuotaEvent(quotaEventFields(payload) ?? {});
    });
    const stopMemberAttention = ctx.on('member/attention', (payload) => {
      const attention = isRecord(payload) ? payload : {};
      const attentionSessionId = str(attention['sessionId']);
      if (attentionSessionId !== '' && str(attention['reason']) !== 'completed') {
        const text =
          [str(attention['title']), str(attention['body'])]
            .filter((item) => item !== '')
            .join('：') || str(attention['reason']);
        if (text !== '') sessionErrors.set(attentionSessionId, text);
      }
      followCenterMirror(payload);
      runCenter(() => centerDispatcher.onAttention(payload));
    });

    return () => {
      stopShutdownPrepare?.();
      // 关掉再打开时 Magpie 可能已经起停过：探活结果不带着走，下次派活重新探。
      resetMagpieProbe();
      liveShutdownPrepareHandlers.delete(beginShutdownPrepare);
      // 发话前打点的回帧监听还在等的，卸载时一并收掉。
      for (const settle of [...checkpointWatches]) settle();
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
      // 等停下的定时器和等它的人一并收掉：插件关了不再占着会话，也不留悬着的 Promise。
      for (const handle of [...stopWaiterTimers]) clearTimeout(handle);
      stopWaiterTimers.clear();
      for (const waiters of [...stopWaiters.values()])
        for (const settle of [...waiters]) settle(false);
      stopWaiters.clear();
      // 问活的定时器一并收掉：插件关了就不该再回帧判活。
      for (const handle of probeTimers) handle?.dispose?.();
      probeTimers.clear();
      probeDeadlines.clear();
      memberAliveSessions.clear();
      sessionCwds.clear();
      clearSessionScan();
      stopService?.();
      activeQuotaStore = null;
    };
  }, 'dispatch:events');

  // 对外提供主会话用的任务中心 MCP 配置；端口、令牌、脚本路径都留在本插件里。
  const stopService =
    isRecord(resources) && typeof resources.provide === 'function'
      ? resources.provide('service', {
          schedulerMcpServers(payload) {
            return mcpServersFor({ ...(isRecord(payload) ? payload : {}), mcpRole: 'scheduler' });
          },
          /** 任务中心右栏逐成员名额（只读）：随取随算，插件卸载时随服务一起撤掉。 */
          memberCapacity() {
            return memberCapacity();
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
            return await stopTaskCommand(isRecord(payload) ? payload : {});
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
            const memberId = str(forwarded['memberId'], 'fake-member');
            if (quotaBlocked(memberId)) {
              return { ok: false, reason: 'quota' };
            }
            if (hasRunningSessionFor(memberId)) {
              return { ok: false, reason: 'busy' };
            }
            const runDispatch = scheduledDispatchTask ?? dispatchTask;
            await runDispatch(forwarded);
            return { ok: true };
          },
        })
      : null;

  emitState();
  return undefined;
}
