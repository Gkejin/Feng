/** M9 派活插件：任务中心镜像与同步——派活时往任务中心挂那件、标成在做、续租回收，以及镜像的派活方查找与通知（从 server/index.mjs 的 apply 闭包里拆出来的一块）。 */
import { isRecord, str } from './util.mjs';

/**
 * 建任务中心镜像这块：会话编号到中心那件（shared.centerMirror）的对照，建镜像、标成在做、续租与回收，
 * 还有镜像对应的派活方会话查找和通知，都在里面。
 * 经 dispatch_task 派出的活同时记进任务中心（旧任务队列那件照发）；任务中心只有调度能改任务，
 * 所以这几笔用调度身份记：发布、标成在做、做完验收、失败作废。
 * shared 是各块共用的东西（ctx、resources、state、跟着块走的可变数据、还没拆成块的公共动作），
 * 见 plugins/dispatch/README.md「服务端怎么拆块」。块之间互相调用一律在调用时经 shared 取。
 */
export function createMirror(shared) {
  /** 续租最多一分钟一次：和任务中心派活那边一样，不每拍都写盘。 */
  const MIRROR_RENEW_EVERY_MS = 60_000;

  /**
   * 派出后这么久一帧回帧都没有（也没有进展、心跳）：不再替它续租，
   * 租期到了让任务中心照常回收成失联、放回队里，不再假装在跑。
   */
  const NO_FRAME_RENEW_LIMIT_MS = 10 * 60_000;

  /** 已经记过「派出后一帧都没有」的会话：同一会话只记一次日志。 */
  const noFrameRenewNotes = new Set();

  /**
   * 最近一次派活方对话和登记时刻：空位补位、队列见底这类不带任务编号的通知查不到那件的派活方时，
   * 退到这段对话发，风当主会话时就在自己的对话里看得见；超过 24 小时的不算。
   */
  const RECENT_REQUESTER_LIMIT_MS = 24 * 60 * 60_000;
  let recentRequesterConversationId = '';
  let recentRequesterAt = 0;

  /** 登记派活方时顺手记下这一段：没带派活方会话的派活不覆盖上一次。 */
  function rememberRequester(conversationId) {
    if (conversationId === '') return;
    recentRequesterConversationId = conversationId;
    recentRequesterAt = Date.now();
  }

  /** 最近 24 小时里派过活的那段对话：没派过活或已经过期都回空串，调用方据此不发。 */
  function recentRequesterConversationOf(now = Date.now()) {
    if (recentRequesterConversationId === '') return '';
    return now - recentRequesterAt > RECENT_REQUESTER_LIMIT_MS ? '' : recentRequesterConversationId;
  }

  /** 某一步没挂上任务中心：落一条事件进事件表（事后查得到），再发一句提示，不静默吞掉。 */
  function noteCenterStep(center, taskId, title, kind, text) {
    if (center !== null && typeof center['note'] === 'function') {
      try {
        center['note'](shared.DISPATCHER_ACTOR, { taskId, kind, text });
      } catch {
        // 连事件也记不上：下面的提示照发，不因为记不上就不报。
      }
    }
    shared.emitNotice('task_center', `任务中心没记上「${title}」：${text}`);
  }

  /**
   * 中心里已经有这个编号（用户先在任务中心建好这件，再让派活按编号派）：替成员领下来接着做。
   * 领不到就退回标成「自己在做」，免得中心那件一直停在待领、被任务中心派活再派一遍。
   * 会话登记进调度器会话表，让那条路认得出这条会话、替它续租，不把它当成丢了会话的孤儿。
   * 按编号点名派的是手动派（manual）：自动派关着也照领，暂停只挡自动派。
   * 中心不让接（依赖没通过、文件撞车这类）回 { ok:false, error }，由 dispatchTask 当场回失败、不起会话。
   */
  function attachToCenter(center, record, taskId, sessionId, memberId, title) {
    const claimed = center['claim']?.(shared.DISPATCHER_ACTOR, {
      taskId,
      memberId,
      sessionId,
      manual: true,
    });
    const started =
      claimed?.ok === true
        ? claimed
        : center['startBySelf']?.(shared.SCHEDULER_ACTOR, {
            taskId,
            who: memberId,
            sessionId,
            note: `经 dispatch_task 派出，${shared.memberLabel(memberId)} 在做`,
          });
    if (started?.ok !== true) {
      const reason = `任务中心不让接：领不下来（${str(claimed?.error, '没回应')}），标成在做也没成（${str(started?.error, '没回应')}）`;
      noteCenterStep(center, taskId, title, 'dispatch_attach_failed', reason);
      return { ok: false, error: reason };
    }
    const task = isRecord(started['task']) ? started['task'] : {};
    const requesterConversationId = str(record['requesterConversationId']);
    const mirror = {
      taskId,
      memberId,
      title: str(task['title'], title),
      doing: true,
      source: 'claim',
      startedAt: Date.now(),
      renewedAt: Date.now(),
      requesterConversationId,
    };
    shared.centerMirror.set(sessionId, mirror);
    // 登记派活方时顺手记下：不带任务编号的通知查不到派活方时退到这段对话发。
    rememberRequester(requesterConversationId);
    // 真领下来的才登记会话：退回「自己在做」的那件没有成员会话，交回由派活这一侧写回中心。
    if (claimed?.ok === true)
      shared.sessions.rememberCenterSession(task, sessionId, taskId, memberId, true);
    return mirror;
  }

  /**
   * 发旧队列的同时往任务中心挂一件：中心里已经有同编号的（用户先建的）就领下来，查不到才发布。
   * 返回的镜像记着这件是发布来的还是领来的，成员那一轮出结果时按来源收尾；
   * 中心不让接那件时回 { ok:false, error }，调用方据此当场回失败，不起成员会话。
   */
  function publishToCenter(record, taskId, sessionId, memberId) {
    const center = shared.centerOf();
    if (center === null || typeof center['publish'] !== 'function') return null;
    const title = str(record['title'], '未命名任务');
    const text = str(record['text']);
    // 编号已经有了：发布会被「任务编号已经有了」挡下，中心那件就永远停在待领，还会被再派一遍。
    if (shared.centerTaskOf(center, taskId) !== null) {
      return attachToCenter(center, record, taskId, sessionId, memberId, title);
    }
    const readOnly = record['readOnly'] === true;
    if (
      !readOnly &&
      Array.isArray(record['writeScope']) &&
      shared.centerWriteScope(record, false).length === 0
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
    const published = center['publish'](shared.SCHEDULER_ACTOR, {
      id: taskId,
      title,
      goal: text === '' ? title : text,
      readOnly,
      writeScope: shared.centerWriteScope(record, readOnly),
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
    const requesterConversationId = str(record['requesterConversationId']);
    const mirror = {
      taskId,
      memberId,
      title,
      doing: false,
      source: 'publish',
      startedAt: Date.now(),
      renewedAt: 0,
      requesterConversationId,
    };
    shared.centerMirror.set(sessionId, mirror);
    // 登记派活方时顺手记下：不带任务编号的通知查不到派活方时退到这段对话发。
    rememberRequester(requesterConversationId);
    return mirror;
  }

  /** 派出去就标成在做：任务中心别再把这件当待领的活派一遍（同一件活起两个会话白花钱）。 */
  function markCenterDoing(mirror) {
    // 照中心里已有的编号领下来的那件已经在做，不再标一遍（再标会被「这件是在做」挡下）。
    if (mirror.doing === true) return;
    const center = shared.centerOf();
    if (center === null || typeof center['startBySelf'] !== 'function') return;
    const started = center['startBySelf'](shared.SCHEDULER_ACTOR, {
      taskId: mirror.taskId,
      who: mirror.memberId,
      note: `经 dispatch_task 派出，${shared.memberLabel(mirror.memberId)} 在做`,
    });
    mirror.doing = started?.ok === true;
  }

  /** 这条会话记下的起始时刻：会话登记里记的派出时间，没有就用镜像建出来时记的。 */
  function sessionStartedAt(sessionId, mirror) {
    const fromEntry = Number(shared.sessions.registryEntryOf(sessionId)?.['startedAt']);
    if (Number.isFinite(fromEntry) && fromEntry > 0) return fromEntry;
    const fromMirror = Number(mirror?.['startedAt']);
    return Number.isFinite(fromMirror) && fromMirror > 0 ? fromMirror : 0;
  }

  /** 这条会话真有动静吗：收到过 acp/state 回帧，或者派出还不满 NO_FRAME_RENEW_LIMIT_MS。 */
  function sessionHasTraffic(sessionId, mirror, now) {
    const running = shared.state.runningSessions.find((item) => item.sessionId === sessionId);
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
    const center = shared.centerOf();
    if (center === null) return;
    const now = Date.now();
    for (const [sessionId, mirror] of shared.centerMirror) {
      if (!mirror.doing) {
        markCenterDoing(mirror);
        continue;
      }
      // 会话已经关了：不再续租，让任务中心照常把它当无响应，别一直挂着「在做」。
      if (
        shared.state.runningSessions.find((item) => item.sessionId === sessionId)?.status ===
        'closed'
      ) {
        continue;
      }
      if (!sessionHasTraffic(sessionId, mirror, now)) {
        // 同一会话只记一次：这一拍之后每 30 秒还会走到这里。
        if (!noFrameRenewNotes.has(sessionId)) {
          noFrameRenewNotes.add(sessionId);
          shared.emitNotice(
            'center_renew_skipped',
            `「${mirror.title}」派出去 ${NO_FRAME_RENEW_LIMIT_MS / 60_000} 分钟一点动静都没有，先不等了，任务中心会按失联收回重排`,
            [mirror.memberId],
          );
        }
        continue;
      }
      if (now - mirror.renewedAt < MIRROR_RENEW_EVERY_MS) continue;
      center['renew']?.(shared.DISPATCHER_ACTOR, {
        taskId: mirror.taskId,
        memberId: mirror.memberId,
      });
      mirror.renewedAt = now;
    }
    // 镜像已经收了的会话不再留着记号。
    for (const sessionId of noFrameRenewNotes) {
      if (!shared.centerMirror.has(sessionId)) noFrameRenewNotes.delete(sessionId);
    }
  }

  /** ACP 回帧来了顺手对一次镜像：续租按节流走，别每一帧都去问任务中心。 */
  const MIRROR_SYNC_EVERY_MS = 5_000;
  let lastMirrorSyncAt = 0;
  function syncCenterMirrorsOnFrame() {
    const now = Date.now();
    const pending = [...shared.centerMirror.values()].some((mirror) => mirror.doing !== true);
    if (!pending && now - lastMirrorSyncAt < MIRROR_SYNC_EVERY_MS) return;
    lastMirrorSyncAt = now;
    syncCenterMirrors();
  }

  /** 成员交回结果时，往派活方的对话发一句；memberId 用 app，以风的名义说，不冒充成员。 */
  function notifyRequester(mirror, text) {
    const conversationId = mirror['requesterConversationId'];
    if (typeof conversationId !== 'string' || conversationId === '') return;
    shared.ctx.emit(shared.GROUPS_COMMAND_EVENT, {
      op: 'message',
      sessionId: conversationId,
      memberId: 'app',
      text,
      at: Date.now(),
    });
  }

  /**
   * 这件活的派活方会话：镜像里记着派活方就看镜像，镜像已经收了或没记派活方
   * 照派活记录里的 requesterConversationId 找；两处都没有（任务中心自己发的活、主脑没经 dispatch_task）回空串。
   */
  function requesterConversationOf(taskId, sessionId = '') {
    if (sessionId !== '') {
      const mirror = shared.centerMirror.get(sessionId);
      if (mirror !== undefined) return str(mirror['requesterConversationId']);
    }
    for (const mirror of shared.centerMirror.values()) {
      if (mirror.taskId !== taskId) continue;
      // 镜像里记着派活方才算数；空串的（比如没带派活方会话的直派件）不算，接着找别的镜像。
      const conversationId = str(mirror['requesterConversationId']);
      if (conversationId !== '') return conversationId;
    }
    const record = shared.state.dispatchRecords.find((item) => str(item?.['taskId']) === taskId);
    return str(record?.['requesterConversationId']);
  }

  return {
    noteCenterStep,
    attachToCenter,
    publishToCenter,
    markCenterDoing,
    syncCenterMirrors,
    syncCenterMirrorsOnFrame,
    notifyRequester,
    requesterConversationOf,
    recentRequesterConversationOf,
  };
}
