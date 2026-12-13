/** 任务中心的清扫、看门狗唤醒、暂停、视图和任务卡：从 center.mjs 拆出，原样再导出，行为不变。 */

import {
  STATUS,
  STATUS_LABELS,
  LEASE_MS,
  SELF_LEASE_MS,
  HUNG_AFTER_MS,
  HUNG_RELEASE_MS,
  REAL_ACTIVITY_LOST_MS,
  SESSION_IDLE_STUCK_MS,
  VIDEO_SESSION_IDLE_STUCK_MS,
  MAX_CLAIM_MS,
  DEFAULT_DOING_TIMEOUT_MS,
  SCHEDULER_AWAY_MS,
  REVIEW_NUDGE_MS,
  AUTO_ACCEPT_SAMPLE,
  WATCH_ALERT_REPEAT_MS,
} from './constants.mjs';
import { clone, indexForView, str } from './core.mjs';
import { blockedDetail, blockedReason } from './blocking.mjs';
import { machineEligible } from './submit.mjs';
import { touchScheduler } from './publish.mjs';
import {
  closeSegment,
  mergeAttemptsOf,
  event,
  fail,
  checkRole,
  COMMANDER_IDLE_MS,
  MAX_MERGE_ATTEMPTS,
} from '../center.mjs';

/** 模型或点名成员带这些字样的是生成类长耗时成员。 */
const VIDEO_MODEL_HINT = /video|视频/iu;
/** 一步最多认多长的声明时限：再长的值不认，免得一个坏值让失联判定永远不触发。 */
const MAX_DOING_TIMEOUT_MS = 30 * 60_000;

/** 这一步自己声明的超时：没给就按 10 分钟。 */
function doingTimeoutOf(claim) {
  return Number.isFinite(claim?.doingTimeoutMs) && claim.doingTimeoutMs > 0
    ? claim.doingTimeoutMs
    : DEFAULT_DOING_TIMEOUT_MS;
}

/**
 * 这一刻算不算有真动静：领活、报进展、交回这些动作刷新 lastRealAt，报平安不刷新。
 * 老存档没有 lastRealAt 的按领取时刻算，别把老件当成刚动过。
 */
function realActivityAt(claim) {
  if (Number.isFinite(claim?.lastRealAt)) return claim.lastRealAt;
  if (Number.isFinite(claim?.claimedAt)) return claim.claimedAt;
  return NaN;
}

/**
 * 正在做的那一步什么时候算超时：没写正在做什么就没有这个到期时刻。
 * 这一步在自己声明的时限里不算没动静（长命令有自己的时限），超了就当会话死了；
 * 声明多长最多认 MAX_DOING_TIMEOUT_MS，再长的值不认。
 */
function doingDeadlineOf(claim) {
  const doing = str(claim?.doing);
  if (doing === '') return null;
  const since = Number.isFinite(claim?.doingSince) ? claim.doingSince : realActivityAt(claim);
  if (!Number.isFinite(since)) return null;
  const timeout = Math.min(doingTimeoutOf(claim), MAX_DOING_TIMEOUT_MS);
  return { doing, since, timeout, at: since + timeout };
}

/**
 * 同类预警在 snoozeUntil 之前不重复；过了顺延窗口再提醒一次，记下第几次，仍不改状态。
 */
function watchAlertOf(claim, info, now) {
  const previous = claim.watchAlert;
  const same = str(previous?.kind) === info.kind && str(previous?.reason) === info.reason;
  if (same && Number.isFinite(previous?.snoozeUntil) && previous.snoozeUntil > now) return null;
  const since = Number.isFinite(info.since) ? info.since : now;
  return {
    kind: info.kind,
    reason: info.reason,
    detail: info.detail,
    since,
    notifiedAt: now,
    repeatCount: same ? (Number(previous?.repeatCount) || 1) + 1 : 1,
    snoozeUntil: now + WATCH_ALERT_REPEAT_MS,
  };
}

