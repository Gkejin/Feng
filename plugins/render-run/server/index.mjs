/**
 * render-run 插件服务端（M6）：订阅 ACP 事件，按会话维护执行条状态，
 * 并把排队/插话、编辑重发、按步重跑接到驱动上。
 * 附件跟着你那句话一起发（对话插件拼进正文），路径由宿主直接打开，都不经这里。
 *
 * 还原（「回到这句之前」）按方式分两路：文件交给派活按工作副本恢复点退，对话交给帮手小组收起；
 * 两路结果都收齐才记一条还原记录，不再交给驱动。
 *
 * 纯状态逻辑在 ../state.mjs；本文件只做事件/命令接线，不执行真实命令、不打开编辑器。
 */
import {
  ACP_DRIVER_PLUGIN_ID,
  GROUPS_SESSION_DELETED_EVENT,
  parseGroupsSessionDeletedEvent,
  PLUGIN_TARGET_FIELD,
} from '@feng/contracts';
import {
  capBars,
  clearDeterminacy,
  createRunState,
  DETERMINACY_LEVELS,
  editResend,
  projectUpdate,
  recordStep,
  rerunStep,
  RESTORE_MODES,
  setDeterminacy,
  UPDATE_KINDS,
} from '../state.mjs';

const MEMBER_UPDATE_EVENT = 'member/update';
const USAGE_UPDATED_EVENT = 'usage/updated';
const CONTEXT_COMPACTED_EVENT = 'context/compacted';
const MEMBER_ATTENTION_EVENT = 'member/attention';
const ACP_STATE_EVENT = 'acp/state';
const ACP_COMMAND_EVENT = 'acp/command';
const RENDER_RUN_COMMAND_EVENT = 'render-run/command';
const RENDER_RUN_STATE_EVENT = 'render-run/state';
const DISPATCH_COMMAND_EVENT = 'dispatch/command';
const DISPATCH_STATE_EVENT = 'dispatch/state';
const GROUPS_COMMAND_EVENT = 'groups/command';
const GROUPS_STATE_EVENT = 'groups/state';
const PLUGIN_ID = 'render-run';
const DEFAULT_SESSION = 'idle';
/** 等帮手小组收起对话的回帧：收起是本地动作，等得短。 */
const RESTORE_TALK_TIMEOUT_MS = 30_000;
/** 等派活退文件：找恢复点 30 秒，撤回还要等审批卡最多 10 分钟（派活的 RESTORE_UNDO_TIMEOUT_MS）。 */
const RESTORE_FILE_TIMEOUT_MS = 660_000;
/** 开菜单只查恢复点：派活那边查 30 秒，等不到就写「等太久没回应」。 */
const RESTORE_OPTIONS_TIMEOUT_MS = 30_000;
/** 查过的句子只留最近 20 条，旧的丢掉。 */
const RESTORE_OPTIONS_LIMIT = 20;
/** 已删会话只记最近这些，挡住迟到更新把执行条快照建回来；有上限才不会一直涨。 */
const DELETED_SESSION_LIMIT = 64;

function asRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value : {};
}

function str(value, fallback = '') {
  return typeof value === 'string' && value !== '' ? value : fallback;
}

function newSession(sessionId) {
  return {
    sessionId,
    state: createRunState(),
    restores: [],
    restoring: null,
    restoreOptions: {},
    acp: null,
  };
}

