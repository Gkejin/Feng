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
} from './constants.mjs';
import { clone, indexForView, str } from './core.mjs';
import { blockedDetail, blockedReason } from './blocking.mjs';
import { machineEligible } from './submit.mjs';
import { touchScheduler } from './publish.mjs';
import {
  closeSegment,
  lostClaimOf,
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
 * 报了平安的会话按心跳判：90 秒没报标疑似卡死（文件先不放）；
 * 心跳断了很久（HUNG_RELEASE_MS）、租约到期没人续、或者 5 分钟没有真动静（只报平安不算）
 * 都标无响应、放开文件，报过平安也会死；
 * 正在做的那一步超过它自己声明的时限（默认 10 分钟）时先看心跳：心跳还在 REAL_ACTIVITY_LOST_MS 内
 * 就把这一步的窗口和租期往后续（成员还在跑，不判失联）；心跳也断了才算会话死了，当场判失联；
 * 这一段挂了太久（MAX_CLAIM_MS）同样收；
 * 没报过平安的（主脑自己接的、还没升级的会话）照旧按续租判，到点标失联、放开文件。
 */
export function sweep(center, now) {
  const changed = [];
  const events = [];
  /** 这一轮挑中的自动验收件：一轮最多挑一件，验收命令由服务层串行重跑。 */
  let autoAcceptId = '';
  const markChanged = (task) => {
    if (!changed.some((item) => item.id === task.id)) changed.push(task);
  };
  /** 标无响应、放开文件：心跳断了的、租期过了的都是这一套，别各写一遍。 */
  const lose = (task, claim, text) => {
    closeSegment(task, now);
    task.status = STATUS.lost;
    task.lastMemberId = claim.memberId ?? '';
    task.lastSessionId = claim.sessionId ?? '';
    task.lastClaim = lostClaimOf(claim);
    task.claim = null;
    task.updatedAt = now;
    markChanged(task);
    events.push(event(task.id, { role: 'system' }, 'lost', text, now));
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
        closeSegment(task, now);
        task.status = STATUS.stuck;
        task.stuckReason = `${Math.round((now - lastSignal) / 60_000)} 分钟没有模型请求、思考或输出，判卡住`;
        task.lastMemberId = claim.memberId ?? '';
        task.lastSessionId = claim.sessionId ?? '';
        task.claim = null;
        task.updatedAt = now;
        markChanged(task);
        // 派活收到 no_progress 事件当场发 dispatch/notice，换会话重派或放回队里。
        events.push(event(task.id, { role: 'system' }, 'no_progress', task.stuckReason, now));
        continue;
      }
    }
    if (Number.isFinite(claim.heartbeatAt)) {
      // 正在等外部命令的那一步：声明了 doing 和 doingSince、还没到自己声明的时限（最多认 30 分钟），
      // 就以那一步的时限为准，不按 5 分钟没真动静、也不按 5 分钟没报平安判失联——
      // 长命令跑着时心跳报不上来是常事（等 Gemini 深度研究这类），声明期内它还在正常等，不算失联。
      const doing = doingDeadlineOf(claim);
      const waiting = doing !== null && now <= doing.at;
      const alive = claim.bySelf === true ? SELF_LEASE_MS : HUNG_RELEASE_MS;
      const beatGap = now - claim.heartbeatAt;
      const heldFor = Number.isFinite(claim.claimedAt) ? now - claim.claimedAt : 0;
      // 这一段挂了这么久（12 小时）还没交照样收：再长的声明也不越过它。
      if (claim.bySelf !== true && heldFor > MAX_CLAIM_MS) {
        lose(
          task,
          claim,
          `${claim.memberId} 这一段做了 ${Math.round(heldFor / 3_600_000)} 小时还没交，标失联、放开文件`,
        );
        continue;
      }
      // 正在做的那一步超过它自己声明的时限（默认 10 分钟）：先看心跳还在不在。
      // 还在报平安（REAL_ACTIVITY_LOST_MS 内有过心跳）说明会话活着，只是这一步比声明的久：
      // 从这一刻把这步的窗口和租期往后续，不判失联。12-06 t1149、t1148 是成员还在跑、
      // 心跳一直报着却被按声明时限判失联，交回、报卡住、放回全被拒；要看的是会话死没死，不是时钟。
      if (doing !== null && now > doing.at && now - claim.heartbeatAt <= REAL_ACTIVITY_LOST_MS) {
        claim.doingSince = now;
        claim.leaseUntil = now + (claim.bySelf === true ? SELF_LEASE_MS : LEASE_MS);
        task.updatedAt = now;
        markChanged(task);
        continue;
      }
      // 心跳也断了：会话死了，别等它再报平安。这一步自己说了等多久，一到点立刻判失联，
      // 不往后拖，也不换成「没报平安」这种说法。
      if (doing !== null && now > doing.at) {
        lose(
          task,
          claim,
          `${Math.round(doing.timeout / 60_000)} 分钟没有进展（正在 ${doing.doing}），标失联、放开文件`,
        );
        continue;
      }
      // 报过平安也会死：心跳断了 HUNG_RELEASE_MS 照样回收，正在等外部命令的声明期内先不算。
      // 主会话自己接的活按自己的租期（4 小时）判：它一轮常做一两个小时，别按成员的 5 分钟误杀。
      if (!waiting && beatGap > alive) {
        lose(
          task,
          claim,
          `${claim.memberId} 报过平安，后来 ${Math.round(beatGap / 60_000)} 分钟没再报，标失联、放开文件`,
        );
        continue;
      }
      // 租约到期也没人续（报进展、报平安都会续）：按失联收，别让续租一停就永远挂在做里。
      // 正在等外部命令的声明期内先不算，到期时刻以那一步自己声明的时限为准。
      if (!waiting && Number.isFinite(claim.leaseUntil) && claim.leaseUntil <= now) {
        lose(task, claim, `${claim.memberId} 租约到期没人续，标失联、放开文件`);
        continue;
      }
      // 报平安只说明进程还在，不等于在干活：5 分钟没有真动静（领活、报进展、交回）照样判失联。
      // 正在等外部命令的声明期内不算没动静，长命令有自己的时限，不按 5 分钟误杀。
      const quiet = now - realActivityAt(claim);
      if (!waiting && claim.bySelf !== true && quiet > REAL_ACTIVITY_LOST_MS) {
        lose(
          task,
          claim,
          `${Math.round(quiet / 60_000)} 分钟没有真动静（只报平安不算），标失联、放开文件`,
        );
        continue;
      }
      if (!waiting && now - claim.heartbeatAt > HUNG_AFTER_MS) {
        if (claim.hung !== true) {
          claim.hung = true;
          markChanged(task);
        }
        if (claim.hungNotified !== true) {
          claim.hungNotified = true;
          markChanged(task);
          events.push(event(task.id, { role: 'system' }, 'hung', '90 秒没报平安，疑似卡死', now));
        }
      }
      continue;
    }
    if (claim.leaseUntil > now) continue;
    const lease = claim.bySelf === true ? SELF_LEASE_MS : LEASE_MS;
    lose(task, claim, `${claim.memberId} ${lease / 60_000} 分钟没动静，标失联、放开文件`);
  }
  return { ok: true, error: '', events, changed: changed.map((task) => task.id) };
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
  const tasks =
    center?.tasks instanceof Map
      ? [...center.tasks.values()]
      : Array.isArray(center?.tasks)
        ? center.tasks
        : [];
  for (const task of tasks) {
    if (task.status === STATUS.claimed) {
      const claim = task.claim;
      // 进行中却没有领取记录（老存档/坏数据）：下次唤醒当场回收。
      if (claim == null) {
        keep(now);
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

/** 给界面和 MCP 看的整份：每件带上下级、能不能领、为什么领不了、续租还剩多久。 */
export function viewCenter(center, now) {
  // 下级和计数一遍建好，下面每件只查表：别再一件件扫全表。
  const viewIndex = indexForView(center);
  const tasks = [...center.tasks.values()]
    .sort((a, b) => a.order - b.order || a.createdAt - b.createdAt)
    .map((task) => {
      const open = task.status === STATUS.open;
      const detail = open ? blockedDetail(center, task, '', viewIndex) : { kind: '', refs: [] };
      return {
        ...clone(task),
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