/**
 * 报了平安的会话按心跳判：90 秒没报只发预警、界面标疑似卡死（文件先不放）；
 * 心跳断了很久（HUNG_RELEASE_MS）、租约到期没人续、或者 5 分钟没有真动静（只报平安不算）
 * 都只发 watch_alert 预警，不标无响应、不放开文件；报过平安也会死的由上级定夺。
 * 正在做的那一步超过它自己声明的时限（默认 10 分钟）也只预警；是否继续、停命令、停会话
 * 由上级用 watchDecision 下指令，看门狗不替它续租、不替它收进程。
 * 这一段挂了太久（MAX_CLAIM_MS）同样只预警；
 * 没报过平安的（主脑自己接的、还没升级的会话）照旧按续租时刻预警，不回收。
 * 唯一仍按失联收的是「进行中却没有领取记录」的坏数据，以及真会话进程退出（processExited）。
 */
export function sweep(center, now) {
  const changed = [];
  const events = [];
  /** 这一轮挑中的自动验收件：一轮最多挑一件，验收命令由服务层串行重跑。 */
  let autoAcceptId = '';
  const markChanged = (task) => {
    if (!changed.some((item) => item.id === task.id)) changed.push(task);
  };
  /** 只写预警、发事件：不改状态、不清 claim、不碰写范围；真进程退出不在这条路上。 */
  const raise = (task, claim, info) => {
    const alert = watchAlertOf(claim, info, now);
    if (alert === null) return;
    claim.watchAlert = alert;
    if (info.kind === 'hung') claim.hung = true;
    task.updatedAt = now;
    markChanged(task);
    events.push({
      ...event(task.id, { role: 'system' }, 'watch_alert', info.detail, now),
      requiresSupervisor: true,
      autoKilled: false,
    });
  };
  for (const task of center.tasks.values()) {
    // 改动没并回去的：到点自动再并一次，次数有上限；到上限就留在「已完成、改动没并回去」，
    // 等主脑在副本里解决冲突后验收、叫人手工并回、或标放弃自动合并（Z7）。
    if (task.status === STATUS.accepted && task.merge?.status === 'blocked') {
      const attempts = mergeAttemptsOf(task);
      const retryAt = Number.isFinite(task.merge.nextRetryAt) ? task.merge.nextRetryAt : 0;
      if (attempts < MAX_MERGE_ATTEMPTS && now >= retryAt) {
        task.merge = { status: 'pending', error: task.merge.error ?? '', at: now, attempts };
        task.updatedAt = now;
        markChanged(task);
        events.push(
          event(
            task.id,
            { role: 'system' },
            'merge_retry',
            `改动还没并回去，再并一次（第 ${attempts + 1}/${MAX_MERGE_ATTEMPTS} 次）`,
            now,
          ),
        );
      }
      continue;
    }
    // Z6：待验收太久只发一次催验事件，不释放写范围——改动还在主仓或未合并的工作副本里。
    if (task.status === STATUS.submitted) {
      const submittedAt = Number.isFinite(task.submission?.at) ? task.submission.at : NaN;
      if (
        Number.isFinite(submittedAt) &&
        now - submittedAt > REVIEW_NUDGE_MS &&
        !Number.isFinite(task.reviewNudgedAt)
      ) {
        task.reviewNudgedAt = now;
        markChanged(task);
        events.push(
          event(
            task.id,
            { role: 'system' },
            'awaiting_review_too_long',
            '待验收太久没人验，催一下',
            now,
          ),
        );
      }
      // 机器自动通过：核真确实核过的件，机器能验就自己验；每五件抽一件、核不了、验收没跑过的
      // 留给主会话。一轮最多挑一件，验收命令由服务层串行重跑，跑过才以调度身份通过。
      if (task.submission != null) {
        if (Number.isFinite(task.autoAcceptTriedAt) || Number.isFinite(task.autoAcceptAt)) {
          // 试过了（抽样留人、验不过）或正在验：留给主会话，不反复试。
        } else if (autoAcceptId !== '') {
          // 这轮已经挑了一件，剩下的等下一轮，别一次把验收命令全排满。
        } else {
          const eligible = machineEligible(task, task.submission, task.submission.check);
          if (!eligible.ok) {
            // 核不了（没核真过、碰了不该碰的、提交里有删除）：留给主会话。
            task.autoAcceptTriedAt = now;
            markChanged(task);
            events.push(
              event(
                task.id,
                { role: 'system' },
                'auto_accept_skipped',
                `留给主助手：${eligible.reason}`,
                now,
              ),
            );
          } else {
            const count =
              (Number.isFinite(center.autoAcceptCount) ? center.autoAcceptCount : 0) + 1;
            center.autoAcceptCount = count;
            if (count % AUTO_ACCEPT_SAMPLE === 0) {
              // 每五件抽一件：这件交给主会话人工看，机器不自动通过。
              task.autoAcceptTriedAt = now;
              markChanged(task);
              events.push(
                event(
                  task.id,
                  { role: 'system' },
                  'auto_accept_sampled',
                  '每五件抽一件，这件留给主助手验收',
                  now,
                ),
              );
            } else {
              task.autoAcceptAt = now;
              autoAcceptId = task.id;
              events.push(
                event(
                  task.id,
                  { role: 'system' },
                  'auto_accept_started',
                  '核真过了，开始重跑验收命令',
                  now,
                ),
              );
            }
          }
        }
      }
      continue;
    }
    if (task.status !== STATUS.claimed) continue;
    const claim = task.claim;
    // 进行中却没领取记录（老存档/坏数据）：没人能续租，标无响应、放开文件，统一回收。
    if (claim == null) {
      closeSegment(task, now);
      task.status = STATUS.lost;
      task.lastClaim = null;
      task.claim = null;
      task.updatedAt = now;
      markChanged(task);
      events.push(
        event(
          task.id,
          { role: 'system' },
          'lost',
          '标着进行中却没有领取记录，标失联、放开文件',
          now,
        ),
      );
      continue;
    }
    // 成员会话按动静判活：模型请求、思考、输出 3 分钟没出现就判卡住、当场通知派活方；
    // 生成类长耗时的放宽到 5 分钟。心跳和续租都不算动静。
    if (claim.bySelf !== true && claim.sessionTracked === true) {
      const lastSignal = Number.isFinite(claim.sessionActivityAt)
        ? claim.sessionActivityAt
        : realActivityAt(claim);
      const limit = VIDEO_MODEL_HINT.test(`${str(claim.model)} ${str(task.pinnedMember)}`)
        ? VIDEO_SESSION_IDLE_STUCK_MS
        : SESSION_IDLE_STUCK_MS;
      if (Number.isFinite(lastSignal) && now - lastSignal > limit) {
        const detail = `${Math.round((now - lastSignal) / 60_000)} 分钟没有模型请求、思考或输出，疑似卡住`;
        raise(task, claim, {
          kind: 'session_idle',
          reason: `idle_${limit}`,
          detail,
          since: lastSignal,
        });
        continue;
      }
    }
    if (Number.isFinite(claim.heartbeatAt)) {
      // 正在等外部命令的那一步：声明期内仍按那一步的时限看，5 分钟真动静和心跳间隔先压住，
      // 但到点也只报警；要不要停命令、停会话、继续等，全交给上级的 watchDecision。
      const doing = doingDeadlineOf(claim);
      const waiting = doing !== null && now <= doing.at;
      const alive = claim.bySelf === true ? SELF_LEASE_MS : HUNG_RELEASE_MS;
      const beatGap = now - claim.heartbeatAt;
      const heldFor = Number.isFinite(claim.claimedAt) ? now - claim.claimedAt : 0;
      if (claim.bySelf !== true && heldFor > MAX_CLAIM_MS) {
        raise(task, claim, {
          kind: 'max_claim',
          reason: 'claim_over_max',
          detail: `${claim.memberId} 这一段做了 ${Math.round(heldFor / 3_600_000)} 小时还没交，请上级定夺`,
          since: claim.claimedAt,
        });
        continue;
      }
      if (doing !== null && now > doing.at) {
        raise(task, claim, {
          kind: 'doing_timeout',
          reason: doing.doing,
          detail: `${Math.round(doing.timeout / 60_000)} 分钟没有进展（正在 ${doing.doing}），请上级定夺`,
          since: doing.since,
        });
        continue;
      }
      if (!waiting && beatGap > alive) {
        raise(task, claim, {
          kind: 'heartbeat_lost',
          reason: 'heartbeat_gap',
          detail: `${claim.memberId} 报过平安，后来 ${Math.round(beatGap / 60_000)} 分钟没再报，请上级定夺`,
          since: claim.heartbeatAt,
        });
        continue;
      }
      if (!waiting && Number.isFinite(claim.leaseUntil) && claim.leaseUntil <= now) {
        raise(task, claim, {
          kind: 'lease_expired',
          reason: 'lease_expired',
          detail: `${claim.memberId} 租约到期没人续，请上级定夺`,
          since: claim.leaseUntil,
        });
        continue;
      }
      const quiet = now - realActivityAt(claim);
      if (!waiting && claim.bySelf !== true && quiet > REAL_ACTIVITY_LOST_MS) {
        raise(task, claim, {
          kind: 'no_real_activity',
          reason: 'real_activity_quiet',
          detail: `${Math.round(quiet / 60_000)} 分钟没有真动静（只报平安不算），请上级定夺`,
          since: realActivityAt(claim),
        });
        continue;
      }
      if (!waiting && beatGap > HUNG_AFTER_MS) {
        raise(task, claim, {
          kind: 'hung',
          reason: 'heartbeat_90s',
          detail: '90 秒没报平安，疑似卡死',
          since: claim.heartbeatAt,
        });
      }
      continue;
    }
    if (claim.leaseUntil > now) continue;
    const lease = claim.bySelf === true ? SELF_LEASE_MS : LEASE_MS;
    raise(task, claim, {
      kind: 'lease_expired',
      reason: 'lease_expired',
      detail: `${claim.memberId} ${lease / 60_000} 分钟没动静，请上级定夺`,
      since: claim.leaseUntil,
    });
  }
  return { ok: true, error: '', events, changed: changed.map((task) => task.id) };
}

