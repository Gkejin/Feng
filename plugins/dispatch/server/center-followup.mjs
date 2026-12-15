/** M9 派活插件：中心提交跟踪、换人重派与启动失败兜底（从 server/index.mjs 的 apply 闭包里拆出来的一块）。 */
import { scheduledResultBody } from '@feng/contracts';
import { notDoneLineOf } from '../delivery.mjs';
import { recordDispatchFailure, setMemberCooldown, upsertRunningSession } from '../state.mjs';
import { quotaExhaustionOf, quotaFailureText } from './member-quota.mjs';
import { isRecord, str } from './util.mjs';

/**
 * 建中心提交跟踪这块：成员一轮的结果照镜像落到任务中心（交回等验收、验收、作废换人），
 * 会话没起来时当场按失败收口并把中心那件放回队里重派。
 * shared 是各块共用的东西（ctx、resources、state、跟着块走的可变数据、还没拆成块的公共动作），
 * 见 docs/模块/dispatch.md「服务端怎么拆块」。块之间互相调用一律在调用时经 shared 取。
 */
export function createCenterFollowup(shared) {
  /** 交回正文：成员这一轮真正说的话（lastReply）优先，没有才退回固定状态行 body；都没有就明说，不拿空串糊过去。 */
  function centerSubmitSummary(record) {
    const detail = [str(record['title']), str(record['lastReply']) || str(record['body'])]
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
    const mirror = shared.centerMirror.get(sessionId);
    if (mirror === undefined) return;
    // 成员最后一句是额度用完：不按交回/中断收口，件放回队里、这位成员挂上冷却，
    // 免得同一件退给原会话再撞一次额度（Antigravity 的 quota reached 曾被记成第 1 轮完成）。
    if (str(record['reason']) === 'completed' && !sessionClosedWithoutResult) {
      // body 固定「第 N 轮完成。」，真正的末句在 lastReply；没有时退回 body。
      // 写「状态：做完」的正常交回即使引用了额度原文也照常验收。
      const reply = str(record['lastReply']) || str(record['body']);
      const found = quotaExhaustionOf(reply, Date.now());
      if (found.exhausted === true) {
        handleQuotaExhausted(mirror, sessionId, found.resetAt);
        return;
      }
    }
    // 走自己通道的成员（Marvis）收尾失败时只发 dispatch/notice，不发 member/attention；
    // 会话关了还没交回结果就按作废收尾，别让中心那件一直挂在「在做」、旧队列一直 queued。
    const reason = sessionClosedWithoutResult ? 'aborted' : str(record['reason']);
    // 等用户批准、等回答：会话还在，不动作。
    if (reason !== 'completed' && reason !== 'aborted') return;
    const center = shared.centerOf();
    if (center === null) return;
    shared.centerMirror.delete(sessionId);
    if (reason === 'completed') {
      const rawReply = str(record['lastReply']) || str(record['body']);
      // 给派活方的「做完了」只放正文：去掉「状态：做完」这类交回格式，取正文第一句。
      const resultBody = scheduledResultBody(rawReply);
      const handoff = (resultBody.split('\n').find((line) => line.trim() !== '') ?? '')
        .trim()
        .slice(0, 80);
      const notDoneLine = notDoneLineOf(rawReply);
      const doneLabel = `${shared.memberLabel(mirror.memberId)}做完了「${mirror.title}」`;
      shared.mirror.notifyRequester(
        mirror,
        notDoneLine === ''
          ? handoff === ''
            ? doneLabel
            : `${doneLabel}：${handoff}`
          : `${shared.memberLabel(mirror.memberId)}没做完「${mirror.title}」：${notDoneLine.slice(0, 80)}`,
      );
      // 照中心里已有的编号领下来的这件：交上去等调度验收，不替调度直接打勾（打勾会跳过待验收）。
      if (mirror.source === 'claim') {
        const submitted = center['submit']?.(shared.DISPATCHER_ACTOR, {
          taskId: mirror.taskId,
          summary: centerSubmitSummary(record),
          fromDispatch: true,
        });
        if (submitted?.ok !== true) {
          const status = str(shared.centerTaskOf(center, mirror.taskId)?.['status']);
          // 已经交过的（重复收尾）不再记一笔，其余落事件，别静默。
          if (status !== 'submitted' && status !== 'accepted') {
            shared.mirror.noteCenterStep(
              center,
              mirror.taskId,
              mirror.title,
              'dispatch_submit_failed',
              `交回没记上：${str(submitted?.error, '没回应')}`,
            );
          }
        }
        shared.sessions.forgetUnexpectedExits(mirror.taskId);
        shared.runCenter(shared.tickCenter);
        return;
      }
      // 验收备注带上成员这一轮说的话：只写标题的话，任务卡上看不出活到底做成了什么样。
      // 备注同样只留正文，不混交回格式的字样。
      const replyText = resultBody;
      // 交回写着「状态：没做完」「状态：卡住」：这一轮是正常结束，但活没做成，不能按做完验收。
      // 记成卡住带上那行，等主助手或用户决定补条件重派还是取消。
      if (notDoneLine !== '') {
        const stuck = center['stuck']?.(shared.DISPATCHER_ACTOR, {
          taskId: mirror.taskId,
          reason: `成员交回写着没做完（经 dispatch_task 派出）：${notDoneLine.slice(0, 300)}`,
        });
        if (stuck?.ok !== true) {
          shared.mirror.noteCenterStep(
            center,
            mirror.taskId,
            mirror.title,
            'dispatch_stuck_failed',
            `交回写着没做完，记卡住没成：${str(stuck?.error, '没回应')}`,
          );
        }
        shared.sessions.forgetUnexpectedExits(mirror.taskId);
        shared.runCenter(shared.tickCenter);
        return;
      }
      const accepted = center['accept']?.(shared.SCHEDULER_ACTOR, {
        taskId: mirror.taskId,
        note: `成员做完，按会话结果验收（经 dispatch_task 派出）：${mirror.title}${
          replyText === '' ? '' : `；${replyText.slice(0, 300)}`
        }`,
        fromDispatch: true,
      });
      if (accepted?.ok !== true) {
        // 已经验收过的（重复验收）不再记，只有真没记上才提示。
        const current = typeof center['view'] === 'function' ? center['view']() : null;
        const alreadyAccepted =
          current?.tasks?.find((item) => item['id'] === mirror.taskId)?.status === 'accepted';
        if (!alreadyAccepted) {
          shared.mirror.noteCenterStep(
            center,
            mirror.taskId,
            mirror.title,
            'dispatch_accept_failed',
            `验收没成：${str(accepted?.error, '没回应')}`,
          );
        }
      }
      // 这件验收完到头了：意外退出账跟着清掉。
      shared.sessions.forgetUnexpectedExits(mirror.taskId);
      // 验收完名额让出来了：立刻按空位再派一轮。
      shared.runCenter(shared.tickCenter);
      return;
    }
    const detail = [str(record['title']), str(record['body'])]
      .filter((item) => item !== '')
      .join('：');
    const cancelReason = detail === '' ? '会话中断，没交回结果' : detail;
    shared.mirror.notifyRequester(
      mirror,
      `${shared.memberLabel(mirror.memberId)}没做完「${mirror.title}」：${cancelReason.slice(0, 80)}`,
    );
    if (mirror.exited !== true) {
      // 已经报过进程退出的不用再作废：任务中心那件已是失联，再作废会盖掉退出原因。
      const cancelled = center['cancel']?.(shared.SCHEDULER_ACTOR, {
        taskId: mirror.taskId,
        reason: cancelReason,
        fromDispatch: true,
      });
      if (cancelled?.ok !== true) {
        shared.mirror.noteCenterStep(
          center,
          mirror.taskId,
          mirror.title,
          'dispatch_cancel_failed',
          `取消没成：${str(cancelled?.error, '没回应')}`,
        );
      }
      // 真正作废（不是意外退出后原会话重派）：这件到头了，退出账清掉。
      shared.sessions.forgetUnexpectedExits(mirror.taskId);
    }
    // 这件离手了：名额让出来，立刻按空位再派一轮。
    shared.runCenter(shared.tickCenter);
  }

  /**
   * 额度触限：中心那件回到排队并记失败原因，成员挂冷却到恢复时刻，派活回执和界面都能看到。
   * 会话关掉、登记撤掉：退回重派只会换人换会话，不会把同一句触限再交回一次。
   */
  function handleQuotaExhausted(mirror, sessionId, resetAt) {
    const memberId = str(mirror['memberId']);
    const label = shared.memberLabel(memberId);
    const reason = quotaFailureText(label, resetAt);
    const now = Date.now();
    setMemberCooldown(shared.state, memberId, reason, resetAt, now);
    // 冷却写进插件数据目录：风重启后还在，不会又把额度没恢复的成员点名派一次。
    shared.persistCooldowns?.();
    upsertRunningSession(shared.state, { sessionId, memberId, status: 'closed' });
    shared.sessions.forgetSessionAlive(sessionId);
    recordDispatchFailure(shared.state, { taskId: mirror.taskId, memberId, reasons: [reason] });
    shared.centerMirror.delete(sessionId);
    shared.mirror.notifyRequester(mirror, `${label}没做完「${mirror.title}」：${reason}`);
    const center = shared.centerOf();
    if (center !== null) {
      const failed = center['sessionFailed']?.(shared.DISPATCHER_ACTOR, {
        taskId: mirror.taskId,
        kind: 'quota',
        message: reason,
      });
      if (failed?.ok !== true) {
        const putBack = center['reassign']?.(shared.SCHEDULER_ACTOR, {
          taskId: mirror.taskId,
          memberId: '',
        });
        if (putBack?.ok !== true) {
          shared.mirror.noteCenterStep(
            center,
            mirror.taskId,
            mirror.title,
            'dispatch_reassign_failed',
            `放回队里没成：${str(putBack?.error, '没回应')}`,
          );
        }
      }
    }
    shared.sessions.forgetUnexpectedExits(mirror.taskId);
    shared.emitAcp('kill-parent', { sessionId, memberId });
    shared.emitState();
    shared.runCenter(shared.tickCenter);
  }

  /**
   * 成员会话没起来（acp-driver 那条「ACP 命令失败」的 attention，reason 是 aborted）：
   * 派活记着在跑的这条标成已关、记一笔派活失败（dispatch_task 回执据此报 failed 带原因），
   * 中心那件放回队里——syncCenterMirrors 看不到在跑的会话，不再替它续租。
   * 派活没派过的会话不理：别把别处的失败算到派活头上。
   */
  /** 起会话当场就失败的那些说法：没启动、连不上、进程起不来、ACP 命令失败、stdout 已关闭、OpenProcess 失败等。只在老驱动没写 startFailed 时用来猜；写明了 startFailed 的照它认，不靠文案。 */
  const START_FAILURE_TEXT =
    /没启动|起不来|连不上|启动失败|无法启动|找不到命令|ENOENT|spawn|ACP 命令失败|stdout 已关闭|OpenProcess|EACCES|ETIMEDOUT/iu;

  function handleAcpStartFailed(payload) {
    const attention = isRecord(payload) ? payload : {};
    if (str(attention['reason']) !== 'aborted') return false;
    const sessionId = str(attention['sessionId']);
    if (sessionId === '') return false;
    // 驱动在载荷里写明是哪条命令失败（op）、是不是起会话那一步（startFailed）：
    // 中途切模型、取消、发话这类命令报一次错不是「会话没起来」，照旧收口会把还在跑的会话标成已关、
    // 杀进程、放回队里、吞掉后面的话（t2144；4c87a91 只改了驱动和 acp-driver 这头，这里漏了）。
    const startFailedFlag = attention['startFailed'];
    const op = str(attention['op']);
    if (startFailedFlag === false) return false;
    if (op !== '' && op !== 'start') return false;
    const running = shared.state.runningSessions.find((item) => item.sessionId === sessionId);
    const mirror = shared.centerMirror.get(sessionId);
    const startFailure = START_FAILURE_TEXT.test(
      `${str(attention['title'])}\n${str(attention['body'])}`,
    );
    if (startFailedFlag === true || op === 'start') {
      // 写明了是 start 那一步失败（startFailed 为 true，或 op 是 start）：按起会话失败收口。
      // 派活既没有这条会话、也没有派出去的那件：别把别处的失败算到派活头上。
      if (running === undefined && mirror === undefined) return false;
    } else if (running === undefined) {
      // 老驱动、Marvis 起不来的提醒都不带 startFailed 和 op：一字不改走原来的认法。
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
    upsertRunningSession(shared.state, { sessionId, memberId, status: 'closed' });
    // 这条会话再没有回帧了：上一次的判活结论作废，别让它接着算在跑。
    shared.sessions.forgetSessionAlive(sessionId);
    const taskId =
      mirror === undefined
        ? str(shared.sessions.registryEntryOf(sessionId)?.['taskId'])
        : mirror.taskId;
    const reason =
      [str(attention['title']), str(attention['body'])].filter((item) => item !== '').join('：') ||
      'ACP 命令失败';
    recordDispatchFailure(shared.state, { taskId, memberId, reasons: [reason] });
    // 起不来要当场看得见原因：写一行基座日志，并杀掉刚起来的成员进程，不留空转。
    shared.ctx.emit('plugin/log', {
      type: 'plugin/log',
      pluginId: shared.PLUGIN_ID,
      level: 'warn',
      message: `派给 ${memberId} 的会话 ${sessionId} 没起来，放回队里：${reason}`,
    });
    shared.emitAcp('kill-parent', { sessionId, memberId });
    // 派活已把任务放回队里：发一条带专门原因的命令，让 acp-driver 只挡这条会话后续排队的 prompt。
    // 不复用 member/attention 的 aborted——暂停/叫停也是 aborted，复用会把恢复后的话吞掉。
    shared.emitAcp('mark-failed-start', { sessionId, memberId, reason: 'cannot_start' });
    if (mirror !== undefined) {
      shared.centerMirror.delete(sessionId);
      // 派活方也告诉一声：这件没起来、已经放回队里，别让它以为派出去了在等。
      shared.mirror.notifyRequester(
        mirror,
        `${shared.memberLabel(mirror.memberId)}没做完「${mirror.title}」：${reason.slice(0, 80)}`,
      );
      const center = shared.centerOf();
      if (center !== null) {
        // 用 sessionFailed 而不是裸 reassign：它把原因写进任务中心 failures、状态回到排队，
        // 任务中心那件点开就看得到为什么没派成；只有它失败才退回老的裸放回。
        const failed = center['sessionFailed']?.(shared.DISPATCHER_ACTOR, {
          taskId: mirror.taskId,
          kind: 'cannot_start',
          message: reason,
        });
        if (failed?.ok !== true) {
          const putBack = center['reassign']?.(shared.SCHEDULER_ACTOR, {
            taskId: mirror.taskId,
            memberId: '',
          });
          if (putBack?.ok !== true) {
            shared.mirror.noteCenterStep(
              center,
              mirror.taskId,
              mirror.title,
              'dispatch_reassign_failed',
              `放回队里没成：${str(putBack?.error, '没回应')}`,
            );
          }
        }
      }
    }
    shared.emitState();
    return true;
  }

  return {
    centerSubmitSummary,
    followCenterMirror,
    handleAcpStartFailed,
    handleQuotaExhausted,
  };
}
