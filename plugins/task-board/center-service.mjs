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
  setPaused,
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

/** 界面上看最近多少条事件；存档里全都留着。 */
export const RECENT_EVENT_LIMIT = 200;
/** 便宜探测之外最多隔多久整份重读一次：兜住只改任务行、不写事件的外部直写。 */
const FULL_RELOAD_FALLBACK_MS = 10_000;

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
  const snapshot = snapshotOf(center);
  return {
    seq: snapshot.seq,
    paused: snapshot.paused,
    // 谁关的、几点关的也进存档：重读或重启后界面还看得见，不用翻事件表。
    pausedBy: snapshot.pausedBy,
    pausedAt: snapshot.pausedAt,
    schedulerSeenAt: snapshot.schedulerSeenAt,
    // 自动通过的抽样计数：每五件抽一件留给主会话，重启后接着算。
    autoAcceptCount: Number.isFinite(snapshot.autoAcceptCount) ? snapshot.autoAcceptCount : 0,
    // 在岗指挥：谁、从何时起、最后一次动静，都随 meta 一起存、一起读。
    commander: snapshot.commander,
  };
}

/** 库的便宜指纹：meta 的 rev、任务条数、各任务 rev 之和；三样全一样就认为库没变。 */
function fingerprintOf(loaded) {
  const revs = isRecord(loaded?.taskRevs) ? loaded.taskRevs : {};
  let sum = 0;
  for (const rev of Object.values(revs)) {
    if (Number.isFinite(rev)) sum += rev;
  }
  const count = Array.isArray(loaded?.tasks) ? loaded.tasks.length : 0;
  const meta = Number.isFinite(loaded?.metaRev) ? loaded.metaRev : 0;
  return `${meta}:${count}:${sum}`;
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
  /** 重读存档：先做便宜探测（只读最近一条事件的序号），序号没变就整份 load 都不做、不重建、不发事件；
   *  序号变了才整份重读、重建内存里的中心（直写桥在后台写进库的任务要重读才看得见）；读不出来时留住现有内存。
   *  force=true 时跳过便宜探测、一定整份重读：写盘撞车后重跑动作前用，那一次必须拿到最新库。 */
  function reload(force = false) {
    const wasBroken = storeBroken;
    // 便宜探测：只读最近一条事件的序号。序号没变就说明自上次整份重读后库没动过，
    // 整份 load（读并解析全部任务行）是这条只读快照的主要开销，跳过它状态命令就不再被库读拖住。
    const probeSeq = probeSeqNow();
    const fresh = lastFullLoadAt !== null && now() - lastFullLoadAt < FULL_RELOAD_FALLBACK_MS;
    if (
      !force &&
      fresh &&
      probeSeq !== null &&
      lastProbeSeq !== null &&
      probeSeq === lastProbeSeq &&
      !storeBroken &&
      center !== undefined
    ) {
      // 库没动：不整份重读、不重建 center、不读事件、不发状态。
      return false;
    }
    const before = center === undefined ? null : viewSignature(loaded.tasks, taskRevs, metaRev);
    let nextLoaded = { meta: null, tasks: [], skipped: [] };
    let nextRecent = [];
    let nextBroken = false;
    let nextProblem = '';
    /** 这次读出来、和上次不一样的指纹；全部读成功后才记帐，中途出错不算。 */
    let nextFingerprint = null;
    if (store !== null) {
      try {
        nextLoaded = store.load();
        lastFullLoadAt = now();
        const fingerprint = fingerprintOf(nextLoaded);
        if (fingerprint === lastFingerprint && !storeBroken) {
          // 库没变：不重建 center、不读事件、不发状态。
          // 刚才是坏档（storeBroken）时不早退：这次读出来了要把坏档状态清掉，界面才能继续接改动。
          lastProbeSeq = probeSeq;
          return false;
        }
        nextRecent = store.recentEvents(RECENT_EVENT_LIMIT);
        nextFingerprint = fingerprint;
      } catch (error) {
        nextBroken = true;
        nextProblem = `任务中心存档读不出来（${error instanceof Error ? error.message : String(error)}），先不接任何改动，重启应用再试`;
      }
    }
    if (nextBroken && center !== undefined) {
      // 存档临时读不出来：不拿空表盖掉内存里已经有的任务。
      storeBroken = true;
      storeProblem = nextProblem;
      return false;
    }
    lastFingerprint = nextFingerprint;
    lastProbeSeq = probeSeq;
    loaded = nextLoaded;
    taskRevs = isRecord(nextLoaded?.taskRevs) ? { ...nextLoaded.taskRevs } : {};
    metaRev = Number.isFinite(nextLoaded?.metaRev) ? nextLoaded.metaRev : undefined;
    recent = nextRecent;
    storeBroken = nextBroken;
    storeProblem = nextProblem;
    const skipped = Array.isArray(loaded.skipped) ? loaded.skipped : [];
    const problems = [];
    if (skipped.length > 0) {
      problems.push(`存档里有 ${skipped.length} 件读不出来（${skipped.join('、')}），原样留着没动`);
    }
    if (loaded.metaBroken === true) {
      // 暂停没暂停读不出来：先按暂停算，免得你按过暂停、重启后自己开工。
      problems.push(
        '存档里记暂停和序号的那一行读不出来，先按暂停算；看过没问题再打开「自动派给成员」',
      );
    }
    if (problems.length > 0) storeProblem = problems.join('；');
    center = createCenter({
      ...(isRecord(loaded.meta) ? loaded.meta : {}),
      ...(loaded.metaBroken === true ? { paused: true } : {}),
      tasks: loaded.tasks,
      reservedIds: skipped,
    });
    // 载入查出来的毛病（非法状态、依赖成环）和读不出来的并在一起报给界面，任务本身原样留着。
    if (Array.isArray(center.problems) && center.problems.length > 0) {
      problems.push(...center.problems);
    }
    if (problems.length > 0) storeProblem = problems.join('；');
    const after = viewSignature(loaded.tasks, taskRevs, metaRev);
    // 坏档刚恢复（storeBroken 从真变假）也算变：签名里没有 storeProblem，不比这个界面上的
    // 「读不出来」提示不会清掉。
    return before === null || before !== after || wasBroken !== storeBroken;
  }

  reload();

  /** 动作前的整份内存快照：存档写不进去时按它退回，界面不会先看见改动、10 秒后又变回来。 */
  function snapshotCenter() {
    return { ...snapshotOf(center), reservedIds: [...center.reservedIds] };
  }

  /** 退回动作前的内存：存档没写成，库里就是动作前那样，按快照重建一份内存中心。 */
  function restoreCenter(snapshot) {
    center = createCenter(snapshot);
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
      // 没有存档时 save 不会抛，也就不用拷快照。
      const snapshot = store === null ? null : snapshotCenter();
      let result;
      try {
        result = run();
      } catch (error) {
        // 动作算到一半出错：内存可能已经改了，退回动作前再回 ok:false。
        if (snapshot !== null) restoreCenter(snapshot);
        return saveFailure(error);
      }
      if (result.changed.length > 0 || result.events.length > 0 || forceSave) {
        const changed = result.changed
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
          // 存不进库（盘满、只读、SQLITE_BUSY、停写守卫拒写）：状态机已经改过内存，先退回动作前
          // 再回 ok:false——界面和调用方看见的是「没成」，不会出现 10 秒后自己变回去的鬼影。
          if (snapshot !== null) restoreCenter(snapshot);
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
          for (const task of changed) {
            taskRevs[task.id] = Number.isFinite(taskRevs[task.id]) ? taskRevs[task.id] + 1 : 1;
          }
          if (metaRev !== undefined) metaRev += 1;
        }
        recent = [...recent, ...result.events].slice(-RECENT_EVENT_LIMIT);
        if (key !== '') appliedResults.set(key, result);
        // 自己刚写的事件不算外部改动：探测序号跟上，下一条命令不必整份重读。
        if (result.events.length > 0) lastProbeSeq = probeSeqNow() ?? lastProbeSeq;
        // 插件的 onChange 不收参数、自己现算状态：不收参数时不白算一遍整份 view（1700 多件时一次几十毫秒）。
        if (onChange.length === 0) onChange();
        else onChange(view(), result);
        return result;
      }
      // 空动作不写盘、不惊动界面；重复请求的回执也记一下。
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
        commitChecked(center, { role: 'scheduler' }, { taskId: picked.id, check }, now()),
      );
      // 写盘没成（save 抛错或冲突重试耗尽）：回滚把待核标记留在了原处，再选就是同一件、
      // 再写还是失败——就此停下，绝不无限重选同一任务、绝不撑大结果。
      // 退回复审（ok:false, returned:true）是核完的正常结果，带事件，照旧收进 results。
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

  function view() {
    return { ...viewCenter(center, now()), events: recent, storeProblem };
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
    setPaused(actor, paused, requestId) {
      if (storeBroken) return { ok: false, error: storeProblem, events: [], changed: [] };
      return commit(requestId, () => setPaused(center, actor, paused, now()));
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
    },
  };
  for (const name of Object.keys(ACTIONS)) {
    service[name] = (actor, input, requestId) => act(name, actor, input, requestId);
  }
  return service;
}