export default async function apply(ctx, resources) {
  const sessions = new Map();
  const deletedSessions = [];

  /** 起一个定时器，回收掉它的函数：插件服务端碰不到全局定时器，走宿主给的那套。 */
  function armTimer(callback, ms) {
    const timers = asRecord(asRecord(resources)['timer']);
    const start = timers['setTimeout'];
    if (typeof start !== 'function') return () => undefined;
    const handle = start.call(timers, callback, ms);
    return () => {
      const dispose = asRecord(handle)['dispose'];
      if (typeof dispose === 'function') void dispose.call(handle);
    };
  }

  /** 编号本身或 sessionId~memberId 这种拼法，只要落在已删名单里就当这会话没了。 */
  function isDeletedSession(id) {
    return deletedSessions.some((base) => id === base || id.startsWith(base + '~'));
  }

  /** 记一条已删会话，只留最近 DELETED_SESSION_LIMIT 条。 */
  function rememberDeletedSession(sessionId) {
    if (sessionId === '') return;
    const at = deletedSessions.indexOf(sessionId);
    if (at !== -1) deletedSessions.splice(at, 1);
    deletedSessions.push(sessionId);
    while (deletedSessions.length > DELETED_SESSION_LIMIT) deletedSessions.shift();
  }

  function sessionFor(payload) {
    const record = asRecord(payload);
    const id = str(record['sessionId'], DEFAULT_SESSION);
    if (isDeletedSession(id)) return null;
    let session = sessions.get(id);
    if (session === undefined) {
      session = newSession(id);
      sessions.set(id, session);
    }
    return session;
  }

  function emitState(session) {
    // 会话被删后，手里攥着旧 session 的异步流程也别再往外推状态。
    if (sessions.get(session.sessionId) !== session) return;
    const state = {
      sessionId: session.sessionId,
      // 条数封顶、超长正文已在 state 截断；这里再过一遍 capBars，迟到的旧帧也不会把全量正文发出去。
      bars: capBars(session.state.bars).map((bar) => ({ ...bar })),
      grouped: groupBars(session.state.bars),
      steps: session.state.steps.map((step) => ({ ...step, resends: [...step.resends] })),
      restores: session.restores.map((entry) => ({ ...entry })),
      restoreOptions: Object.fromEntries(
        Object.entries(session.restoreOptions).map(([messageId, option]) => [
          messageId,
          { ...option, file: { ...option.file } },
        ]),
      ),
      restoring: session.restoring === null ? null : { ...session.restoring },
      determinacy: session.state.determinacy,
      summary: session.state.summary,
      acp: session.acp === null ? null : { ...session.acp },
    };
    ctx.emit(RENDER_RUN_STATE_EVENT, {
      type: RENDER_RUN_STATE_EVENT,
      pluginId: PLUGIN_ID,
      state,
    });
  }

  function groupBars(bars) {
    const grouped = {};
    for (const kind of UPDATE_KINDS) {
      grouped[kind] = bars.filter((bar) => bar.kind === kind).length;
    }
    return grouped;
  }

  function citationResolver() {
    const reflect = asRecord(ctx['reflect']);
    const getter = reflect['get'];
    const service =
      typeof getter === 'function' ? asRecord(getter.call(reflect, 'memory:citations', false)) : {};
    if (typeof service['resolve'] !== 'function') {
      return undefined;
    }
    return (blockId) => service['resolve'](blockId);
  }

  function sendPrompt(session, text) {
    ctx.emit(ACP_COMMAND_EVENT, {
      type: ACP_COMMAND_EVENT,
      [PLUGIN_TARGET_FIELD]: ACP_DRIVER_PLUGIN_ID,
      op: 'prompt',
      sessionId: session.sessionId,
      text,
    });
  }

  // 等回帧的监听：插件卸下时一并收掉，不让定时器留在内核里。
  const restoreWaiters = new Set();
  let restoreSequence = 0;

  /**
   * 等一帧指定的状态回帧：到点没回就当没等到（null），监听和定时器当场收掉。
   * sessionId 用来在会话被删时把这帧等待和定时器一起收掉。
   */
  function waitFrame(event, match, timeoutMs, sessionId = '') {
    return new Promise((resolveWait) => {
      let finished = false;
      let stop = null;
      let disarm = null;
      const entry = { sessionId, cancel: null };
      const settle = (frame) => {
        if (finished) return;
        finished = true;
        restoreWaiters.delete(entry);
        if (typeof stop === 'function') stop();
        stop = null;
        if (disarm !== null) {
          disarm();
          disarm = null;
        }
        resolveWait(frame);
      };
      entry.cancel = settle;
      restoreWaiters.add(entry);
      stop = ctx.on(event, (payload) => {
        const frame = match(asRecord(payload));
        if (frame !== null) settle(frame);
      });
      disarm = armTimer(() => settle(null), timeoutMs);
    });
  }

  /** 群里删了会话：快照和等回帧的定时器一起收掉，编号进短名单挡住迟到更新。 */
  function forgetSession(sessionId) {
    if (sessionId === '') return;
    rememberDeletedSession(sessionId);
    for (const key of [...sessions.keys()]) {
      if (key === sessionId || key.startsWith(sessionId + '~')) sessions.delete(key);
    }
    for (const entry of [...restoreWaiters]) {
      if (entry.sessionId === sessionId || entry.sessionId.startsWith(sessionId + '~')) {
        entry.cancel(null);
      }
    }
  }

  /** 对话那路：让帮手小组把这条消息（含）之后收起，回收起条数。 */
  async function rewindConversation(session, input) {
    const waiting = waitFrame(
      GROUPS_STATE_EVENT,
      (payload) => {
        const view = asRecord(payload['state']);
        const rewind = asRecord(view['rewind']);
        if (Object.keys(rewind).length === 0) return null;
        const viewId = str(view['id'], str(view['sessionId']));
        if (viewId !== '' && viewId !== session.sessionId) return null;
        return rewind;
      },
      RESTORE_TALK_TIMEOUT_MS,
      session.sessionId,
    );
    ctx.emit(GROUPS_COMMAND_EVENT, {
      type: GROUPS_COMMAND_EVENT,
      op: 'rewindSession',
      sessionId: session.sessionId,
      messageId: input.messageId,
    });
    const rewind = await waiting;
    if (rewind === null) {
      return { ok: false, rewoundCount: 0, reason: '帮手小组那边没回话，对话没动' };
    }
    if (rewind['ok'] !== true) {
      return { ok: false, rewoundCount: 0, reason: str(rewind['error'], '没收起对话') };
    }
    const count = typeof rewind['rewoundCount'] === 'number' ? rewind['rewoundCount'] : 0;
    return { ok: true, rewoundCount: count, reason: '' };
  }

  /** 文件那路：交给派活按工作副本恢复点退文件，等它回帧说退成没退成。 */
  async function restoreFiles(session, input) {
    restoreSequence += 1;
    const requestId = `restore-${Date.now().toString(36)}-${String(restoreSequence)}`;
    const waiting = waitFrame(
      DISPATCH_STATE_EVENT,
      (payload) => {
        const restore = asRecord(asRecord(payload['state'])['restore']);
        if (str(restore['requestId']) !== requestId) return null;
        return restore;
      },
      RESTORE_FILE_TIMEOUT_MS,
      session.sessionId,
    );
    ctx.emit(DISPATCH_COMMAND_EVENT, {
      type: DISPATCH_COMMAND_EVENT,
      op: 'restoreWorktree',
      sessionId: memberSessionKey(session.sessionId, input.memberId),
      memberId: input.memberId,
      messageId: input.messageId,
      at: input.at,
      requestId,
    });
    const reply = await waiting;
    if (reply === null) {
      return { ok: false, reason: '派活那边没回话，文件没动', label: '' };
    }
    return {
      ok: reply['ok'] === true,
      reason: str(reply['reason']),
      label: str(reply['label']),
    };
  }

  /** 界面给的是对话编号，派活按成员的工作副本找恢复点，用成员会话键（帮手小组的拼法）。 */
  function memberSessionKey(conversationId, memberId) {
    return `${conversationId}~${memberId}`;
  }

  /** 开「回到这句之前」菜单时只查这句能不能退文件：问派活要恢复点，按 requestId 对回帧。 */
  async function checkRestoreOptions(session, input) {
    restoreSequence += 1;
    const requestId = `restore-options-${Date.now().toString(36)}-${String(restoreSequence)}`;
    const waiting = waitFrame(
      DISPATCH_STATE_EVENT,
      (payload) => {
        const point = asRecord(asRecord(payload['state'])['restorePoint']);
        if (str(point['requestId']) !== requestId) return null;
        return point;
      },
      RESTORE_OPTIONS_TIMEOUT_MS,
      session.sessionId,
    );
    ctx.emit(DISPATCH_COMMAND_EVENT, {
      type: DISPATCH_COMMAND_EVENT,
      op: 'findRestorePoint',
      sessionId: memberSessionKey(session.sessionId, input.memberId),
      memberId: input.memberId,
      messageId: input.messageId,
      at: input.at,
      requestId,
    });
    const reply = await waiting;
    const file =
      reply === null
        ? { ok: false, reason: '等太久没回应', label: '', createdAt: 0, retry: true }
        : {
            ok: reply['ok'] === true,
            reason: str(reply['reason']),
            label: str(reply['label']),
            createdAt: typeof reply['createdAt'] === 'number' ? reply['createdAt'] : 0,
            retry: false,
          };
    session.restoreOptions[input.messageId] = { file, checkedAt: Date.now() };
    const keys = Object.keys(session.restoreOptions);
    for (const old of keys.slice(0, Math.max(0, keys.length - RESTORE_OPTIONS_LIMIT))) {
      delete session.restoreOptions[old];
    }
  }

  /**
   * 「回到这句之前」按方式分两路：code 只退文件，conversation 只收起对话，both 两样都来。
   * 两路结果收齐才记一条还原记录；都还原时先收起对话，文件那路接着等审批。
   */
  async function restoreByMode(session, input) {
    const mode = RESTORE_MODES.includes(input.mode) ? input.mode : 'both';
    const filesWanted = mode === 'code' || mode === 'both';
    const talkWanted = mode === 'conversation' || mode === 'both';
    session.restoring = {
      messageId: input.messageId,
      mode,
      since: Date.now(),
    };
    emitState(session);
    const talk = talkWanted
      ? await rewindConversation(session, input)
      : { ok: true, rewoundCount: 0, reason: '' };
    const files = filesWanted
      ? await restoreFiles(session, input)
      : { ok: true, reason: '', label: '' };
    session.restoring = null;
    session.restores.push({
      id: `${String(session.restores.length + 1)}`,
      mode,
      at: input.at,
      messageId: input.messageId,
      files: {
        ok: files.ok === true,
        reason: str(files.reason),
        label: str(files.label),
      },
      rewoundCount: typeof talk.rewoundCount === 'number' ? talk.rewoundCount : 0,
    });
    const what = mode === 'code' ? '文件' : mode === 'conversation' ? '对话' : '文件和对话都';
    const problem = files.ok === true ? str(talk.reason) : str(files.reason, '没能退回文件');
    if (problem === '') {
      setDeterminacy(session.state, 'certain', `已把${what}还原到这句之前`);
    } else {
      setDeterminacy(session.state, 'uncertain', problem);
    }
    emitState(session);
  }

  ctx.effect(() => {
    const stopUpdate = ctx.on(MEMBER_UPDATE_EVENT, (payload) => {
      const record = asRecord(payload);
      const session = sessionFor(record);
      if (session === null) return;
      const kind = str(record['kind'], 'config');
      // usage / compaction 由专门事件补充，避免同一条更新画两根条。
      if (kind === 'usage' || kind === 'compaction') {
        emitState(session);
        return;
      }
      const text = str(record['text']);
      projectUpdate(
        session.state,
        {
          kind,
          text,
          raw: str(record['raw'], text),
          memberId: str(record['memberId']),
          round: typeof record['round'] === 'number' ? record['round'] : null,
          toolCallId: str(record['toolCallId']),
        },
        { resolve: citationResolver() },
      );
      emitState(session);
    });

    const stopUsage = ctx.on(USAGE_UPDATED_EVENT, (payload) => {
      const record = asRecord(payload);
      const session = sessionFor(record);
      if (session === null) return;
      const used = typeof record['used'] === 'number' ? record['used'] : 0;
      const size = typeof record['size'] === 'number' ? record['size'] : 0;
      projectUpdate(session.state, {
        kind: 'usage',
        text: `用量 ${String(used)}/${String(size)}`,
        raw: JSON.stringify(record),
        used,
        size,
        memberId: str(record['memberId']),
        round: typeof record['round'] === 'number' ? record['round'] : null,
      });
      emitState(session);
    });

    const stopCompacted = ctx.on(CONTEXT_COMPACTED_EVENT, (payload) => {
      const record = asRecord(payload);
      const session = sessionFor(record);
      if (session === null) return;
      const summary = str(record['summary']);
      projectUpdate(session.state, {
        kind: 'compaction',
        text: summary,
        raw: summary,
        compactionId: str(record['compactionId']),
        memberId: str(record['memberId']),
        round: typeof record['round'] === 'number' ? record['round'] : null,
      });
      emitState(session);
    });

    const stopAttention = ctx.on(MEMBER_ATTENTION_EVENT, (payload) => {
      const record = asRecord(payload);
      const session = sessionFor(record);
      if (session === null) return;
      const reason = str(record['reason'], 'completed');
      if (reason === 'completed') {
        setDeterminacy(session.state, 'certain', str(record['title']));
      } else {
        clearDeterminacy(session.state);
      }
      emitState(session);
    });

    // 驱动把轮次、对话放在事件的 state 里；以前读顶层，两项永远是 0 和空
    const stopAcpState = ctx.on(ACP_STATE_EVENT, (payload) => {
      const record = asRecord(payload);
      const session = sessionFor(record);
      if (session === null) return;
      const view = asRecord(record['state']);
      session.acp = {
        round: typeof view['round'] === 'number' ? view['round'] : 0,
        conversationLength: Array.isArray(view['conversation']) ? view['conversation'].length : 0,
      };
      emitState(session);
    });

    // 群里彻底删会话：快照、等回帧的定时器和这个会话的编号一起清掉。
    const stopSessionDeleted = ctx.on(GROUPS_SESSION_DELETED_EVENT, (payload) => {
      const deleted = parseGroupsSessionDeletedEvent(payload);
      if (deleted === null) return;
      forgetSession(deleted.sessionId);
    });

    return () => {
      stopUpdate?.();
      stopUsage?.();
      stopCompacted?.();
      stopAttention?.();
      stopAcpState?.();
      stopSessionDeleted?.();
    };
  }, 'render-run:events');

  ctx.effect(() => {
    const stopCommand = ctx.on(RENDER_RUN_COMMAND_EVENT, async (payload) => {
      const record = asRecord(payload);
      const op = str(record['op']);
      const session = sessionFor(record);
      if (session === null) return;

      if (op === 'state') {
        // 只读快照，不改状态。
      } else if (op === 'editResend') {
        const changed = editResend(session.state, str(record['stepId']), str(record['text']));
        if (changed !== null) {
          sendPrompt(session, str(changed.params['text']));
        }
      } else if (op === 'restore') {
        // 文件交给派活退工作副本、对话交给帮手小组收起；驱动不再管还原。
        await restoreByMode(session, {
          memberId: str(record['memberId']),
          messageId: str(record['messageId']),
          at: typeof record['at'] === 'number' ? record['at'] : 0,
          mode: str(record['mode'], 'both'),
        });
      } else if (op === 'restoreOptions') {
        await checkRestoreOptions(session, {
          memberId: str(record['memberId']),
          messageId: str(record['messageId']),
          at: typeof record['at'] === 'number' ? record['at'] : 0,
        });
      } else if (op === 'rerun') {
        const stepId = str(record['stepId']);
        const patch = asRecord(record['patch']);
        const calls = rerunStep(session.state, stepId, patch, (result) => {
          sendPrompt(session, `按步重跑 ${String(result.stepId)}：${str(result.params['text'])}`);
        });
        if (calls === 0) {
          return;
        }
      } else if (op === 'rerunAll') {
        // 整轮重跑是次级动作：不重写旧执行条，让成员新开一轮。
        sendPrompt(session, '整轮重跑');
      } else if (op === 'recordStep') {
        recordStep(session.state, record['step'] ?? record);
      } else if (op === 'determinacy') {
        const level = str(record['level']);
        setDeterminacy(
          session.state,
          DETERMINACY_LEVELS.includes(level) ? level : 'uncertain',
          str(record['summary']),
        );
      } else {
        return;
      }
      emitState(session);
    });
    return () => {
      stopCommand?.();
      for (const entry of [...restoreWaiters]) entry.cancel(null);
    };
  }, 'render-run:commands');

  // 装载后发一次快照，让壳侧 debug 立刻能看到 render-run 已上线。
  const bootSession = sessionFor({ sessionId: DEFAULT_SESSION });
  if (bootSession !== null) emitState(bootSession);
  return undefined;
}
