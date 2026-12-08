/** M9 派活插件：通知与推送——插件通知事件、任务中心失联/卡住/失败与空位补位的当场推送（从 server/index.mjs 的 apply 闭包里拆出来的一块）。 */
import { isRecord, str } from './util.mjs';

/**
 * 建通知与推送这块：发 dispatch/notice 事件、任务中心报的失联卡住没进展疑似卡死推给派活方对话、
 * 成员失败每多一条推一条、空位补位补上了活说一句，都在里面。
 * shared 是各块共用的东西（ctx、resources、state、跟着块走的可变数据、还没拆成块的公共动作），
 * 见 plugins/dispatch/README.md「服务端怎么拆块」。块之间互相调用一律在调用时经 shared 取。
 */
export function createNotices(shared) {
  function emitNotice(kind, message, details = [], taskId = '') {
    shared.ctx.emit(shared.DISPATCH_NOTICE_EVENT, {
      type: shared.DISPATCH_NOTICE_EVENT,
      pluginId: shared.PLUGIN_ID,
      kind,
      message,
      ...(details.length > 0 ? { details } : {}),
      // 认得出任务编号就带上：基座据此给管道推送填 taskId，只等这件活的人才会被叫醒。
      ...(taskId === '' ? {} : { taskId }),
      at: Date.now(),
    });
  }

  /**
   * 不带任务编号的通知发给哪段对话：这件的派活方，查不到退到最近 24 小时里派过活的那段对话；
   * 都没有回空串，调用方就不发（不报错）。带任务编号的走 requesterConversationOf，不退。
   */
  function untaskedNoticeConversationOf(taskId) {
    const conversationId = shared.mirror.requesterConversationOf(taskId);
    return conversationId !== '' ? conversationId : shared.mirror.recentRequesterConversationOf();
  }

  /** 任务中心这几种事要立刻跟派活方说：失联、卡住、没进展（疑似卡死和看门狗预警由 sessions.handleHungEvents 统一推给上级并去重）。 */
  const BOARD_EVENT_LABELS = {
    lost: '失联了',
    stuck: '卡住了',
    no_progress: '没进展',
  };
  /** 同一件事只推一次：任务中心状态帧会反复带着同一条事件。 */
  const notifiedBoardEvents = new Set();
  const NOTIFIED_BOARD_EVENT_LIMIT = 200;

  /**
   * 任务中心报失联、卡住、没进展：事件一到就推给派活方那个对话，
   * 镜像没了照派活记录里的 requesterConversationId 推，不再等下一拍轮询；
   * 查不到派活方的发一条通知，界面和主会话都看得见。
   */
  function notifyBoardEvents(centerView) {
    const events = Array.isArray(centerView?.events) ? centerView.events : [];
    const tasks = Array.isArray(centerView?.tasks) ? centerView.tasks : [];
    for (const [eventIndex, item] of events.entries()) {
      if (!isRecord(item)) continue;
      const kind = str(item['kind']);
      const label = BOARD_EVENT_LABELS[kind];
      if (label === undefined) continue;
      const taskId = str(item['taskId']);
      if (taskId === '') continue;
      // 事件没写 at 时 Number(undefined) 是 NaN，两条不同的事会被当成同一条去重掉；
      // 这会儿改用正文加在这帧里的下标认每条，各发各的。
      const at = item['at'];
      const when =
        at === undefined || at === null || at === ''
          ? `${str(item['text'])}|${eventIndex}`
          : String(at);
      const key = `${taskId}|${kind}|${when}`;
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
      const conversationId = shared.mirror.requesterConversationOf(taskId);
      if (conversationId !== '') {
        shared.mirror.notifyRequester({ requesterConversationId: conversationId }, text);
        continue;
      }
      emitNotice(`center_${kind}`, text, [], taskId);
    }
  }

  /** 这一轮领下了哪些活（编号 → 谁在做、叫什么）：用来认出空位补位补上了哪一件。 */
  function claimedSnapshot() {
    const center = shared.centerOf();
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

  /**
   * 空位补上了活：立刻跟派活方说一句；这件的派活方查不到就发给最近 24 小时里派过活的那段对话，
   * 都没有就不发（不报错）。
   */
  function notifySlotFilled(before) {
    for (const [taskId, row] of claimedSnapshot()) {
      if (before.has(taskId)) continue;
      const text = `空位补位：${shared.memberLabel(row.memberId)}接下了「${row.title}」`;
      const conversationId = untaskedNoticeConversationOf(taskId);
      if (conversationId === '') continue;
      shared.mirror.notifyRequester({ requesterConversationId: conversationId }, text);
    }
  }

  /**
   * 一件活上次看到失败了几条：只用来认出这一拍新记下的那几条。
   * 只更新这一帧还在广播里的任务；暂时不在的那件留着基线，回来后新增的失败照常推，旧的也不翻账补推。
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
          ? `已换给${shared.memberLabel(nextBy)}`
          : '已放回队里换人重派';
    const who = memberId === '' ? '成员' : shared.memberLabel(memberId);
    return `「${title}」${who}这边出了错：${reason}（${tail}）`;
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
        if (str(failure['kind']) === 'quota') shared.recordQuotaFailure(failure, title);
        const text = failureNoticeText(title, failure, task);
        const conversationId = shared.mirror.requesterConversationOf(taskId);
        if (conversationId !== '') {
          shared.mirror.notifyRequester({ requesterConversationId: conversationId }, text);
          continue;
        }
        const memberId = str(failure['memberId']);
        emitNotice('member_failed', text, memberId === '' ? [] : [memberId], taskId);
      }
    }
    // 只改这一帧出现的任务：不在广播里的那件留着基线，回来时只推新多的，不整表丢掉。
    for (const [taskId, count] of seenNow) seenTaskFailures.set(taskId, count);
  }

  /**
   * 队列见底：这一轮有空位却一件也派不出，叫醒派活方补卡；文案由派活那边按卡因汇总好。
   * 这条没有任务编号可认：发给最近 24 小时里派过活的那段对话，没有这样的对话就不发（不报错）。
   */
  function notifyQueueLow(text) {
    const conversationId = shared.mirror.recentRequesterConversationOf();
    if (conversationId === '') return;
    shared.mirror.notifyRequester({ requesterConversationId: conversationId }, text);
  }

  return {
    emitNotice,
    notifyQueueLow,
    notifyBoardEvents,
    claimedSnapshot,
    notifySlotFilled,
    failureNoticeText,
    notifyMemberFailures,
  };
}
