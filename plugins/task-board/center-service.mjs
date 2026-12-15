/**
 * 任务中心服务：把状态机接上存档和事件。每次动作后把改了的任务和事件写盘，再通知界面和派活。
 * 调用方（派活插件、MCP、界面）都只经这里读写任务；谁能做什么由状态机按角色判。
 */
import {
  accept,
  attachWorktree,
  cancel,
  claim,
  commanderBeat,
  commanderRelease,
  commanderTake,
  COMMANDER_IDLE_MS,
  SCHEDULER_AWAY_MS,
  createCenter,
  current,
  edit,
  followUpOf,
  heartbeat,
  mergeDone,
  approveProposal,
  publish,
  propose,
  processExited,
  reassign,
  reject,
  renew,
  requeue,
  recordUsage,
  sessionFailed,
  snapshotOf,
  STATUS,
  startBySelf,
  stuck,
  submit,
  sweep,
  taskCard,
  touchScheduler,
  viewCenter,
  commitChecked,
  watchAlert,
  watchDecision,
} from './center.mjs';
import { checkCommits, runGitWith } from './server/commit-check.mjs';
import { commitsIn } from './center/submit.mjs';
import { normalizeCommander, normalizeTask, seqOfId } from './center/core.mjs';
import { isFinishedTask } from './center/sweep.mjs';

/** 计时用基座的 performance：本地声明一下，免得 eslint 当未定义全局。 */
const performance = globalThis.performance;

/** 界面上看最近多少条事件；存档里全都留着。 */
export const RECENT_EVENT_LIMIT = 200;
/** 存档没有轻量戳（老替身）时，便宜探测之外最多隔多久整份重读一次：兜住只改任务行、不写事件的外部直写。
 *  真存档有 probeStamp：一条 SQL 就看得出外部直改，不再靠这 10 秒兜底整份重读。 */
const FULL_RELOAD_FALLBACK_MS = 10_000;
/**
 * 已结束满这么久的件挪进归档表（走查 55）：三天。近期结束的留在活跃表，右栏「刚做完」、
 * 接着做的下一件、看门狗收尾都还看得见；再老的只在翻「已结束」页、按编号查、出报告时从归档里取。
 */
export const ARCHIVE_AFTER_MS = 3 * 24 * 60 * 60 * 1000;
/** 一轮最多挪多少件：data 大字段要在库里搬一遍，一次事务别太长，积压的分几轮挪完。 */
export const ARCHIVE_BATCH = 100;
/** 动作的输入里会指着别的件的几个字段：指着的件在归档里就先挪回来，再跑动作。 */
const REFERENCE_KEYS = ['taskId', 'parentId', 'dependsOn', 'taskIds'];

/** 这些动作只改在岗记录这份 meta，没有任务改动也要写盘，重启后还在。 */
const META_ONLY_ACTIONS = new Set(['commanderBeat']);

const ACTIONS = {
  publish,
  propose,
  approveProposal,
  edit,
  cancel,
  claim,
  startBySelf,
  renew,
  heartbeat,
  attachWorktree,
  submit,
  commitChecked,
  stuck,
  accept,
  reject,
  reassign,
  sessionFailed,
  processExited,
  requeue,
  recordUsage,
  mergeDone,
  current,
  watchAlert,
  watchDecision,
  commanderTake,
  commanderRelease,
  commanderBeat,
};

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value) {
  return typeof value === 'string' ? value : '';
}

/**
 * 侧边会话：从原会话另开的那条讨论，会话上标 kind 为 side。
 * 推卡时传进来的是会话视图，也可以直接给会话种类或编号。
 */
function isSideSession(session) {
  if (typeof session === 'string') return session === 'side';
  return isRecord(session) && session.kind === 'side';
}

function metaOf(center) {
  // 只读这七个字段，不为一条 meta 把所有任务深拷贝一遍；任务快照另有 snapshotOf 负责。
  return {
    seq: center.seq,
    schedulerSeenAt: center.schedulerSeenAt,
    // 自动通过的抽样计数：每五件抽一件留给主会话，重启后接着算。
    autoAcceptCount: Number.isFinite(center.autoAcceptCount) ? center.autoAcceptCount : 0,
    // 在岗指挥：谁、从何时起、最后一次动静，都随 meta 一起存、一起读。
    commander: center.commander,
  };
}

/** 库的便宜指纹：meta 的 rev、任务条数、各任务 rev 之和；三样全一样就认为库没变。
 *  count 不给时按 tasks 的条数算（整份 load 的老口径）。 */
function fingerprintOf(loaded, count = null) {
  const revs = isRecord(loaded?.taskRevs) ? loaded.taskRevs : {};
  let sum = 0;
  for (const rev of Object.values(revs)) {
    if (Number.isFinite(rev)) sum += rev;
  }
  const rows =
    Number.isFinite(count) && count !== null
      ? count
      : Array.isArray(loaded?.tasks)
        ? loaded.tasks.length
        : 0;
  const meta = Number.isFinite(loaded?.metaRev) ? loaded.metaRev : 0;
  return `${meta}:${rows}:${sum}`;
}

/** 存档轻量戳拼成短串：meta 的 rev、行数、rev 之和；形状不对回 null，调用方按「可能变了」处理。 */
function stampKeyOf(stamp) {
  if (!isRecord(stamp)) return null;
  const parts = [stamp.metaRev, stamp.count, stamp.revSum].map(Number);
  if (!parts.every((part) => Number.isFinite(part))) return null;
  return parts.join(':');
}

/**
 * 写盘成功后库的戳应该是什么：写前戳加上这一批——meta 那一行总写一次（没有就新建、rev 记 1），
 * 新建的件行数加一、rev 记 1，改的件 rev 加一。和存档在事务里回的戳一样，才说明写前内存和库是齐的。
 */
function predictedStampKey(before, inserted, written) {
  if (before === null) return null;
  const [meta, count, sum] = before.split(':').map(Number);
  if (![meta, count, sum].every((part) => Number.isFinite(part))) return null;
  return [meta === 0 ? 1 : meta + 1, count + inserted, sum + written].join(':');
}

/**
 * 视图签名：按编号排序的「编号:rev」短串（末尾带 meta 的 rev），不 JSON.stringify 整份任务。
 * 内容没变串就不变；库没变时要重建前的这份和重建后比，一样就不发状态。
 */