/**
 * 看门狗要盯的活跃件：进行中、待验收、改动没并回去（合并卡住）的。
 * 其余的（排队、已结束、卡住等人改）到点也没事可判，算下一次唤醒时刻时直接跳过。
 */
export function watchActive(task) {
  if (task?.status === STATUS.claimed || task?.status === STATUS.submitted) return true;
  return task?.status === STATUS.accepted && task.merge?.status === 'blocked';
}

/**
 * 下一次该唤醒看门狗的时刻：没有要等的活返回 null，有就取最早的那个到期时刻。
 * 和 sweep 判的是同一套点，到点唤醒就一定有事可做，空闲时一个定时器都不留：
 * 真动静 5 分钟没续、正在做的那一步超时、租约到期、待验收该催、改动该再并。
 * 传状态机（tasks 是 Map）或 viewCenter 的整份（tasks 是数组）都认，服务端不必拿到内部 Map。
 */
export function nextWatchDeadline(center, now) {
  let earliest = null;
  const keep = (at) => {
    if (!Number.isFinite(at)) return;
    if (earliest === null || at < earliest) earliest = at;
  };
  // 不拷整份：Map 直接按值走，数组原样走；已结束、排队的件一进来就跳过，只判活跃件。
  const tasks =
    center?.tasks instanceof Map
      ? center.tasks.values()
      : Array.isArray(center?.tasks)
        ? center.tasks
        : [];
  for (const task of tasks) {
    if (!watchActive(task)) continue;
    if (task.status === STATUS.claimed) {
      const claim = task.claim;
      // 进行中却没有领取记录（老存档/坏数据）：下次唤醒当场回收。
      if (claim == null) {
        keep(now);
        continue;
      }
      // 已经报过警又没到顺延时刻：到点再看，不在顺延期里空转或重复提醒。
      const snooze = Number(claim.watchAlert?.snoozeUntil);
      if (Number.isFinite(snooze) && snooze > now) {
        keep(snooze);
        continue;
      }
      const doing = doingDeadlineOf(claim);
      // 正在等外部命令的那一步：到期时刻就是它自己声明的时限，5 分钟真动静和租约这两条先不算，
      // 和 sweep 一个口径，别空转；到那一刻唤醒就一定判失联。
      const waiting = doing !== null && now <= doing.at;
      if (claim.bySelf !== true && doing === null) {
        keep(realActivityAt(claim) + REAL_ACTIVITY_LOST_MS);
      }
      // 成员会话按模型动静判活：哪怕正在等长命令，也照挂「最后一条模型动静 + 3 分钟」，
      // 和 sweep 判卡住一个口径，真卡住时别拖到长命令声明的时限才醒。
      if (claim.bySelf !== true && claim.sessionTracked === true) {
        const signalAt = Number.isFinite(claim.sessionActivityAt)
          ? claim.sessionActivityAt
          : realActivityAt(claim);
        const limit = VIDEO_MODEL_HINT.test(`${str(claim.model)} ${str(task.pinnedMember)}`)
          ? VIDEO_SESSION_IDLE_STUCK_MS
          : SESSION_IDLE_STUCK_MS;
        if (Number.isFinite(signalAt)) keep(signalAt + limit);
      }
      if (doing !== null) keep(doing.at);
      if (!waiting) keep(claim.leaseUntil);
      continue;
    }
    if (task.status === STATUS.submitted) {
      const submittedAt = Number.isFinite(task.submission?.at) ? task.submission.at : NaN;
      // 机器能核的件交回后马上醒一次，先把自动通过跑起来，不用等催验的一小时。
      if (
        task.submission != null &&
        !Number.isFinite(task.autoAcceptTriedAt) &&
        !Number.isFinite(task.autoAcceptAt) &&
        machineEligible(task, task.submission, task.submission.check).ok
      ) {
        keep(now);
        continue;
      }
      if (!Number.isFinite(task.reviewNudgedAt)) keep(submittedAt + REVIEW_NUDGE_MS);
      continue;
    }
    if (task.status === STATUS.accepted && task.merge?.status === 'blocked') {
      if (mergeAttemptsOf(task) < MAX_MERGE_ATTEMPTS) {
        keep(Number.isFinite(task.merge.nextRetryAt) ? task.merge.nextRetryAt : now);
      }
    }
  }
  return earliest;
}

