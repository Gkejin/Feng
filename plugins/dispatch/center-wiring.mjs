/* global process */
/**
 * 任务中心派活接到派活插件上：拿任务清单的「任务中心」服务、派活规则、成员会话、工作副本和 git，
 * 拼成 createCenterDispatcher 要的那几样。只经服务和事件，不读别的插件的内部数据。
 */
import { createCenterDispatcher, mergeConflictReturnReason } from './center-dispatch.mjs';
import { collectDelivery, statusSummaryOf } from './delivery.mjs';
import { memberFitDuty } from './member-fit.mjs';
import { clockText } from './concurrency.mjs';
import { currentAccount as currentAccountOf } from './quota-account.mjs';
import { quotaExhaustedOf } from './quota-windows.mjs';
import { availableMemoryBytes } from './available-memory.mjs';
import { resolve } from 'node:path';

const TASK_CENTER_SERVICE = 'task-board:center';
const WORKTREES_STORE_SERVICE = 'worktrees:store';
const MEMBER_REGISTRY_SERVICE = 'member-registry:registry';
/** ACP 会话状态回帧：只经这个事件报「在跑 / 已关」，不碰 ACP 插件的内部数据。 */
const ACP_STATE_EVENT = 'acp/state';
/** 派活状态：收口后的会话在这里落成 closed，接线处据此忘掉「已报在跑」。 */
const DISPATCH_STATE_EVENT = 'dispatch/state';
/** 体检报告事件：额度检查报异常的成员，任务中心派活也按没名额处理。 */
const HEALTH_REPORT_EVENT = 'health/report';
/** 工作副本的任务号前面加这一段，和普通派活建的工作副本分开。 */
const WORKTREE_PREFIX = 'center-';
const WORKTREE_WAIT_MS = 30_000;
/** 等新副本建好：比建副本那条 git 命令自己的时限（150 秒）多留一点，别在它快建好时先放弃。 */
const WORKTREE_CREATE_WAIT_MS = 170_000;
const MERGE_WAIT_MS = 120_000;
const POLL_MS = 500;
/** 派活代成员报会话动静：模型请求、思考、输出事件才算。 */
const DISPATCHER_ACTOR = { role: 'dispatcher' };
const SESSION_ACTIVITY_KINDS = new Set(['message', 'thought', 'tool_call', 'plan']);
/** 中文路径不转义；改名不合成一条，挪走的和挪来的两头都算改了。 */
const GIT_PREFIX = ['-c', 'core.quotepath=false'];

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * 设置里「内置派活接管点名风的件」：每拍现读，没接设置服务、读不到值都按关（照旧交给派满风）。
 * 读法和并发上限一样走设置服务的 values，不在这里缓存，改了设置下一拍就生效。
 */
function takesFengPinsFromSettings(ctx) {
  try {
    const settings = ctx?.['settings:service'];
    let values = {};
    if (isRecord(settings) && isRecord(settings.values)) {
      values = settings.values;
    } else if (typeof settings?.all === 'function') {
      const view = settings.all();
      if (isRecord(view?.values)) values = view.values;
    }
    return values['dispatch.builtinTakesFengPins'] === true;
  } catch {
    return false;
  }
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}

/** 体检报告里的额度异常行：成员行 checks 里带 name=quota、status=有问题 才算。 */
function quotaProblemOf(check) {
  return isRecord(check) && check['name'] === 'quota' && check['status'] === '有问题';
}

/** 重置时刻可能是毫秒数，也可能写在说明文字里；取不到就当没有。 */
function resetAtOf(...values) {
  for (const value of values) {
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value;
    if (typeof value !== 'string') continue;
    const match = value.match(/20\d{2}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?)/u);
    if (match === null) continue;
    const at = Date.parse(match[0]);
    if (Number.isFinite(at)) return at;
  }
  return undefined;
}

/** 体检报告里的额度异常成员：整表替换，额度恢复正常就不再挡。 */
function quotaIssuesOf(report) {
  const issues = new Map();
  const rows = isRecord(report) && Array.isArray(report['rows']) ? report['rows'] : [];
  for (const row of rows) {
    if (!isRecord(row) || typeof row['id'] !== 'string' || row['id'] === '') continue;
    const checks = Array.isArray(row['checks']) ? row['checks'] : [];
    const check = checks.find(quotaProblemOf);
    if (check === undefined) continue;
    const resetAt = resetAtOf(check['resetAt'], row['resetAt'], check['detail'], row['line']);
    issues.set(row['id'], {
      reason: '额度用完',
      ...(resetAt === undefined ? {} : { resetAt }),
    });
  }
  return issues;
}

/** 排队原因里带上重置时刻：查得到就写几点，查不到只说额度用完。 */
function quotaIssueText(issue) {
  if (!isRecord(issue)) return '额度用完';
  // 成员会话报额度用完挂上的冷却已经写好了人话原因（「某某额度用完，约 … 恢复」），直接用。
  if (typeof issue['text'] === 'string' && issue['text'] !== '') return issue['text'];
  const resetAt = Number(issue['resetAt']);
  return Number.isFinite(resetAt) && resetAt > 0
    ? '额度用完，' + clockText(resetAt, Date.now()) + '重置'
    : '额度用完';
}

/** 两个重置时刻取更早的：排队原因只说最早那一次。 */
function earlierResetAt(a, b) {
  const left = Number(a);
  const right = Number(b);
  const leftOk = Number.isFinite(left) && left > 0;
  const rightOk = Number.isFinite(right) && right > 0;
  if (!leftOk) return rightOk ? right : undefined;
  if (!rightOk) return left;
  return Math.min(left, right);
}

/** git 报的瞬时错（仓库锁、文件被占用）值得过一会儿重试；普通失败（冲突等）当场就不算并成。 */
function transientGitError(text) {
  return /index\.lock|EBUSY|EPERM|被占用|another process|locking|locked/iu.test(String(text ?? ''));
}

function nulSplit(text) {
  return String(text ?? '')
    .split('\0')
    .filter((item) => item !== '');
}

/**
 * `git status --porcelain=v1 -z` 的输出：每条「两位状态 空格 路径」，用 NUL 隔开；
 * 改名、复制的后面再跟一条原来的路径，两条都收，原来那条标 old（文件已经不在那儿了）。
 */