function viewSignature(tasks, revs, metaRev) {
  const entries = (Array.isArray(tasks) ? tasks : [])
    .map((task) => ({
      id: typeof task?.id === 'string' ? task.id : '',
      rev: Number.isFinite(revs?.[task?.id]) ? revs[task.id] : 0,
    }))
    .sort((left, right) => {
      const leftNumber = /^t(\d+)$/.exec(left.id);
      const rightNumber = /^t(\d+)$/.exec(right.id);
      if (leftNumber !== null && rightNumber !== null) {
        return Number(leftNumber[1]) - Number(rightNumber[1]) || left.rev - right.rev;
      }
      return left.id < right.id ? -1 : left.id > right.id ? 1 : left.rev - right.rev;
    })
    .map((entry) => `${entry.id}:${entry.rev}`)
    .join('|');
  return Number.isFinite(metaRev) ? `${entries}@${metaRev}` : entries;
}

/**
 * store：任务中心存档（task-center:store），没有就只在内存里（单测和存档坏了时）。
 * onChange(view, result)：每次动作后调用，插件拿它发状态事件。
 */
export function createCenterService({
  store = null,
  now = Date.now,
  onChange = () => undefined,
  exec = null,
  backgroundTasks = true,
  onTimeoutAlert = () => undefined,
} = {}) {
  /** 异步核提交号的 git 能力：基座注入的受控执行器，不在这里起进程。 */
  const runGit = runGitWith(exec);
  let loaded = { meta: null, tasks: [], skipped: [] };
  let recent = [];
  /** 存档出的毛病，给界面看；整份读不出来时任务中心不接任何改动，免得空的盖掉存档里的。 */
  let storeProblem = '';
  let storeBroken = false;
  /** 服务收尾标志：dispose 后异步核真/自动验收不再碰库。 */
  let disposed = false;
  /** 外部 signal：只有卸载/收尾才终止还在跑的验收进程，超时本身不发终止信号。 */
  const verifyAbort = new globalThis.AbortController();
  let center;
  /** 库版本：库或内存里的中心变一次就加一；看视图、统计要不要重算都按它。 */
  let centerVersion = 0;
  /** 缓存的那份整份视图：库没变就一直用，只把按此刻算的字段（租约剩余等）换新。 */
  let viewCache = null;
  /** 每件已结束的件算好的视图项（键是编号，值带当时那件对象）：终态不再改，变动时按件作废。 */
  let taskViewEntries = new Map();
  /** 每段耗时（毫秒）：给基座日志一行看时间花在哪，takeTimings 取走后清零。 */
  const timings = { probe: 0, load: 0, rebuild: 0, signature: 0, view: 0 };
  /** 同一请求的重放回执：带 requestId 的请求只应用一次，重复的回上次结果，不重跑、不重复记事件。 */
  const appliedResults = new Map();
  /** 读库时一并存下的行版本，写盘时按它做条件写；不带 rev 的存档（老代码/替身）这两样是空。 */
  let taskRevs = {};
  let metaRev;
  /** 上一次重读时库的便宜指纹（meta 的 rev、任务条数、rev 之和）：没变就不重建、不发事件。 */
  let lastFingerprint = null;
  /** 上一次重读时读到的最新事件序号：序号没变就说明库没动，跳过整份 load（只读快照的便宜探测）。 */
  let lastProbeSeq = null;
  /** 上一次整份重读的时间：不写事件的外部直写（只改任务行）探测看不出来，最多隔这么久整份重读一次兜底。 */
  let lastFullLoadAt = null;
  /** 内存和库对齐时库的轻量戳（存档有 probeStamp 才有）：查询前一条 SQL 比一下，一样就整份不读。
   *  重读时取的是读之前那一刻的戳，读的途中别处又写了，下一次比对照样对不上、照样重读。 */
  let lastStamp = null;
  /** 取库的轻量戳；存档没有这个口子或读不出来回 null，走老的事件序号探测。 */
  function probeStampNow() {
    if (store === null || typeof store.probeStamp !== 'function') return null;
    try {
      return stampKeyOf(store.probeStamp());
    } catch {
      return null;
    }
  }
  /** 只读最近一条事件的序号；读不出来回 null，调用方按「可能变了」处理。 */
  function probeSeqNow() {
    if (store === null) return null;
    try {
      const probe = store.recentEvents(1);
      const latest = Array.isArray(probe) && probe.length > 0 ? probe[probe.length - 1] : null;
      return latest !== null && Number.isFinite(Number(latest?.seq)) ? Number(latest.seq) : null;
    } catch {
      return null;
    }
  }
  /** 库或内存里的中心变了：版本加一，缓存的那份视图作废；
   *  给了动过的编号就连带作废这几件的视图项（以及它们的上级、下级，那几件的「上级/下级」跟着变）。 */
  function bumpVersion(changedIds = null) {
    centerVersion += 1;
    viewCache = null;
    if (changedIds === null) {
      taskViewEntries.clear();
      return;
    }
    if (changedIds.length === 0) return;
    const drop = new Set(changedIds);
    for (const id of changedIds) {
      const task = center.tasks.get(id);
      if (task !== undefined && typeof task.parentId === 'string' && task.parentId !== '') {
        drop.add(task.parentId);
      }
      for (const other of center.tasks.values()) {
        if (other.parentId === id) drop.add(other.id);
      }
    }
    for (const id of drop) taskViewEntries.delete(id);
  }

  /** 排队原因（能不能领、为什么领不了、下级是谁）只跟这些字段有关：拼一份签名，签名没变、
   *  这件也没换对象的，视图项就照旧用；心跳只改租约的不算变动。 */
  function blockingSignatureOf() {
    let text = '';
    for (const task of center.tasks.values()) {
      const flags = `${task.container === true ? 1 : 0}${task.held === true ? 1 : 0}${task.needsSplit === true ? 1 : 0}${task.proposal ? 1 : 0}${task.dispatchRequested === true ? 1 : 0}${task.interrupted != null ? 1 : 0}`;
      text += `|${task.id}:${task.status}:${task.parentId}:${task.title}:${task.taskType}:${task.pinnedMember}:${flags}:${task.merge?.status ?? ''}:${(task.dependsOn ?? []).join(',')}:${(task.writeScope ?? []).join(',')}`;
    }
    return text;
  }

  /** 按此刻换新视图里随时间变的几个字段：租约剩余、主脑多久没露面、在岗指挥闲了多久。
   *  其余字段（能不能领、为什么领不了、下级、计数）跟库内容和版本走，库没变就不用重算。 */
  function refreshViewTimes(view, at) {
    const tasks = view.tasks.map((task) =>
      task.claim == null ? task : { ...task, leaseLeftMs: Math.max(0, task.claim.leaseUntil - at) },
    );
    return {
      ...view,
      tasks,
      schedulerAway: at - center.schedulerSeenAt > SCHEDULER_AWAY_MS,
      commander:
        center.commander === null
          ? null
          : {
              ...center.commander,
              idle: at - center.commander.lastBeatAt >= COMMANDER_IDLE_MS,
            },
    };
  }

  /**
   * 库变了以后按件接上：编号集合和读不出来的行都没变、变了的件都不带依赖时，只换这几件，
   * 已通过、已作废的那些件一个都不重建。接不上回 false，由调用方整份重建。
   * 读哪几件由存档给的 taskRevs 定：rev 没变的件内容就是旧的那份，不必再解析一遍。
   */
  function tryApplyIncremental(nextLoaded, skipped, previousRevs) {
    if (center === undefined || storeBroken) return false;
    const nextRevs = isRecord(nextLoaded?.taskRevs) ? nextLoaded.taskRevs : {};
    const nextIds = Object.keys(nextRevs);
    if (nextIds.length !== Object.keys(previousRevs).length) return false;
    if (skipped.length !== center.reservedIds.size) return false;
    for (const id of skipped) if (!center.reservedIds.has(id)) return false;
    const byId = new Map();
    for (const task of Array.isArray(nextLoaded.tasks) ? nextLoaded.tasks : []) {
      if (isRecord(task) && typeof task.id === 'string') byId.set(task.id, task);
    }
    // 增量重读只带回变了的几行：byId 里只该有这几件，不能要求它凑齐全表。
    const changed = [];
    for (const id of nextIds) {
      if (!Object.hasOwn(previousRevs, id)) return false;
      if (previousRevs[id] !== nextRevs[id]) changed.push(id);
    }
    // 一次改这么多件（批量导入、编号整批换）就不按件接了：逐件判断的收益反而不如整份重建。
    if (changed.length === 0 || changed.length > 300) return false;
    for (const id of changed) {
      const task = byId.get(id);
      if (!isRecord(task)) return false;
      // 带依赖的件一改就可能牵扯别的件的成环判断：留给整份重建，别漏报。
      if (Array.isArray(task.dependsOn) && task.dependsOn.length > 0) return false;
      if (typeof task.status !== 'string' || !Object.values(STATUS).includes(task.status)) {
        return false;
      }
      // 父件在内存中心里就行：增量只带回变了的件，父件没变就不在 byId，不能因此判失败。
      if (
        typeof task.parentId === 'string' &&
        task.parentId !== '' &&
        !center.tasks.has(task.parentId)
      ) {
        return false;
      }
    }
    for (const id of changed) center.tasks.set(id, normalizeTask(byId.get(id)));
    // 读出来的 meta（序号、露面时间、在岗）跟着换：这几样不重建任务表。
    const meta = isRecord(nextLoaded.meta) ? nextLoaded.meta : {};
    let highest = 0;
    for (const id of center.tasks.keys()) highest = Math.max(highest, seqOfId(id));
    center.seq = Math.max(Number.isFinite(meta.seq) ? meta.seq : 0, highest);
    center.schedulerSeenAt = Number.isFinite(meta.schedulerSeenAt) ? meta.schedulerSeenAt : 0;
    center.autoAcceptCount =
      Number.isFinite(meta.autoAcceptCount) && meta.autoAcceptCount > 0
        ? Math.trunc(meta.autoAcceptCount)
        : 0;
    center.commander = normalizeCommander(meta.commander);
    // 换掉的这几件（和它们的上级、下级）视图项跟着作废：变了的件已经是新对象，上面的判断会重算。
    bumpVersion(changed);
    // 换掉的这几件原来报的毛病跟着收掉：它们现在读得出来、状态也认得。
    if (Array.isArray(center.problems) && center.problems.length > 0) {
      center.problems = center.problems.filter(
        (line) => !changed.some((id) => line.includes(`任务 ${id} `)),
      );
    }
    return true;
  }

  /** 重读存档：先做便宜探测（只读最近一条事件的序号），序号没变就整份 load 都不做、不重建、不发事件；
   *  序号变了才整份重读、重建内存里的中心（直写桥在后台写进库的任务要重读才看得见）；读不出来时留住现有内存。
   *  force=true 时跳过便宜探测、一定整份重读：写盘撞车后重跑动作前用，那一次必须拿到最新库。 */
  function reload(force = false) {
    const wasBroken = storeBroken;
    // 便宜探测：存档有轻量戳就一条 SQL 取 meta 的 rev、行数和 rev 之和，和内存对齐时记下的那份比；
    // 没有（老替身）才只读最近一条事件的序号，外加 10 秒兜底整份重读。
    // 整份 load（读并解析全部任务行）是这条只读快照的主要开销，跳过它状态命令就不再被库读拖住。
    const probeStartedAt = performance.now();
    const stamp = probeStampNow();
    const probeSeq = stamp === null ? probeSeqNow() : lastProbeSeq;
    timings.probe += performance.now() - probeStartedAt;
    if (!force && !storeBroken && center !== undefined) {
      // 戳一样：自上次对齐后谁都没动过库（外部直改任务行也会改 rev），不整份重读、不重建、不发状态。
      if (stamp !== null && stamp === lastStamp) return false;
      const fresh = lastFullLoadAt !== null && now() - lastFullLoadAt < FULL_RELOAD_FALLBACK_MS;
      if (
        stamp === null &&
        fresh &&
        probeSeq !== null &&
        lastProbeSeq !== null &&
        probeSeq === lastProbeSeq
      ) {
        return false;
      }
    }
    const before =
      center === undefined ? null : viewSignature([...center.tasks.values()], taskRevs, metaRev);
    let nextLoaded = { meta: null, tasks: [], skipped: [] };
    let nextRecent = [];
    let nextBroken = false;
    let nextProblem = '';
    /** 这次读出来、和上次不一样的指纹；全部读成功后才记帐，中途出错不算。 */
    let nextFingerprint = null;
    /** 这次是不是按件重读的结果：true 时 loaded.tasks 只含变了的几件，整份重建前要补读完整表。 */
    let usedIncremental = false;
    if (store !== null) {
      try {
        const loadStartedAt = performance.now();
        // 库变了先试用按件重读：只取 rev 变了的几行，已通过、已作废的件不跟着整份重建。
        // 首次、强制重读、坏档恢复、存档没有按件接口时走整份 load。
        if (
          center !== undefined &&
          !force &&
          !storeBroken &&
          typeof store.loadSince === 'function' &&
          Object.keys(taskRevs).length > 0 &&
          Array.isArray(loaded?.tasks)
        ) {
          const since = store.loadSince(taskRevs);
          timings.load += performance.now() - loadStartedAt;
          if (
            since.idsChanged !== true &&
            isRecord(since.taskRevs) &&
            Object.keys(since.taskRevs).length === Object.keys(taskRevs).length
          ) {
            const fingerprint = fingerprintOf(
              { metaRev: since.metaRev, taskRevs: since.taskRevs },
              Object.keys(since.taskRevs).length,
            );
            if (fingerprint === lastFingerprint && !storeBroken) {
              // 事件序号变了但每件的内容没变：不重建、不读事件，和整份 load 的老行为一致。
              lastProbeSeq = probeSeq;
              lastStamp = stamp;
              return false;
            }
            // 变了的行里有读不出来的：退回整份重读，按老规矩保留原来的坏行。
            if (!Array.isArray(since.skipped) || since.skipped.length === 0) {
              nextLoaded = {
                meta: since.meta,
                tasks: since.tasks,
                skipped: [...center.reservedIds],
                taskRevs: since.taskRevs,
                ...(Number.isFinite(since.metaRev) ? { metaRev: since.metaRev } : {}),
                ...(since.metaBroken === true ? { metaBroken: true } : {}),
              };
              nextRecent = store.recentEvents(RECENT_EVENT_LIMIT);
              nextFingerprint = fingerprint;
              usedIncremental = true;
            }
          }
          lastFullLoadAt = now();
        }
        if (!usedIncremental) {
          nextLoaded = store.load();
          timings.load += performance.now() - loadStartedAt;
          lastFullLoadAt = now();
          const fingerprint = fingerprintOf(nextLoaded);
          // 强制重读（写盘撞车、动作或写盘出错后对齐）一定照库重建：内存可能已被这次动作改过，
          // 指纹一样也不能早退，不然重跑动作会在改过的内存上再跑一遍（第 12 项双执行）。
          if (!force && fingerprint === lastFingerprint && !storeBroken) {
            // 库没变：不重建 center、不读事件、不发状态。
            // 刚才是坏档（storeBroken）时不早退：这次读出来了要把坏档状态清掉，界面才能继续接改动。
            lastProbeSeq = probeSeq;
            lastStamp = stamp;
            return false;
          }
          nextRecent = store.recentEvents(RECENT_EVENT_LIMIT);
          nextFingerprint = fingerprint;
        }
      } catch (error) {
        nextBroken = true;
        nextProblem = `任务中心存档读不出来（${error instanceof Error ? error.message : String(error)}），先不接任何改动，重启应用再试`;
      }
    }
    if (nextBroken && center !== undefined) {
      // 存档临时读不出来：不拿空表盖掉内存里已经有的任务。
      storeBroken = true;
      storeProblem = nextProblem;
      lastStamp = null;
      return false;
    }
    lastFingerprint = nextFingerprint;
    lastProbeSeq = probeSeq;
    lastStamp = nextBroken ? null : stamp;
    loaded = nextLoaded;
    // 上一回各件的行版本：增量接上时要按它看出哪几件真变了（赋值以后 taskRevs 就是新的了）。
    const previousRevs = taskRevs;
    taskRevs = isRecord(nextLoaded?.taskRevs) ? { ...nextLoaded.taskRevs } : {};
    metaRev = Number.isFinite(nextLoaded?.metaRev) ? nextLoaded.metaRev : undefined;
    recent = nextRecent;
    storeBroken = nextBroken;
    storeProblem = nextProblem;
    let skipped = Array.isArray(loaded.skipped) ? loaded.skipped : [];
    const problems = [];
    if (skipped.length > 0) {
      problems.push(`存档里有 ${skipped.length} 件读不出来（${skipped.join('、')}），原样留着没动`);
    }
    if (loaded.metaBroken === true) {
      // 序号那一行读不出来：序号按已有任务最大的往下排，不撞号。
      problems.push('存档里记序号的那一行读不出来，序号按已有任务接着排');
    }
    if (problems.length > 0) storeProblem = problems.join('；');
    // 库变了：能按件接上就只换变了的任务，已通过、已作废的件不跟着重建；接不上才整份重建。
    // 强制重读是为了把内存对齐回库：这一刻内存可能已被动作改过，按件接只换库里变了的几件，
    // 被改过、库里没变的那件会原样留着改过的样子，所以强制时一律整份重建。
    let incremental = force ? false : tryApplyIncremental(nextLoaded, skipped, previousRevs);
    if (!incremental && usedIncremental) {
      // 增量结果只含变了的几件：拿它整份重建会把没变的件全丢（复审 t2219）。
      // 先整份重读取完整表，再用完整表重建；taskRevs、指纹、读不出来的编号也按完整表记，能自己恢复。
      const fullStartedAt = performance.now();
      nextLoaded = store.load();
      timings.load += performance.now() - fullStartedAt;
      lastFullLoadAt = now();
      lastFingerprint = fingerprintOf(nextLoaded);
      loaded = nextLoaded;
      skipped = Array.isArray(nextLoaded.skipped) ? nextLoaded.skipped : [];
      taskRevs = isRecord(nextLoaded?.taskRevs) ? { ...nextLoaded.taskRevs } : {};
      metaRev = Number.isFinite(nextLoaded?.metaRev) ? nextLoaded.metaRev : undefined;
      nextRecent = store.recentEvents(RECENT_EVENT_LIMIT);
      recent = nextRecent;
      incremental = false;
      // 读不出来的件和坏 meta 的提示按重读结果重算。
      problems.length = 0;
      if (skipped.length > 0) {
        problems.push(
          `存档里有 ${skipped.length} 件读不出来（${skipped.join('、')}），原样留着没动`,
        );
      }
      if (loaded.metaBroken === true) {
        problems.push('存档里记序号的那一行读不出来，序号按已有任务接着排');
      }
      if (problems.length > 0) storeProblem = problems.join('；');
    }
    const rebuildStartedAt = performance.now();
    if (!incremental) {
      center = createCenter({
        ...(isRecord(loaded.meta) ? loaded.meta : {}),
        tasks: loaded.tasks,
        reservedIds: skipped,
      });
      // 载入查出来的毛病（非法状态、依赖成环）和读不出来的并在一起报给界面，任务本身原样留着。
      if (Array.isArray(center.problems) && center.problems.length > 0) {
        problems.push(...center.problems);
      }
      if (problems.length > 0) storeProblem = problems.join('；');
    }
    timings.rebuild += performance.now() - rebuildStartedAt;
    const signatureStartedAt = performance.now();
    const after = viewSignature([...center.tasks.values()], taskRevs, metaRev);
    timings.signature += performance.now() - signatureStartedAt;
    // 库动过：缓存的那份视图作废，下一条命令按新库现算一次。
    // 按件接上时上面已经按动过的编号作废过视图项，这里不再整份清掉。
    if (!incremental) bumpVersion();
    // 坏档刚恢复（storeBroken 从真变假）也算变：签名里没有 storeProblem，不比这个界面上的
    // 「读不出来」提示不会清掉。
    return before === null || before !== after || wasBroken !== storeBroken;
  }

  reload();

  /** 动作前的整份内存快照：只给没有存档的纯内存模式用（单测、存档坏了），出错按它退回。
   *  有存档时不再每次动作都整表深拷贝：出错改为从库强制重读对齐（库里就是动作前那样）。 */
  function snapshotCenter() {
    return { ...snapshotOf(center), reservedIds: [...center.reservedIds] };
  }

  /** 退回动作前的内存：存档没写成，库里就是动作前那样，按快照重建一份内存中心。 */
  function restoreCenter(snapshot) {
    center = createCenter(snapshot);
    bumpVersion();
  }

  /** 动作或写盘出错后把内存对齐回动作前：纯内存模式按快照退回，有存档就强制整份重读库重建。 */
  function realign(snapshot) {
    if (snapshot !== null) {
      restoreCenter(snapshot);
      return;
    }
    if (store !== null) reload(true);
  }

  /** 写盘失败的回报：给调用方一句中文原因，不把裸异常抛出去。 */
  function saveFailure(error) {
    const reason = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      error: `任务没存进任务库（${reason}），这次动作没算，请稍后再试`,
      events: [],
      changed: [],
    };
  }

  /**
   * 把这次动作的结果按读到时的行版本写盘。存档层回冲突（别处刚改过这件）就重读库、在新状态上
   * 把这次动作整个重跑一遍，最多 3 次；还冲突就回 ok:false 让调用方重试，绝不拿旧内存硬写。
   * meta 也按 rev 写，这样别处改的暂停、露面时间不会被这边的旧内存冲掉。
   * requestId 和任务、事件同一个事务记进台账；重复的请求不再跑动作，回上次结果。
   */
  function commit(requestId, run, forceSave = false) {
    const key = typeof requestId === 'string' && requestId !== '' ? requestId : '';
    if (key !== '') {
      const cached = appliedResults.get(key);
      if (cached !== undefined) return cached;
      if (typeof store?.isApplied === 'function' && store.isApplied(key)) {
        const replay = { ok: true, error: '', events: [], changed: [], returned: true };
        appliedResults.set(key, replay);
        return replay;
      }
    }
    for (let attempt = 0; attempt < 3; attempt += 1) {
      // 纯内存模式才拷快照；有存档时出错从库重读，不为每次动作（心跳几秒一次）整表深拷贝。
      const snapshot = store === null ? snapshotCenter() : null;
      let result;
      try {
        result = run();
      } catch (error) {
        // 动作算到一半出错：内存可能已经改了，退回动作前再回 ok:false。
        realign(snapshot);
        return saveFailure(error);
      }
      if (result.changed.length > 0 || result.events.length > 0 || forceSave) {
        // 同一件可能被动作和随后的收口各记一次（分组收口就是）：去重后再写，不然同一行按同一个
        // 旧版本条件写两遍，第二遍必撞车，三次重跑全撞、回「别处刚改过」（第 12 项的起因）。
        const changed = [...new Set(result.changed)]
          .map((id) => center.tasks.get(id))
          .filter((task) => task !== undefined);
        const expected = { tasks: { ...taskRevs }, meta: metaRev };
        let saved;
        try {
          saved = store?.save(
            changed,
            metaOf(center),
            result.events,
            key === '' ? undefined : key,
            expected,
          );
        } catch (error) {
          // 存不进库（盘满、只读、SQLITE_BUSY、停写守卫拒写）：状态机已经改过内存，先从库重读对齐
          // 再回 ok:false——界面和调用方看见的是「没成」，不会出现 10 秒后自己变回去的鬼影。
          realign(snapshot);
          return saveFailure(error);
        }
        if (saved !== undefined && saved.ok === false) {
          // 别处先写了：重读库、在新状态上重跑这次动作，而不是拿旧内存把人家的覆盖掉。
          // 这一趟必须拿到最新库，跳过便宜探测强制整份重读。
          reload(true);
          continue;
        }
        // 写成了：本地行版本跟着往前走，下回条件写才对得上库。
        if (saved !== undefined) {
          const inserted = changed.filter((task) => !Number.isFinite(taskRevs[task.id])).length;
          for (const task of changed) {
            taskRevs[task.id] = Number.isFinite(taskRevs[task.id]) ? taskRevs[task.id] + 1 : 1;
          }
          if (metaRev !== undefined) metaRev += 1;
          // 指纹和戳跟着写盘往前走：自己刚写的不算外部改动，下一次查询不再因为指纹失效整份重读。
          lastFingerprint = fingerprintOf({ metaRev, taskRevs }, Object.keys(taskRevs).length);
          // 存档在同一事务里回了写完的戳：和「写前戳 + 这一批」对得上才记，对不上说明写前就和库
          // 不齐（别处直改过），记空让下一次查询老老实实重读一次。
          const savedStamp = stampKeyOf(saved?.stamp);
          lastStamp =
            savedStamp !== null &&
            savedStamp === predictedStampKey(lastStamp, inserted, changed.length)
              ? savedStamp
              : null;
        }
        recent = [...recent, ...result.events].slice(-RECENT_EVENT_LIMIT);
        // 内存里的中心刚动过：缓存的那份视图作废，界面看到的是这次动作后的样子。
        bumpVersion(result.changed);
        if (key !== '') appliedResults.set(key, result);
        // 自己刚写的事件不算外部改动：探测序号跟上，下一条命令不必整份重读。
        if (result.events.length > 0) lastProbeSeq = probeSeqNow() ?? lastProbeSeq;
        // 插件的 onChange 不收参数、自己现算状态：不收参数时不白算一遍整份 view（1700 多件时一次几十毫秒）。
        if (onChange.length === 0) onChange();
        else onChange(view(), result);
        return result;
      }
      // 空动作不写盘、不惊动界面；重复请求的回执也记一下。视图项的缓存留着（什么都没动）。
      bumpVersion([]);
      if (key !== '') appliedResults.set(key, result);
      return result;
    }
    return { ok: false, error: '别处刚改过这件，请重试', events: [], changed: [] };
  }

  /** 验收命令模块按需加载：没活要自动验时不碰起进程那一套。 */
  let verifyRunner = null;
  function loadVerifyRunner() {
    if (verifyRunner === null) {
      verifyRunner = import('./server/auto-verify.mjs').then((module) => module.runVerify);
    }
    return verifyRunner;
  }

  /** 一次只跑一件验收命令：上一件还没验完就等它，串行不抢资源。 */
  let autoAcceptRunning = false;

  /** 事件里只留验收输出最前一小段：整段进 review.output，事件别把存档撑大。 */
  function briefOf(output) {
    const first =
      String(output ?? '')
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line !== '')[0] ?? '';
    return first.length > 160 ? `${first.slice(0, 160)}…` : first;
  }

  /** 异步核提交号：和自动验收一样串行，一次只核一件；起进程走基座执行器，不卡事件循环。 */
  let commitChecking = null;
  function commitCheckOnce() {
    if (commitChecking === null) {
      commitChecking = runCommitChecks().finally(() => {
        commitChecking = null;
      });
    }
    return commitChecking;
  }

  async function runCommitChecks() {
    if (disposed || !backgroundTasks) return [];
    const results = [];
    /** 本轮已试过的任务：写盘失败回滚后待核标记仍在原处，不能再选同一件重来。 */
    const tried = new Set();
    for (;;) {
      const picked = [...center.tasks.values()].find(
        (task) =>
          task.status === STATUS.submitted &&
          task.commitCheck?.pending === true &&
          !tried.has(task.id),
      );
      if (picked === undefined) break;
      tried.add(picked.id);
      const pending = picked.commitCheck;
      // 记下这次交回的代际：核完一并交给 commitChecked，对不上就当过期结果丢掉。
      const gen = pending?.gen;
      let check;
      try {
        check = await checkCommits(
          picked,
          Array.isArray(pending?.hashes) ? pending.hashes : [],
          str(picked.submission?.summary),
          runGit,
        );
      } catch {
        // 执行器出意外按核不了处理：清掉待核放行，不误拒。
        check = { reason: '', verified: false, files: [] };
      }
      if (disposed) break;
      const result = commit(undefined, () =>
        commitChecked(center, { role: 'scheduler' }, { taskId: picked.id, check, gen }, now()),
      );
      // 写盘没成（save 抛错或冲突重试耗尽）：回滚把待核标记留在了原处，再选就是同一件、
      // 再写还是失败——就此停下，绝不无限重选同一任务、绝不撑大结果。
      // 核出问题不再退回：件留 submitted、原因记在 check 上，照旧带事件写盘、收进 results。
      const wrote =
        result.ok !== false ||
        result.returned === true ||
        (Array.isArray(result.events) && result.events.length > 0);
      if (!wrote) break;
      results.push(result);
    }
    return results;
  }

  /**
   * 机器自动通过：sweep 挑中的那件，在它的工作副本里重跑验收命令，跑过就以调度身份通过，
   * 备注写「机器核过自动通过」和验收输出；没跑或没过就留给主会话，不再自动试。
   * 串行，一次只验一件；出任何错都按「没验过」留给主会话，不把异常抛给调用方。
   */
  async function autoAcceptOnce() {
    if (disposed || !backgroundTasks) return;
    if (autoAcceptRunning) return;
    // 待核提交号的件先不自动验：核完、没退回的件才跑。
    const picked = [...center.tasks.values()].find(
      (task) =>
        task.status === STATUS.submitted &&
        Number.isFinite(task.autoAcceptAt) &&
        task.commitCheck?.pending !== true,
    );
    if (picked === undefined) return;
    autoAcceptRunning = true;
    try {
      await acceptOrLeaveToScheduler(picked);
      if (disposed || !backgroundTasks) return;
    } finally {
      // 验收和写盘都做完才放开：下一轮 sweep 别在中间插进来重跑同一件。
      autoAcceptRunning = false;
    }
  }

  /** 跑一件的验收命令，按结果自动通过或留给主会话。 */
  async function acceptOrLeaveToScheduler(picked) {
    if (disposed || !backgroundTasks) return;
    let verdict = { pass: false, output: '' };
    try {
      const runVerify = await loadVerifyRunner();
      verdict = await runVerify(picked, {
        signal: verifyAbort.signal,
        onTimeoutAlert: (alert) => {
          if (disposed || !backgroundTasks) return;
          const minutes = Math.round(Number(alert?.elapsedMs ?? 0) / 60_000);
          const command = Array.isArray(alert?.command) ? alert.command.join(' ') : '';
          commit(undefined, () =>
            watchAlert(
              center,
              { role: 'dispatcher' },
              {
                taskId: picked.id,
                kind: 'verify_timeout',
                reason: 'verify_timeout',
                detail: `验收命令 ${minutes} 分钟还没跑完，已报警请上级定夺，未强杀进程${command === '' ? '' : `：${command}`}`,
                command,
                elapsedMs: Number(alert?.elapsedMs) || 0,
                tailOutput: typeof alert?.tailOutput === 'string' ? alert.tailOutput : '',
              },
              now(),
            ),
          );
          onTimeoutAlert(alert);
        },
      });
    } catch (error) {
      verdict = {
        pass: false,
        output: `验收命令没跑起来：${error instanceof Error ? error.message : String(error)}`,
      };
    }
    if (disposed || !backgroundTasks) return;
    if (verdict.pass === true) {
      commit(undefined, () =>
        accept(
          center,
          { role: 'scheduler' },
          {
            taskId: picked.id,
            // 程序自动通过不代表主脑在场，别刷「主脑露面」。
            fromDispatch: true,
            note: '机器核过自动通过',
            output: verdict.output,
          },
          now(),
        ),
      );
      return;
    }
    // 验收命令没跑（没有工作副本、抽不到命令）或没过：留给主会话，标上试过、不再反复。
    commit(undefined, () => {
      const task = center.tasks.get(picked.id);
      if (task === undefined || task.status !== STATUS.submitted) {
        return { ok: true, error: '', events: [], changed: [] };
      }
      task.autoAcceptAt = null;
      task.autoAcceptTriedAt = now();
      task.updatedAt = now();
      return {
        ok: true,
        error: '',
        events: [
          {
            taskId: task.id,
            actor: '程序',
            kind: 'auto_accept_failed',
            text: `机器验收没跑过，留给主助手：${briefOf(verdict.output)}`,
            at: now(),
          },
        ],
        changed: [task.id],
      };
    });
  }

  /** 整份视图：库没变就复用上次算好的那份（只按此刻换新租约剩余这类随时变的字段），
   *  变了才现算。心跳、只读命令只跟着发状态，不再每条都整份重算一遍。 */
  function view() {
    const at = now();
    if (viewCache === null) {
      viewCache = {
        ...viewCenter(center, at, {
          taskViewCache: taskViewEntries,
          blockingSignature: blockingSignatureOf(),
        }),
        events: recent,
        storeProblem,
      };
    }
    return refreshViewTimes(viewCache, at);
  }

  /** 存档有归档那几个口子才挪：老替身、纯内存模式一律不挪，行为和原来一样。 */
  function archiveSupported() {
    return (
      store !== null &&
      typeof store.archiveTasks === 'function' &&
      typeof store.restoreArchived === 'function' &&
      typeof store.archivedStatusOf === 'function'
    );
  }

  /** 结束时间：没有就按更新时间。 */
  function endedAtOf(task) {
    return Number.isFinite(task.finishedAt) ? task.finishedAt : Number(task.updatedAt) || 0;
  }

  /**
   * 挑这一轮能挪的件：已结束满 olderThanMs，而且挪走不会让留下的件指空——
   * 还在活跃表里的件把它当上级或依赖的不挪；它的上级还在活跃表里、又不一起挪的也不挪。
   * 一家子（上级和下级）整家一起挪，按整家里最晚结束的那件先老先挪，凑满 limit 为止。
   */
  function archiveCandidates(at, olderThanMs, limit) {
    const picked = new Set();
    for (const task of center.tasks.values()) {
      if (!isFinishedTask(task)) continue;
      if (at - endedAtOf(task) < olderThanMs) continue;
      if (!Number.isFinite(taskRevs[task.id])) continue;
      picked.add(task.id);
    }
    let changed = true;
    while (changed) {
      changed = false;
      for (const task of center.tasks.values()) {
        const parentId = typeof task.parentId === 'string' ? task.parentId : '';
        if (picked.has(task.id)) {
          if (parentId !== '' && center.tasks.has(parentId) && !picked.has(parentId)) {
            picked.delete(task.id);
            changed = true;
          }
          continue;
        }
        if (parentId !== '' && picked.has(parentId)) {
          picked.delete(parentId);
          changed = true;
        }
        for (const dep of Array.isArray(task.dependsOn) ? task.dependsOn : []) {
          if (picked.has(dep)) {
            picked.delete(dep);
            changed = true;
          }
        }
      }
    }
    // 按整家分组：顺着上级往上找到这一批里最上面那件，作为这一家的编号。
    const rootOf = (id) => {
      let current = id;
      for (let guard = 0; guard < 64; guard += 1) {
        const parentId = center.tasks.get(current)?.parentId ?? '';
        if (parentId === '' || !picked.has(parentId)) return current;
        current = parentId;
      }
      return current;
    };
    const families = new Map();
    for (const id of picked) {
      const root = rootOf(id);
      const family = families.get(root) ?? { ids: [], endedAt: 0 };
      family.ids.push(id);
      family.endedAt = Math.max(family.endedAt, endedAtOf(center.tasks.get(id)));
      families.set(root, family);
    }
    const ordered = [...families.values()].sort((a, b) => a.endedAt - b.endedAt);
    const out = [];
    for (const family of ordered) {
      if (out.length > 0 && out.length + family.ids.length > limit) break;
      out.push(...family.ids);
    }
    return out;
  }

  /**
   * 把已结束满三天的件挪进归档表：活跃表只留没结束和近期结束的件，探测、重读、出视图都不再随历史件数涨。
   * 挪之前先重读一次库，按读出来的 rev 条件挪；有件刚被别处改过整批不挪，重读后下一轮再挑。
   * 挪成了直接从内存里摘掉这几件，不整份重读。回 { archived, more }：more 为真说明还有积压。
   */
  function archiveFinished({ olderThanMs = ARCHIVE_AFTER_MS, limit = ARCHIVE_BATCH } = {}) {
    if (!archiveSupported() || storeBroken || disposed || center === undefined) {
      return { archived: 0, more: false };
    }
    reload();
    if (storeBroken) return { archived: 0, more: false };
    const at = now();
    const size = Math.max(1, Math.trunc(limit) || ARCHIVE_BATCH);
    const ids = archiveCandidates(at, olderThanMs, size);
    if (ids.length === 0) return { archived: 0, more: false };
    const items = new Map();
    for (const item of view().tasks) items.set(item.id, item);
    const entries = ids.map((id) => {
      const task = center.tasks.get(id);
      const item = items.get(id) ?? task;
      // 视图里随此刻变的租约剩余不存：已结束的件没有租约，存了也是过时的数。
      const stored = { ...item };
      delete stored.leaseLeftMs;
      return {
        id,
        rev: taskRevs[id],
        view: stored,
        status: task.status,
        finishedAt: endedAtOf(task),
        order: Number.isFinite(task.order) ? task.order : 0,
      };
    });
    let result;
    try {
      result = store.archiveTasks(entries, at);
    } catch {
      // 挪不动（盘满、只读、库忙）：这一轮作罢，件都还在活跃表里，下一轮再试。
      return { archived: 0, more: false };
    }
    if (result?.ok !== true) {
      reload(true);
      return { archived: 0, more: true };
    }
    const gone = new Set(ids);
    for (const id of ids) {
      center.tasks.delete(id);
      delete taskRevs[id];
    }
    if (Array.isArray(loaded?.tasks)) {
      loaded = { ...loaded, tasks: loaded.tasks.filter((task) => !gone.has(task?.id)) };
    }
    // 指纹按摘掉后的行版本记；戳清空：下一次查询按件比一遍编号和 rev（只扫索引），
    // 挪的途中别处要是写过，照样认得出来、照样重读。
    lastFingerprint = fingerprintOf({ metaRev, taskRevs }, Object.keys(taskRevs).length);
    lastStamp = null;
    bumpVersion();
    const more = archiveCandidates(at, olderThanMs, 1).length > 0;
    return { archived: ids.length, more };
  }

  /** 把归档里的这几件挪回活跃表（重开、被新件依赖、按编号改它时用），挪回后整份重读。 */
  function restoreArchived(ids) {
    if (!archiveSupported() || storeBroken) return [];
    const missing = [...new Set(ids)].filter((id) => id !== '' && !center.tasks.has(id));
    if (missing.length === 0) return [];
    let restored;
    try {
      const archived = Object.keys(store.archivedStatusOf(missing));
      if (archived.length === 0) return [];
      restored = [...store.restoreArchived(archived)];
    } catch {
      return [];
    }
    if (restored.length > 0) reload(true);
    return restored;
  }

  /** 动作输入里指着的件：编号、上级、依赖。 */
  function referencedIds(input) {
    if (!isRecord(input)) return [];
    const ids = [];
    for (const key of REFERENCE_KEYS) {
      const value = input[key];
      if (typeof value === 'string' && value !== '') ids.push(value);
      if (Array.isArray(value)) {
        for (const item of value) if (typeof item === 'string' && item !== '') ids.push(item);
      }
    }
    return ids;
  }

  function act(name, actor, input, requestId, checked = false) {
    const action = ACTIONS[name];
    if (action === undefined) {
      return { ok: false, error: `任务中心没有「${name}」这个动作`, events: [], changed: [] };
    }
    if (storeBroken && name !== 'current') {
      return { ok: false, error: storeProblem, events: [], changed: [] };
    }
    // 在岗者调调度工具顺带刷新动静：MCP 在 input 里带 __commanderBeatWho（调用方身份）。
    // 把刷新和这次动作并进同一次 commit，meta 和任务同一事务写盘，不额外发命令、不惊动界面两回。
    const beatWho =
      isRecord(input) && typeof input['__commanderBeatWho'] === 'string'
        ? input['__commanderBeatWho']
        : '';
    let cleanInput = input;
    if (beatWho !== '') {
      cleanInput = { ...input };
      delete cleanInput['__commanderBeatWho'];
    }
    // 指着的件已挪进归档（重开老件、新件依赖老件、改老件）：先原样挪回活跃表，再照常跑动作。
    if (archiveSupported()) {
      const refs = referencedIds(cleanInput).filter((id) => !center.tasks.has(id));
      if (refs.length > 0) restoreArchived(refs);
    }
    // 失联件按 note 里的提交号验收：先核提交号真不真、改动在不在写范围里。
    // 核不过就当场回失败、不进状态机；核不了（仓库读不到、git 起不来）照旧放行。
    // 验成员交回走 submitted 那条路，由 submit 的交回核真管，这里不重复核。
    if (name === 'accept' && checked !== true) {
      const record = isRecord(cleanInput) ? cleanInput : {};
      const target = center.tasks.get(str(record.taskId));
      const note = str(record.note);
      const hashes = commitsIn(note);
      if (target?.status === STATUS.lost && hashes.length > 0) {
        return (async () => {
          let check;
          try {
            check = await checkCommits(target, hashes, note, runGit);
          } catch {
            // 执行器出意外按核不了处理，照旧放行，不误拒。
            check = { reason: '', verified: false, files: [] };
          }
          if (check.reason !== '') {
            return { ok: false, error: check.reason, events: [], changed: [] };
          }
          return act('accept', actor, cleanInput, requestId, true);
        })();
      }
    }
    const forceSave = beatWho !== '' || META_ONLY_ACTIONS.has(name);
    const result = commit(
      requestId,
      () => {
        if (beatWho !== '') commanderBeat(center, actor, { who: beatWho }, now());
        return action(center, actor, cleanInput, now());
      },
      forceSave,
    );
    // 交回后异步核提交号：把核对 promise 挂在回执上，要等核完再断言的调用方 await 它。
    if (name === 'submit' && result.ok !== false) {
      // 关库或服务已 dispose：不启异步核真，给调用方一个立刻算完的空核真。
      if (!backgroundTasks || disposed) {
        return { ...result, commitCheck: Promise.resolve([]) };
      }
      return { ...result, commitCheck: commitCheckOnce() };
    }
    return result;
  }

  const service = {
    view,
    /** 暂停时给派活的轻量视图：只给失联预警要的编号、状态、领取记录和租约剩余，不深拷贝整份任务表。 */
    lightView() {
      const at = now();
      return [...center.tasks.values()].map((task) => ({
        id: task.id,
        status: task.status,
        claim: task.claim,
        leaseLeftMs: task.claim == null ? null : Math.max(0, task.claim.leaseUntil - at),
      }));
    },
    /** 服务收尾：置 disposed，异步核真/自动验收不再碰库；插件卸载时调。 */
    dispose() {
      disposed = true;
      // 只有外部收尾能终止验收进程：超时报警本身不动它。
      verifyAbort.abort();
    },
    /** 重读库、重建内存中心：命令发现任务不在内存里时先调这个。 */
    reload,
    /** 已结束满三天的件挪进归档表，一轮最多一批；只有任务板服务的定时器调，派活直写桥不调。 */
    archiveFinished,
    /** 归档里的这几件挪回活跃表。 */
    restoreArchived,
    /**
     * 任务卡：界面推卡、派活拼提示、MCP 回执都从这里取。
     * session 是这张卡要推去的会话（会话视图，或直接给会话种类）：侧边会话（kind 为 side）不推卡，回空串；
     * 不给会话或不是侧边会话就照旧给卡，原会话的行为一点不变。
     */
    card(taskId, session = null) {
      if (isSideSession(session)) return '';
      const task = center.tasks.get(taskId);
      return task === undefined ? '' : taskCard(task);
    },
    act,
    /** 刚通过的这件之后接着在同一会话里做的那件的编号；没有就是空串，派活关掉会话。 */
    followUp(taskId, memberId) {
      return followUpOf(center, taskId, memberId)?.id ?? '';
    },
    /** 只记一条事件、不改任务：派活记下并没并回去这类结果。 */
    note(actor, input, requestId) {
      const record = isRecord(input) ? input : {};
      const taskId = typeof record.taskId === 'string' ? record.taskId : '';
      if (!center.tasks.has(taskId)) {
        return { ok: false, error: `找不到任务 ${taskId}`, events: [], changed: [] };
      }
      if (storeBroken) return { ok: false, error: storeProblem, events: [], changed: [] };
      const role = actor?.role === 'dispatcher' ? '派活' : '程序';
      return commit(requestId, () => ({
        ok: true,
        error: '',
        events: [
          {
            taskId,
            actor: role,
            kind: typeof record.kind === 'string' ? record.kind : 'note',
            text: typeof record.text === 'string' ? record.text : '',
            at: now(),
          },
        ],
        changed: [],
      }));
    },
    /** 库版本：变一次加一；上层拿它判断统计要不要重算。 */
    revision() {
      return centerVersion;
    },
    /** 取走这一阵每段耗时（毫秒），取完清零：给基座日志看一条命令的时间花在哪。 */
    takeTimings() {
      const snapshot = { ...timings };
      for (const key of Object.keys(timings)) timings[key] = 0;
      return snapshot;
    },
    sweep(requestId) {
      if (storeBroken) {
        return { ok: false, error: storeProblem, events: [], changed: [], autoAccept: null };
      }
      const result = commit(requestId, () => sweep(center, now()));
      // 关库或服务已 dispose：不启异步核真/自动验收，给调用方立刻算完的空核真。
      if (!backgroundTasks || disposed) {
        return { ...result, commitCheck: Promise.resolve([]), autoAccept: Promise.resolve() };
      }
      // 先把交回的提交号异步核完，核过、没退回的件才做自动验收。
      // 核完补跑一轮 sweep：头一轮 sweep 时提交号还没核完，机器自动通过的判断等核完才作数、
      // 才按抽样挑件（autoAcceptCount 只在核完这一轮加）。sweep 照旧同步返回（看门狗、开库都这么用）。
      const commitCheck = commitCheckOnce();
      const autoAccept = commitCheck.then((checked) => {
        if (disposed) return;
        // 有一件核完且没退回才补跑 sweep、再做自动验收；全都没成（写盘失败退回待核）不动。
        if (checked.some((item) => item?.ok !== false)) {
          commit(undefined, () => sweep(center, now()));
        }
        return autoAcceptOnce();
      });
      return { ...result, commitCheck, autoAccept };
    },
    /** 只查不写的动作（列板、翻已结束的页、按编号查）也算主脑露面：和状态机里记在场一个口径，界面不误标「主脑不在」。 */
    touchScheduler(actor) {
      touchScheduler(center, actor, now());
      // 露面时间算视图里的「主脑不在」：刷新时间字段就够，不必整份重算。
      bumpVersion();
    },
  };
  for (const name of Object.keys(ACTIONS)) {
    service[name] = (actor, input, requestId) => act(name, actor, input, requestId);
  }
  return service;
}