export function setPaused(center, actor, paused, now) {
  const denied = checkRole(center, actor, ['user', 'scheduler']);
  if (denied !== '') return fail(denied);
  touchScheduler(center, actor, now);
  center.paused = paused === true;
  if (center.paused) {
    center.pausedBy = actor.role === 'user' || actor.role === 'scheduler' ? actor.role : '';
    center.pausedAt = now;
  } else {
    center.pausedBy = '';
    center.pausedAt = 0;
  }
  return {
    ok: true,
    error: '',
    events: [
      event(
        '',
        actor,
        paused ? 'paused' : 'resumed',
        paused ? '关闭自动派给成员：进行中的照常做完，排队中的不再派' : '打开自动派给成员',
        now,
      ),
    ],
    changed: [],
  };
}

/**
 * 一件活算不算已结束：作废的算；验收通过但改动还没并回去（正在并、没并成）的，界面还要看，算没结束。
 * 和界面 TaskCenter 的 isFinished 同一套判断，状态只带未结束件时两端才对得上。
 */
export function isFinishedTask(task) {
  if (task.status === STATUS.cancelled) return true;
  if (task.status !== STATUS.accepted) return false;
  const mergeStatus = task.merge?.status ?? '';
  return mergeStatus !== 'pending' && mergeStatus !== 'blocked';
}