export function statusEntries(output) {
  const parts = nulSplit(output);
  const entries = [];
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index];
    const code = part.slice(0, 2);
    entries.push({ code, path: part.slice(3) });
    if ((code[0] === 'R' || code[0] === 'C') && parts[index + 1] !== undefined) {
      entries.push({ code, path: parts[index + 1], old: true });
      index += 1;
    }
  }
  return entries;
}

/**
 * 任务中心挑成员时的在岗表：外壳交来的在岗表（休息中的已标成不在岗）打底，这件失败过的成员再标成不在岗。
 */
export function planDuty(configured, failed) {
  return { ...(isRecord(configured) ? configured : {}), ...(isRecord(failed) ? failed : {}) };
}

/**
 * 交给派活规则的请求：任务卡全文只用来算字数；打标签只看任务自己写的标题、目标、步骤和补充，
 * 不看卡片模板里「步骤：」「怎么验：」这些每张卡都有的固定字样；步骤数照任务的步骤算。
 */
export function planRequest(card, task, { memberId, duty, capacities }) {
  const steps = Array.isArray(task?.steps)
    ? task.steps.filter((step) => typeof step === 'string')
    : [];
  const tagText = [task?.title, task?.goal, ...steps, task?.notes]
    .filter((part) => typeof part === 'string' && part !== '')
    .join('\n');
  return {
    text: card,
    ...(task === undefined ? {} : { tagText, steps }),
    ...(memberId ? { memberId } : {}),
    duty,
    ...(capacities === undefined ? {} : { capacities }),
  };
}

/**
 * 本机可用成员名单：注册表里登记过、不是只给测试用的假成员（端到端换了假成员时照名单全收）。
 * 读不到名单给 null，调用方只按活的类型划候选，不因为读不到就把人全划掉。
 */
export function availableMemberIdsOf(registry, env = process.env) {
  if (!isRecord(registry) || typeof registry['list'] !== 'function') return null;
  const showTestOnly = env?.['FENG_E2E_FAKE_MEMBERS'] === '1';
  try {
    const ids = [];
    for (const member of registry['list']()) {
      const id = isRecord(member) ? member['id'] : undefined;
      if (typeof id !== 'string' || id === '') continue;
      const testOnly =
        typeof registry['get'] === 'function' && registry['get'](id)?.testOnly === true;
      if (testOnly && !showTestOnly) continue;
      ids.push(id);
    }
    return ids;
  } catch {
    return null;
  }
}

/** 内存闸门：照派满风的算法，留 1.5GB 给系统、每起一个会话按 0.6GB 算。 */
const MEMORY_SYSTEM_RESERVE_BYTES = 1.5 * 1024 ** 3;
const MEMORY_PER_SESSION_BYTES = 0.6 * 1024 ** 3;
/** 同一句原因 10 分钟内只记一次。 */
const MEMORY_LOG_WINDOW_MS = 10 * 60 * 1000;
/** 键是记过的那句原因，值是上一次记的时间。 */
const memoryLogTimes = new Map();
/** 预检未通过的那些话：同一句 10 分钟只写一行，没成员能接时每一拍都预检一次，不挡就刷屏。 */
const preflightLogTimes = new Map();

/**
 * 默认的可读内存：端到端要能在内存紧张的本机上验派活，只认测试注入的这一条环境变量
 * （名字带 E2E，用户设置里没有它，也不写进用户文档）；没设或不是正数就走系统真实可用内存。
 * Windows 用 GlobalMemoryStatusEx 的 ullAvailPhys，Linux 读 MemAvailable；读不到退回 os.freemem。
 */
export function freeMemoryBytes(env = process.env, fallback = availableMemoryBytes) {
  const raw = env['FENG_E2E_FREE_MEMORY_BYTES'];
  if (raw !== undefined && raw !== '') {
    const bytes = Number(raw);
    if (Number.isFinite(bytes) && bytes > 0) return bytes;
  }
  return Number(fallback());
}

/** 按可用内存还能起几个会话：留 1.5GB 给系统、每个会话按 0.6GB 算，不小于 0。 */
export function memorySlots(freeBytes) {
  const free = Number(freeBytes);
  if (!Number.isFinite(free) || free <= 0) return 0;
  return Math.max(0, Math.floor((free - MEMORY_SYSTEM_RESERVE_BYTES) / MEMORY_PER_SESSION_BYTES));
}

/**
 * 成员还剩几个空位：在休息的一个都不给，否则上限减去在跑的；
 * 可用内存不够再按内存闸门收（取二者小者），原因经 log 记一行（同一句 10 分钟内不重复）。
 * 可用内存默认取 os.freemem，可从外面注入函数或字节数，测试还可注入 log、now。
 */
export function freeSlotsOf(
  memberId,
  { resting, limitOf, runningCountsByMember, freemem: readFree, log, now, quotaBlocked },
) {
  if (resting?.(memberId) === true) return 0;
  if (quotaBlocked?.(memberId) === true) return 0;
  const quotaSlots = Number(limitOf(memberId)) - (runningCountsByMember()[memberId] ?? 0);
  const freeBytes = typeof readFree === 'function' ? readFree() : (readFree ?? freeMemoryBytes());
  const byMemory = memorySlots(freeBytes);
  const slots = Math.min(quotaSlots, byMemory);
  if (byMemory < quotaSlots) {
    const gb = (Number(freeBytes) / 1024 ** 3).toFixed(1);
    const reason = `内存只剩 ${gb} GB，这一轮最多起 ${byMemory} 个`;
    const at = typeof now === 'function' ? now() : Date.now();
    const lastAt = memoryLogTimes.get(reason);
    if (lastAt === undefined || at - lastAt >= MEMORY_LOG_WINDOW_MS) {
      for (const [key, time] of memoryLogTimes) {
        if (at - time >= MEMORY_LOG_WINDOW_MS) memoryLogTimes.delete(key);
      }
      memoryLogTimes.set(reason, at);
      log?.(reason);
    }
  }
  return slots;
}