/** 给界面和 MCP 看的整份：每件带上下级、能不能领、为什么领不了、续租还剩多久。
 *  已结束的件是终态、不会再改，默认浅拷贝就够（几千件时省掉整表 JSON 深拷贝）；
 *  未结束的件照旧深拷贝，派活拿去判能不能派、租约、写范围一个不少。字段和值跟深拷贝时一样，
 *  界面和工具看到的不变；确要逐件深拷贝传 { deepFinished: true }。 */
export function viewCenter(center, now, options = {}) {
  // 下级和计数一遍建好，下面每件只查表：别再一件件扫全表。
  const viewIndex = indexForView(center);
  const deepFinished = options?.deepFinished === true;
  // 已结束的件算好的视图项可以按件存着复用（options.taskViewCache 由调用方管着何时作废）：
  // 件数一多，每次变动整表重算视图项是主要开销；终态件不再改，原件对象没换就照旧用。
  const itemCache = options?.taskViewCache;
  // 排队原因跟的字段没变（签名相同）时，没结束的件也能照旧用算好的视图项；心跳只改租约不算变。
  const blockingSignature = options?.blockingSignature ?? '';
  const tasks = [...center.tasks.values()]
    .sort((a, b) => a.order - b.order || a.createdAt - b.createdAt)
    .map((task) => {
      const finished = isFinishedTask(task);
      const cached = itemCache?.get(task.id);
      if (
        cached !== undefined &&
        cached.task === task &&
        (finished || cached.blocking === blockingSignature)
      ) {
        return cached.entry;
      }
      const open = task.status === STATUS.open;
      const detail = open ? blockedDetail(center, task, '', viewIndex) : { kind: '', refs: [] };
      // 已结束件（作废、通过且改动已并回）是终态：浅拷贝即可，不必每件都 JSON.parse(JSON.stringify)。
      const base = !deepFinished && isFinishedTask(task) ? { ...task } : clone(task);
      const entry = {
        ...base,
        needsSplit: task.needsSplit === true,
        // 停下放回的件：右栏这一行给「接着派」，别处不领。
        held: task.held === true,
        moreRounds: task.moreRounds === true,
        // 重活标记：true/false 是派活发布的表态，null 是没写、派活照文字认。
        heavy: typeof task.heavy === 'boolean' ? task.heavy : null,
        doneBySelf: task.doneBySelf === true,
        statusLabel: STATUS_LABELS[task.status],
        children: (viewIndex.children.get(task.id) ?? []).map((child) => child.id),
        blocked: open ? blockedReason(center, task, '', viewIndex) : '',
        // 排队为什么还没开始，按种类给：暂停不盖住真原因，右栏照种类配短句。
        blockedKind: detail.kind,
        blockedRefs: detail.refs,
        // 老存档里没有 claim 字段时是 undefined，也得当成没领：不然取 leaseUntil 会报错。
        leaseLeftMs: task.claim == null ? null : Math.max(0, task.claim.leaseUntil - now),
      };
      itemCache?.set(task.id, { task, entry, blocking: blockingSignature });
      return entry;
    });
  return {
    tasks,
    paused: center.paused,
    pausedBy: center.pausedBy,
    pausedAt: center.pausedAt,
    schedulerAway: now - center.schedulerSeenAt > SCHEDULER_AWAY_MS,
    counts: viewIndex.counts,
    // 在岗记录：给界面和 MCP 看现在谁当指挥、多久没动静。
    commander:
      center.commander === null
        ? null
        : { ...center.commander, idle: now - center.commander.lastBeatAt >= COMMANDER_IDLE_MS },
  };
}