/**
 * deps：ctx、resources、startAndPrompt(config, prompt)、emitAcp(op, payload)、emitWorktree(op, payload)、promptCheckpoint({ taskId, memberId, worktreePath })、
 * dispatchRulesService()、runningCountsByMember()、limitOf(memberId)、duty()、resting(memberId)、paused()、log(text)、
 * freemem()（可用内存字节数，默认读 os.freemem，测试可注入函数或字节数）。
 * duty() 是外壳交来的在岗表（休息中的也标成不在岗），resting(memberId) 说它此刻在不在休息，labelOf(memberId) 给成员的名字。
 */
export function wireCenterDispatcher(deps) {
  const { ctx, resources } = deps;
  const timer = resources?.timer;
  /** ACP 按会话号报过在跑的会话：名额按会话号比对，已经算进运行计数的不再按「没见到在跑」扣一遍。 */
  const reportedRunning = new Set();
  /** 会话收口就忘掉：名额回到实际在跑的口径，旧会话号不再替新的一轮挡住扣减。 */
  function forgetReportedRunning(sessionId) {
    if (typeof sessionId !== 'string' || sessionId === '') return;
    reportedRunning.delete(sessionId);
  }
  // 起会话失败的两条路都直接给 ACP 发 close、不走 dispatcher.close，但都会把会话标成 closed
  // 再发 dispatch/state。统一从派活状态里认收口：关掉的会话号不再算「已报在跑」，
  // 同一会话号再派时 freeSlots 按实数扣，不因旧号残留少扣名额。
  const stopReportedCleanup =
    typeof ctx?.on === 'function'
      ? ctx.on(DISPATCH_STATE_EVENT, (payload) => {
          const state = isRecord(payload?.state) ? payload.state : {};
          const running = Array.isArray(state.runningSessions) ? state.runningSessions : [];
          for (const item of running) {
            if (!isRecord(item)) continue;
            const status = item['status'];
            if (status === 'closed' || status === 'idle') forgetReportedRunning(item['sessionId']);
          }
        })
      : null;
  /** 体检报的额度异常：重报一次体检就整表替换；额度窗口另算，不写在这张表里。 */
  const healthQuotaIssues = new Map();
  /** 上一轮挑人时被额度挡住的详情：排队原因据此改写，派成了就清掉。 */
  const quotaBlockedTasks = new Map();
  /** 预检没过的原因（任务号 → 那句话）：派活程序把它写进这件的动静，派活方不用翻日志。 */
  const preflightReasons = new Map();
  const stopQuotaReport =
    typeof ctx?.on === 'function'
      ? ctx.on(HEALTH_REPORT_EVENT, (payload) => {
          const next = quotaIssuesOf(isRecord(payload) ? payload['report'] : undefined);
          healthQuotaIssues.clear();
          quotaBlockedTasks.clear();
          for (const [memberId, issue] of next) healthQuotaIssues.set(memberId, issue);
        })
      : null;

  /**
   * 当前被额度挡住的成员和原因：体检报的加上当前账号额度窗口记着耗尽的。
   * quotaView 现算 exhausted，过了重置时刻这行自动不算，不用等下一次体检。
   */
  function quotaIssues() {
    const result = new Map(healthQuotaIssues);
    // 成员最后一句报额度用完挂上的冷却，和体检、额度窗口一样挡派：恢复前点名给它的件留在队里。
    if (
      typeof deps.memberCooldownIds === 'function' &&
      typeof deps.memberCooldownOf === 'function'
    ) {
      for (const memberId of deps.memberCooldownIds()) {
        if (typeof memberId !== 'string' || memberId === '') continue;
        const cooling = deps.memberCooldownOf(memberId);
        if (cooling === null || !isRecord(cooling)) continue;
        const previous = result.get(memberId);
        const resetAt = earlierResetAt(previous?.['resetAt'], cooling['until']);
        const reason =
          typeof cooling['reason'] === 'string' && cooling['reason'] !== ''
            ? cooling['reason']
            : '额度用完';
        result.set(memberId, {
          reason,
          text: reason,
          ...(resetAt === undefined ? {} : { resetAt }),
        });
      }
    }
    const view = typeof deps.quotaView === 'function' ? deps.quotaView() : undefined;
    if (!isRecord(view)) return result;
    for (const memberId of Object.keys(view)) {
      const account =
        typeof deps.currentAccount === 'function'
          ? deps.currentAccount(memberId)
          : currentAccountOf(memberId, process.env);
      const blocked = quotaExhaustedOf(view, memberId, account);
      if (blocked.exhausted !== true) continue;
      const previous = result.get(memberId);
      const resetAt = earlierResetAt(previous?.['resetAt'], blocked['resetAt']);
      result.set(memberId, {
        reason: '额度用完',
        ...(resetAt === undefined ? {} : { resetAt }),
      });
    }
    return result;
  }

  function candidateIds(members, duty) {
    return members
      .map((member) => (isRecord(member) ? member['memberId'] : undefined))
      .filter((id) => typeof id === 'string' && id !== '' && duty[id] !== false);
  }

  function rememberQuotaBlock(taskId, issue) {
    if (taskId === '' || issue === undefined) return;
    const resetAt = Number(issue['resetAt']);
    quotaBlockedTasks.set(taskId, {
      text: quotaIssueText(issue),
      ...(Number.isFinite(resetAt) && resetAt > 0 ? { resetAt } : {}),
    });
  }

  /** 名额闸门挡下的活，如果这一轮是额度挡的，就把排队原因写成「额度用完」。 */
  function quotaSkipOf(entry) {
    if (!isRecord(entry) || typeof entry['taskId'] !== 'string') return entry;
    if (typeof entry['reason'] !== 'string') return entry;
    if (!['slot_full', 'memory_low', 'no_member', 'pinned_missing'].includes(entry['reason'])) {
      return entry;
    }
    const info = quotaBlockedTasks.get(entry['taskId']);
    if (info === undefined) return entry;
    return {
      ...entry,
      reason: '额度用完',
      code: entry['reason'],
      detail: info['text'],
      ...(info['resetAt'] === undefined ? {} : { quotaResetAt: info['resetAt'] }),
    };
  }

  function reflected(name) {
    const reflect = ctx['reflect'];
    if (isRecord(reflect) && typeof reflect['get'] === 'function') {
      try {
        const service = reflect['get'](name);
        if (service !== undefined) return service;
      } catch {
        // 服务还没登记：下面再直接取一次。
      }
    }
    try {
      return ctx[name];
    } catch {
      return undefined;
    }
  }

  /** 成员会话有模型请求、思考或输出：报给任务中心，3 分钟判卡住的计时从这里重新开始。 */
  function noteSessionActivity(taskId, sessionId) {
    if (typeof taskId !== 'string' || taskId === '') return;
    const center = reflected(TASK_CENTER_SERVICE);
    if (!isRecord(center) || typeof center.heartbeat !== 'function') return;
    center.heartbeat(DISPATCHER_ACTOR, {
      taskId,
      ...(typeof sessionId === 'string' && sessionId !== '' ? { sessionId } : {}),
      sessionActivity: true,
      sessionTracked: true,
    });
  }

  function wait(ms) {
    return new Promise((resolve) => {
      if (typeof timer?.setTimeout === 'function') timer.setTimeout(resolve, ms);
      else resolve(undefined);
    });
  }

  async function git(args, cwd) {
    const exec = resources?.exec;
    if (typeof exec?.run !== 'function') throw new Error('派活插件没有受控执行能力，跑不了 git');
    const result = await exec.run('git', [...GIT_PREFIX, ...args], { cwd, timeoutMs: 60_000 });
    if (result.code !== 0) {
      throw new Error(`git ${args[0]} 失败：${String(result.stderr || result.stdout).trim()}`);
    }
    return String(result.stdout ?? '');
  }

  /** 这件的工作副本：先找它自己建的；接着上一件做的没有自己的，用的是上一件那份，按位置找。 */
  function worktreeRow(task) {
    const store = ctx[WORKTREES_STORE_SERVICE];
    if (!isRecord(store) || typeof store.getByTask !== 'function') return null;
    try {
      const own = store.getByTask(`${WORKTREE_PREFIX}${task.id}`);
      if (isRecord(own)) return own;
      const path = task.workspace?.path ?? '';
      if (path === '' || typeof store.list !== 'function') return null;
      return store.list().find((row) => row.worktreePath === path) ?? null;
    } catch {
      return null;
    }
  }

  /** 同一个目录在 Windows 上可能大小写、斜杠写法不同，比之前先规范一下（照工作副本插件的比法）。 */
  function samePath(left, right) {
    if (left === '' || right === '') return false;
    const a = resolve(left);
    const b = resolve(right);
    return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
  }

  /** 按路径在工作副本登记里找那一行；比法照工作副本插件的 worktreeRowForCwd，找不到给 null。 */
  function worktreeRowForPath(path) {
    if (path === '') return null;
    const store = ctx[WORKTREES_STORE_SERVICE];
    if (store === null || typeof store !== 'object') return null;
    try {
      if (typeof store.list !== 'function') return null;
      const rows = store.list();
      if (!Array.isArray(rows)) return null;
      return (
        rows.find((item) => isRecord(item) && samePath(String(item['worktreePath'] ?? ''), path)) ??
        null
      );
    } catch {
      return null;
    }
  }

  /** 相对某个提交改过、提交了的文件（改名两头都算）。 */
  async function committedSince(base, path) {
    if (base === '') return [];
    return nulSplit(
      await git(['diff', '--name-only', '--no-renames', '-z', `${base}..HEAD`], path),
    );
  }

  /** 相对起点新提交进来的文件；它们也是本次新产物。 */
  async function committedAddedSince(base, path) {
    if (base === '') return [];
    return nulSplit(
      await git(
        ['diff', '--name-only', '--diff-filter=A', '--no-renames', '-z', `${base}..HEAD`],
        path,
      ),
    );
  }

  /**
   * 仓库现在的样子：HEAD 和每个没提交的文件的状态加内容指纹。
   * 只读的活在仓库里原地跑，开工前记一份、交的时候再比一次，多出来的改动就是它改的。
   * 算不出指纹就报错，不退成只比状态码：比不出来的不能当成没改。
   */
  async function snapshot(repoPath) {
    const head = (await git(['rev-parse', 'HEAD'], repoPath)).trim();
    const entries = statusEntries(
      await git(['status', '--porcelain=v1', '-z', '--untracked-files=all'], repoPath),
    );
    // 删掉的、改名前的原路径都已经不在了，只记状态码。
    const present = entries.filter((entry) => !entry.old && !entry.code.includes('D'));
    const hashes =
      present.length === 0
        ? []
        : (await git(['hash-object', '--', ...present.map((entry) => entry.path)], repoPath))
            .split(/\r?\n/u)
            .filter((line) => line !== '');
    if (hashes.length !== present.length) {
      throw new Error(`算文件指纹时少了 ${present.length - hashes.length} 个`);
    }
    const dirty = {};
    for (const entry of entries) dirty[entry.path] = entry.code;
    present.forEach((entry, index) => {
      dirty[entry.path] = `${entry.code}:${hashes[index]}`;
    });
    return { head, dirty };
  }

  /** 当前分支名：并回去时要并到派活时认下的那个分支。 */
  async function branchOf(repoPath) {
    return (await git(['rev-parse', '--abbrev-ref', 'HEAD'], repoPath)).trim();
  }

  /** 工作副本现在的提交；读不到给空串，由调用方决定还敢不敢开工。 */
  async function headOf(path) {
    try {
      return (await git(['rev-parse', 'HEAD'], path)).trim();
    } catch {
      return '';
    }
  }

  /**
   * 目录在不在：走 ctx.fs 判，插件服务端不直接读 node:fs。
   * ctx.fs 拿不到或判不了（抛错）时按「目录不在」处理：宁可重建一份，不让新会话进不存在的目录。
   */
  async function dirExists(path) {
    try {
      return (await ctx.fs({ readonlyAllow: [path] }).exists(path)) === true;
    } catch {
      return false;
    }
  }

  /**
   * 管道操作：给改码件建 pa/center-<编号> 分支副本（数据目录 工作副本/）并登记工作目录。
   * 只传任务编号：派活程序起的和命令行自领的件都能调；登记和目录都在就复用原路径，副本没了就重建。
   * 只读、没仓库、没写范围的件不建；建不了（不是 git 仓库、写盘失败）返回原因，不抛。
   */
  async function prepareWorkspace(taskId, memberId = '') {
    // 旧调用传的是任务对象，兼容取它的编号。
    if (isRecord(taskId)) {
      const id = taskId.id;
      taskId = typeof id === 'string' ? id : '';
    }
    const center = reflected(TASK_CENTER_SERVICE);
    const view = isRecord(center) && typeof center.view === 'function' ? center.view() : null;
    const task = (Array.isArray(view?.tasks) ? view.tasks : []).find((item) => item?.id === taskId);
    if (task === undefined) return { ok: false, error: `找不到任务 ${taskId}` };

    // 只读、没仓库、没写范围：原地跑，不建副本。
    if (task.readOnly || task.repoPath === '' || task.writeScope.length === 0) {
      if (task.repoPath === '') return { ok: true, built: false, cwd: undefined };
      // 记不下开工时的样子就不开工：不然它改了文件也查不出来。写了仓库的就得是 git 仓库。
      try {
        return {
          ok: true,
          built: false,
          cwd: task.repoPath,
          baseline: await snapshot(task.repoPath),
        };
      } catch (error) {
        return { ok: false, error: `开工前没记下仓库的样子：${messageOf(error)}` };
      }
    }

    // 登记里还挂着这一行、目录也还在才复用；换人重派、退回重做、副本过期清理后
    // 任务上可能只剩一个已删目录的空壳路径：照常新建副本并覆盖它，
    // 不然新会话的 cwd 指向已删目录、起不来或在空目录里干活。
    const existing = typeof task.workspace?.path === 'string' ? task.workspace.path : '';
    const storedRow = existing === '' ? null : worktreeRowForPath(existing);
    if (existing !== '' && storedRow !== null && (await dirExists(existing))) {
      return {
        ok: true,
        built: true,
        existing: true,
        path: existing,
        cwd: existing,
        worktreePath: existing,
        baseCommit: String(task.workspace?.baseCommit ?? ''),
        targetBranch: String(task.workspace?.targetBranch ?? ''),
      };
    }

    let targetBranch;
    try {
      targetBranch = await branchOf(task.repoPath);
    } catch (error) {
      return { ok: false, error: `读不到仓库在哪个分支上：${messageOf(error)}` };
    }
    deps.emitWorktree('create', {
      taskId: `${WORKTREE_PREFIX}${task.id}`,
      repoPath: task.repoPath,
      memberId,
      allowedPaths: task.writeScope,
    });
    for (let waited = 0; waited <= WORKTREE_CREATE_WAIT_MS; waited += POLL_MS) {
      const row = worktreeRow(task);
      if (isRecord(row) && typeof row.worktreePath === 'string' && row.worktreePath !== '') {
        const path = row.worktreePath;
        // 起点提交：副本建时源仓库的 HEAD（插件的 baseRef）；记不上就当场读副本 HEAD。
        // 收改动只算这之后的，派活 startOne/startProposal 必须拿到非空才敢开工。
        let baseCommit;
        try {
          baseCommit = String(row.baseRef ?? '') || (await headOf(path));
        } catch (error) {
          return { ok: false, error: `工作副本建好但起点提交读不到：${messageOf(error)}` };
        }
        // 登记 workspace.path 和 claim.worktreePath：派活程序起的和命令行自领的件都走这一步。
        const registered = center?.attachWorktree?.(DISPATCHER_ACTOR, {
          taskId: task.id,
          worktreePath: path,
          baseCommit,
          targetBranch,
        });
        if (registered?.ok !== true) {
          return { ok: false, error: `工作副本建好但登记不上：${registered?.error ?? '没回应'}` };
        }
        return {
          ok: true,
          built: true,
          existing: false,
          path,
          cwd: path,
          worktreePath: path,
          baseCommit,
          targetBranch,
        };
      }
      await wait(POLL_MS);
    }
    return { ok: false, error: `${WORKTREE_CREATE_WAIT_MS / 1000} 秒内没建好工作副本` };
  }

  /**
   * 交的时候列出改了哪些文件，验收前不提交，钩子留到并回去时跑。
   * 工作副本里：相对起点提交过的加上还没提交的；起点是副本建时的提交，接着上一件做的从接手时算。
   * 在仓库里原地跑的：和开工时记的那份比，HEAD 动过的、没提交的文件新出现或内容变了的都算。
   * reply：成员最后一条助手回复，交回摘要（「状态：」行连同其后几行）从它抽，跟着改动一起交上去。
   */
  async function collectChanges(task, baseline, reply = '') {
    try {
      const path = task.claim?.worktreePath ?? '';
      if (path !== '') {
        const row = worktreeRow(task);
        const base = task.workspace?.baseCommit || (isRecord(row) ? String(row.baseRef ?? '') : '');
        const committed = await committedSince(base, path);
        const committedAdded = await committedAddedSince(base, path);
        const entries = statusEntries(
          await git(['status', '--porcelain=v1', '-z', '--untracked-files=all'], path),
        );
        const pending = entries.map((entry) => entry.path);
        const pendingAdded = entries
          .filter((entry) => entry.code === '??' || entry.code.includes('A'))
          .map((entry) => entry.path);
        const changedFiles = [...new Set([...committed, ...pending])];
        const deleted = new Set(
          entries.filter((entry) => entry.code.includes('D')).map((entry) => entry.path),
        );
        const addedFiles = [...new Set([...committedAdded, ...pendingAdded])].filter(
          (file) => changedFiles.includes(file) && !deleted.has(file),
        );
        return await collectDelivery({
          changedFiles,
          addedFiles,
          root: path,
          base,
          reply,
          git: (args) => git(args, path),
          size: async (file) => {
            const fs = ctx.fs({ readonlyAllow: [path] });
            return await fs.size(`${path}/${file}`);
          },
          readText: async (file) => {
            const fs = ctx.fs({ readonlyAllow: [path] });
            return await fs.readText(`${path}/${file}`);
          },
        });
      }
      if (task.repoPath === '') return { changedFiles: [], summary: statusSummaryOf(reply) };
      if (!isRecord(baseline)) return { error: '开工时没记下仓库的样子，改动没法核' };
      const now = await snapshot(task.repoPath);
      if (now.head !== baseline.head) {
        // 往仓库里提交了：退回让它改回去也回退不了提交，交给人处理。
        const commits = await committedSince(baseline.head, task.repoPath);
        return {
          error: `往仓库里提交了改动（${commits.join('、') || '见提交记录'}），要人先回退到 ${baseline.head.slice(0, 8)} 再重派`,
          stuck: true,
        };
      }
      const before = baseline.dirty ?? {};
      const touched = new Set([...Object.keys(before), ...Object.keys(now.dirty)]);
      const pending = [...touched].filter((file) => before[file] !== now.dirty[file]);
      const addedFiles = pending.filter((file) => before[file] === undefined);
      return await collectDelivery({
        changedFiles: pending,
        addedFiles,
        root: task.repoPath,
        base: baseline.head,
        reply,
        git: (args) => git(args, task.repoPath),
        size: async (file) => {
          const fs = ctx.fs({ readonlyAllow: [task.repoPath] });
          return await fs.size(`${task.repoPath}/${file}`);
        },
        readText: async (file) => {
          const fs = ctx.fs({ readonlyAllow: [task.repoPath] });
          return await fs.readText(`${task.repoPath}/${file}`);
        },
      });
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) };
    }
  }

  /**
   * 工作副本从没建成：目录不在，或者没记下起点提交。这时这件没有要并回去的改动，
   * 不能记成没并回去，不然排在它后面的永远等下去。
   */
  async function neverBuiltReason(task, row) {
    const path = String(isRecord(row) ? (row.worktreePath ?? '') : (task.workspace?.path ?? ''));
    if (path === '') return '没记下工作副本的位置';
    let exists;
    try {
      exists = await ctx.fs({ readonlyAllow: [path] }).exists(path);
    } catch {
      // 看不到就当不在：没建成的副本不该把下游挡住。
      exists = false;
    }
    if (!exists) return `工作副本目录不在（${path}）`;
    // 目录在就照常并回：起点提交没记下只影响算改动范围，不影响合并；
    // 不能因为没记起点就把有改动的副本当成没建成跳过，那是静默丢代码。
    return '';
  }

  /**
   * 任务作废或重派：把上一任的工作副本删掉（M12/Z9）。删不掉不算成，调用方记失败、下拍再试。
   * 删了就没了：作废是明确不要了；重派是放弃上一任的半成品，不让新成员继承。
   */
  async function removeWorktree(task) {
    const taskId = `${WORKTREE_PREFIX}${task.id}`;
    deps.emitWorktree('remove', { taskId });
    for (let waited = 0; waited <= WORKTREE_WAIT_MS; waited += POLL_MS) {
      const store = ctx[WORKTREES_STORE_SERVICE];
      let gone = true;
      if (isRecord(store) && typeof store.getByTask === 'function') {
        try {
          if (isRecord(store.getByTask(taskId))) gone = false;
        } catch {
          // 登记读不出来就当删了：副本不在登记里，下游不会再找到它。
          gone = true;
        }
      }
      if (gone) return { ok: true };
      await wait(POLL_MS);
    }
    return { ok: false, error: `${WORKTREE_WAIT_MS / 1000} 秒内没删掉工作副本` };
  }

  /** 验收通过：工作副本里的改动提交到它自己的分支，再由工作副本插件并回原来的分支；撞冲突就退回原人在副本里对齐。 */
  async function merge(task) {
    if (task.readOnly) return { ok: true };
    const row = worktreeRow(task);
    // 记着在工作副本里做的却找不到副本：不能当并成了，不然后面的会从没有这件改动的代码上开工。
    if (!isRecord(row)) return { ok: false, error: '找不到这件的工作副本记录，改动没并回去' };
    // 副本从没建成（目录不在、起点没记下）：没有要并的改动，跳过合并，别把下游一直挡着。
    const neverBuilt = await neverBuiltReason(task, row);
    if (neverBuilt !== '') {
      deps.log?.(`任务中心：${task.id} 的工作副本没建成（${neverBuilt}），跳过合并`);
      return { ok: true, skipped: true };
    }
    try {
      if (
        statusEntries(await git(['status', '--porcelain=v1', '-z'], row.worktreePath)).length > 0
      ) {
        await git(['add', '-A'], row.worktreePath);
        await git(['commit', '-m', `任务中心 ${task.id}：${task.title}`], row.worktreePath);
      }
      const targetBranch = await branchOf(row.repoPath);
      const expected = String(task.workspace?.targetBranch ?? '');
      if (expected !== '' && expected !== targetBranch) {
        return {
          ok: false,
          error: `仓库现在在 ${targetBranch} 分支上，不是派活时的 ${expected}；切回 ${expected} 后让主助手再验收一次`,
        };
      }
      const outcome = new Promise((resolve) => {
        const stop = ctx.on('worktrees/state', (payload) => {
          const state = isRecord(payload?.state) ? payload.state : {};
          const info = isRecord(state.merge) ? state.merge : {};
          if (state.op !== 'merge' || info.taskId !== row.taskId) return;
          stop?.();
          // 副本预演撞冲突、已把目标分支合进副本：退回原人原会话对齐，不当成瞬时错重试。
          if (info.conflict === true) {
            const files = Array.isArray(info.conflicts)
              ? info.conflicts.filter((item) => typeof item === 'string')
              : [];
            const errors = Array.isArray(state.errors) ? state.errors : [];
            resolve({
              ok: false,
              conflict: true,
              conflictFiles: files,
              error: errors.join('；') || mergeConflictReturnReason(files),
              retryable: false,
            });
            return;
          }
          const errors = Array.isArray(state.errors) ? state.errors : [];
          const message = errors.join('；');
          resolve(
            errors.length === 0
              ? { ok: true }
              : { ok: false, error: message, retryable: transientGitError(message) },
          );
        });
        void wait(MERGE_WAIT_MS).then(() => {
          stop?.();
          resolve({ ok: false, error: `${MERGE_WAIT_MS / 1000} 秒内没并完，到工作副本里看` });
        });
      });
      deps.emitWorktree('merge', { taskId: row.taskId, targetBranch });
      const result = await outcome;
      // 并成了告诉派活：并回的是 Feng 的源码就排队出新版（self-release.mjs）。
      if (result.ok === true) deps.onMerged?.(task, row.repoPath);
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { ok: false, error: message, retryable: transientGitError(message) };
    }
  }

  const dispatcher = createCenterDispatcher({
    // 点名风的件归内置派活还是交给派满风：设置每拍现读，读不到按关。
    takeFengPins: () => takesFengPinsFromSettings(ctx),
    // 队列见底：这一轮有空位却一件也派不出时叫醒派活方补卡；空位数按各成员 freeSlotsOf 求和。
    queueFreeSlots: () => {
      const rules = deps.dispatchRulesService?.();
      const members = Array.isArray(rules?.get?.()?.members) ? rules.get().members : [];
      const blocked = quotaIssues();
      let total = 0;
      for (const member of members) {
        const memberId = isRecord(member) ? String(member['memberId'] ?? '') : '';
        if (memberId === '') continue;
        total += freeSlotsOf(memberId, { ...deps, quotaBlocked: (id) => blocked.has(id) });
      }
      return total;
    },
    // 队列见底的提醒交给本体那份 shared.notices（server/index.mjs 传进来）：它带任务中心镜像，
    // 才找得到最近派过活的对话。这里另建一份通知块会缺镜像，一调就抛错、弹「任务中心派活出错」提示条（2026-12-09）。
    notifyQueueLow: (text) => deps.notifyQueueLow?.(String(text)),
    // 派活交回只按任务编号写，失联后的补交只认同一个会话（4801a32）：
    // 在这一层按任务号找回会话，带上会话号再交给任务中心。
    center: () => {
      const service = reflected(TASK_CENTER_SERVICE);
      if (!isRecord(service) || typeof service.view !== 'function') return null;
      if (typeof service.submit !== 'function') return service;
      return {
        ...service,
        submit(actor, input, requestId) {
          if (actor?.role === 'dispatcher' && isRecord(input)) {
            const taskId = typeof input.taskId === 'string' ? input.taskId : '';
            for (const [sessionId, entry] of dispatcher.sessions) {
              if (entry?.taskId === taskId) {
                return service.submit({ ...actor, sessionId }, input, requestId);
              }
            }
          }
          return service.submit(actor, input, requestId);
        },
      };
    },
    plan(card, { memberId, duty: failed, task }) {
      const rules = deps.dispatchRulesService();
      const members = rules?.get?.()?.members ?? [];
      // 不在岗、在休息、这件失败过的都不挑；代码、脚本、测试类的活再只留风，本机没登记的不进候选。
      const baseDuty = {
        ...planDuty(deps.duty?.(), failed),
        ...memberFitDuty(task, {
          memberId,
          memberIds: members.map((member) => member.memberId),
          available: availableMemberIdsOf(reflected(MEMBER_REGISTRY_SERVICE)),
        }),
      };
      // 不点名的活跳过额度用完的成员；点名的留着走名额闸门，好把排队原因写清楚。
      const duty = { ...baseDuty };
      const blocked = quotaIssues();
      const quotaReasons = {};
      for (const [blockedId, issue] of blocked) {
        quotaReasons[blockedId] = quotaIssueText(issue);
        if (blockedId !== memberId) duty[blockedId] = false;
      }
      if (Object.keys(quotaReasons).length > 0) {
        // 原因挂在 duty 上给内部追原因，不让规则把「额度」当成一个成员。
        Object.defineProperty(duty, 'quotaReasons', { value: quotaReasons, enumerable: false });
      }
      const candidates = candidateIds(members, baseDuty);
      const allQuotaBlocked =
        blocked.size > 0 && candidates.length > 0 && candidates.every((id) => blocked.has(id));
      if (rules === null) return memberId ? { memberId, fallbacks: [] } : null;
      const capacities = Object.fromEntries(
        members
          .map((member) => member.memberId)
          .filter((memberId) => typeof memberId === 'string' && memberId !== '')
          .map((memberId) => [
            memberId,
            blocked.has(memberId) ? 0 : Number(deps.limitOf(memberId)),
          ]),
      );
      const checked =
        typeof rules.preflight === 'function'
          ? rules.preflight(
              planRequest(card, task, { memberId, duty, capacities }),
              deps.runningCountsByMember(),
            )
          : {
              plan: rules.plan(
                planRequest(card, task, { memberId, duty }),
                deps.runningCountsByMember(),
              ),
            };
      const plan = checked.plan;
      const taskId = typeof task?.id === 'string' ? task.id : '';
      const chosen =
        isRecord(plan) && typeof plan.memberId === 'string' && plan.memberId !== '' ? plan : null;
      if (chosen !== null && blocked.has(chosen.memberId)) {
        rememberQuotaBlock(taskId, blocked.get(chosen.memberId));
      } else if (typeof memberId === 'string' && memberId !== '' && blocked.has(memberId)) {
        rememberQuotaBlock(taskId, blocked.get(memberId));
      } else if (chosen === null && allQuotaBlocked) {
        // 排队原因优先写成员会话报的那句人话：体检/额度窗口的原因信息少，放后面。
        const issues = [...blocked.values()];
        rememberQuotaBlock(
          taskId,
          issues.find((issue) => isRecord(issue) && typeof issue['text'] === 'string') ?? issues[0],
        );
      } else if (taskId !== '') {
        quotaBlockedTasks.delete(taskId);
      }
      if (checked.ok !== false) preflightReasons.delete(taskId);
      if (checked.ok === false) {
        const why = (checked.blockers ?? checked.problems ?? []).join('；') || '没有成员能接';
        if (taskId !== '') preflightReasons.set(taskId, why);
        const text = `任务中心预检未通过：${why}`;
        const at = Date.now();
        for (const [old, time] of preflightLogTimes) {
          if (at - time >= MEMORY_LOG_WINDOW_MS) preflightLogTimes.delete(old);
        }
        if (!preflightLogTimes.has(text)) {
          preflightLogTimes.set(text, at);
          deps.log?.(text);
        }
        return null;
      }
      return chosen;
    },
    preflightReason: (taskId) => preflightReasons.get(taskId) ?? '',
    freeSlots: (memberId) => {
      const blocked = quotaIssues();
      return freeSlotsOf(memberId, { ...deps, quotaBlocked: (id) => blocked.has(id) });
    },
    // ACP 已报在跑的会话号：freeSlots 照它比对，同一个会话不扣两遍。
    runningSessionIds: () => reportedRunning,
    limitOf: (memberId) => Number(deps.limitOf(memberId)),
    newSessionId: (memberId, taskId) => `center-${taskId}-${memberId}-${Date.now().toString(36)}`,
    labelOf: (memberId) => (typeof deps.labelOf === 'function' ? deps.labelOf(memberId) : memberId),
    prepareWorkspace,
    start: (config, prompt) => deps.startAndPrompt(config, prompt),
    // 退回续聊、接着做下一件都算发起一轮：先给工作副本打检查点（打不上不挡活），再把话发出去。
    prompt: ({ memberId, sessionId, taskId, worktreePath, text }) => {
      deps.promptCheckpoint?.({ taskId, memberId, worktreePath });
      noteSessionActivity(taskId, sessionId);
      deps.emitAcp('prompt', { sessionId, memberId, text });
    },
    // ACP 不回 closed 帧：发完关会话命令再照 failMemberStart 的做法把这条标成已关，
    // 运行计数和名额当场让出来，不留在「在跑」里占着。
    close: ({ memberId, sessionId }) => {
      deps.emitAcp('close', { sessionId, memberId });
      forgetReportedRunning(sessionId);
      if (typeof ctx.emit === 'function') {
        ctx.emit(ACP_STATE_EVENT, { sessionId, memberId, status: 'closed' });
      }
    },
    collectChanges,
    merge,
    snapshot,
    removeWorktree,
    /** 接着做的那件从哪个提交开始；读不到就从副本建时算。 */
    headOf,
    paused: deps.paused,
    now: () => Date.now(),
    recordSkipped: (entry) => deps.recordSkipped?.(quotaSkipOf(entry)),
    log: deps.log,
  });
  // ACP 报在跑时先把会话号记下：回帧可能比派活这边建好的会话早到，按会话号比对才不扣重。
  const onAlive = dispatcher.onAlive;
  dispatcher.onAlive = (sessionId) => {
    if (typeof sessionId === 'string' && sessionId !== '') reportedRunning.add(sessionId);
    return onAlive(sessionId);
  };
  // 会话的思考、输出等回帧由派活收到：只认这几种事件，心跳和续租不刷新判活计时。
  const onUpdate = dispatcher.onUpdate;
  dispatcher.onUpdate = (payload) => {
    const sessionId = typeof payload?.sessionId === 'string' ? payload.sessionId : '';
    const entry = sessionId === '' ? undefined : dispatcher.sessions.get(sessionId);
    if (isRecord(entry) && SESSION_ACTIVITY_KINDS.has(payload?.kind)) {
      noteSessionActivity(entry.taskId, sessionId);
    }
    return onUpdate(payload);
  };
  // 看门狗先判过失联的件，center-dispatch 只收「进行中」的，交回正文会困在会话记录里。
  // 这里按同一个会话、同一个代际号补交，让「状态：做完」落成 submission、转待验收。
  const onAttention = dispatcher.onAttention;
  dispatcher.onAttention = async (payload) => {
    const sessionId = typeof payload?.sessionId === 'string' ? payload.sessionId : '';
    if (payload?.reason === 'completed' && sessionId !== '') {
      const entry = dispatcher.sessions.get(sessionId);
      if (isRecord(entry) && typeof entry.taskId === 'string') {
        const center = reflected(TASK_CENTER_SERVICE);
        if (
          isRecord(center) &&
          typeof center.view === 'function' &&
          typeof center.submit === 'function'
        ) {
          const view = center.view();
          const task = (Array.isArray(view?.tasks) ? view.tasks : []).find(
            (item) => item?.id === entry.taskId,
          );
          if (isRecord(task) && task.status === 'lost' && task.lastSessionId === sessionId) {
            const text = typeof entry.reply === 'string' ? entry.reply : '';
            const summary = statusSummaryOf(text);
            let delivery = { changedFiles: [], summary };
            try {
              // 工作副本还在的话照常收改动；收不到也按正文补交，不能让交回困在会话里。
              const staged = {
                ...task,
                claim: {
                  ...(isRecord(task.claim) ? task.claim : {}),
                  worktreePath: typeof entry.worktreePath === 'string' ? entry.worktreePath : '',
                },
              };
              const collected = await collectChanges(staged, entry.baseline, text);
              if (isRecord(collected) && collected.error === undefined) delivery = collected;
            } catch {
              // 同上：补交优先。
            }
            center.submit(
              { role: 'dispatcher', sessionId },
              {
                taskId: entry.taskId,
                summary: typeof delivery.summary === 'string' ? delivery.summary : summary,
                changedFiles: Array.isArray(delivery.changedFiles) ? delivery.changedFiles : [],
                artifacts: delivery.artifacts,
                diffs: delivery.diffs,
                ...(Number.isFinite(task.claimEpoch) ? { claimEpoch: task.claimEpoch } : {}),
              },
            );
          }
        }
      }
    }
    return onAttention(payload);
  };
  // 管道操作暴露出去：命令行自领的件也能按编号备工作副本，不必经过自动派活。
  dispatcher.prepareWorkspace = (taskId, memberId) => prepareWorkspace(taskId, memberId);
  // 界面看的跳过原因和状态里记的同一份：都把额度挡下的名额/没成员改写成「额度用完」。
  const rawSkipped = dispatcher.skipped;
  dispatcher.skipped = () => rawSkipped().map(quotaSkipOf);
  /** 体检监听随派活接线一起收掉，热卸载时不留事件占用。 */
  dispatcher.stopQuotaReport = typeof stopQuotaReport === 'function' ? stopQuotaReport : undefined;
  dispatcher.stopReportedCleanup =
    typeof stopReportedCleanup === 'function' ? stopReportedCleanup : undefined;
  /** 测试与诊断用：只拷一份已报在跑的会话号，不把集合本身交出去。 */
  dispatcher.reportedSessionIds = () => new Set(reportedRunning);
  return dispatcher;
}