/** 给辅助蜂群的任务卡：最小那层写清改哪、每一步、怎么验、什么情况停下交回。 */
export function taskCard(task) {
  const lines = [`任务 ${task.id}（第 ${task.version} 版）：${task.title}`, `要做成：${task.goal}`];
  if (task.repoPath !== '') lines.push(`仓库：${task.repoPath}`);
  lines.push(
    task.readOnly
      ? '只读：不改任何文件'
      : `只改这些文件或目录：${task.writeScope.join('、')}；越界和缺字段由任务中心拒收，按报错改`,
  );
  lines.push('步骤：', ...task.steps.map((step, index) => `${index + 1}. ${step}`));
  lines.push(`怎么验：${task.verify}`);
  if (task.stopWhen !== '') lines.push(`这些情况停下交回：${task.stopWhen}`);
  if (task.notes !== '') lines.push(`补充：${task.notes}`);
  if (task.heavy === true) {
    lines.push('重活：会拉起整套界面跑测试或出包，跑起来别的会话都得让路，一次只跑一件');
  } else if (task.heavy === false) {
    lines.push('不是重活：不真跑整套界面、不出包，卡里谈到的测试只是顺带提到，照常排队');
  }
  if (task.review?.verdict === 'rejected') {
    lines.push(`上次没过：${task.review.note}`);
    if (task.review.output !== '') lines.push(`没过的检查输出：\n${task.review.output}`);
  }
  if (task.versionNote !== '' && task.version > 1) lines.push(`这一版改了：${task.versionNote}`);
  return lines.join('\n');
}
