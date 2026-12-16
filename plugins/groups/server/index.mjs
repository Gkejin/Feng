/** M8 群服务：命令与 M5 事件接线，头像图片经基座文件句柄写到应用数据目录。 */
import {
  ACP_DRIVER_PLUGIN_ID,
  askHost,
  BUTLER_GROUP_ID,
  FENG_MODEL_SETTING_KEY,
  MODEL_SERVICES_SETTING_KEY,
  parseModelServices,
  resolveModelChoice,
  titleCallFor,
  titleTextFromResponse,
  DISPATCH_RULES_SERVICE,
  DISPATCH_SERVICE,
  MEMORY_COMPOSE_SERVICE,
  PLUGIN_TARGET_FIELD,
  PLAN_APPROVED_PROMPT,
  planRevisePrompt,
  renderSessionMarkdown,
  SESSION_ENV_EVENT,
} from '@feng/contracts';
import { join } from 'node:path';
import {
  appendHandoff,
  appendMessage,
  archiveSession,
  deleteSession,
  trashSession,
  untrashSession,
  avatarView,
  beginMemberPause,
  endMemberPause,
  isMemberPaused,
  closeSideQuestion,
  createDefaultGroup,
  createGroup,
  createGroupState,
  createSession,
  openDispatchSession,
  appendDispatchPrompt,
  deleteGroup,
  dropRelays,
  ensureSessionTitles,
  forkSession,
  forkSessionFromSummary,
  listMessages,
  listSessionsByMember,
  markInboxRead,
  memberLabelOf,
  openPreview,
  pageMessages,
  recordCompaction,
  recordSessionEnv,
  relayEntries,
  relayToSource,
  recordUsage,
  removeMember,
  renameSession,
  restoreSession,
  rewindSession,
  searchHistory,
  searchSessions,
  setGroupRoles,
  sideQuestion,
  switchGroup,
  updateGroup,
  uploadAvatar,
  upsertInbox,
  viewState,
} from '../state.mjs';
import {
  appendMemberError,
  applyMemberUpdate,
  approvalItem,
  finishMemberTurn,
  lastRound,
  memberSessionKey,
  runningMembers,
  sendMessage,
} from '../timeline.mjs';
import { memberErrorText } from '../member-error-text.mjs';
import { editQueued, enqueue, moveQueued, putBack, queueView, takeQueued } from '../queue.mjs';
import { clearDraft, draftKey, draftOf, setDraft } from '../drafts.mjs';
import { withForkContext, withRewindContext } from '../fork-context.mjs';
import { AVATAR_MIME_TYPES, MAX_AVATAR_BYTES, normalizeAvatarKind } from '../avatar.mjs';
import { createGroupsPersistence, GROUPS_STORE_SERVICE } from '../persist.mjs';
import {
  scopePayloadFor,
  setSessionPermission,
  setSessionWorkspaces,
  shareSessionScope,
} from '../session-scope.mjs';
import {
  addSessionMembers,
  applyModelTitle,
  firstExchange,
  markDispatched,
  migrateSessionModel,
  needsModelTitle,
  newSession,
  searchMessages,
} from '../session-model.mjs';
import { failGoal, promptTextFor, roundEnd, setSessionMode, stopGoal } from '../session-mode.mjs';

const BUTLER_MAIN_SESSION = 'butler';
const BUTLER_GROUP_MEMBER_ID = 'feng';
const GROUPS_COMMAND_EVENT = 'groups/command';
const GROUPS_STATE_EVENT = 'groups/state';
const GROUPS_PREVIEW_EVENT = 'groups/preview';
const GROUPS_TIMELINE_EVENT = 'groups/timeline';
const GROUPS_SESSION_DELETED_EVENT = 'groups/session-deleted';
const GROUPS_RUNNING_STALE_ALERT_EVENT = 'groups/running-stale-alert';
const DISPATCH_COMMAND_EVENT = 'dispatch/command';
const DISPATCH_STATE_EVENT = 'dispatch/state';
const ACP_COMMAND_EVENT = 'acp/command';
const ACP_PAUSE_EVENT = 'acp/pause';
const APPROVAL_COMMAND_EVENT = 'approvals/command';
const APPROVAL_DECISION_EVENT = 'approvals/decision';
const APPROVAL_STATE_EVENT = 'approvals/state';
const AVATAR_UPDATED_EVENT = 'avatar/updated';
const MEMBER_UPDATE_EVENT = 'member/update';
const MEMBER_ATTENTION_EVENT = 'member/attention';
const USAGE_UPDATED_EVENT = 'usage/updated';
const CONTEXT_COMPACTED_EVENT = 'context/compacted';
const RENDER_RUN_STATE_EVENT = 'render-run/state';
const MEMBER_REGISTRY_COMMAND_EVENT = 'member-registry/command';
const MEMBER_REGISTRY_STATE_EVENT = 'member-registry/state';
const PLUGIN_ID = 'groups';
/** 「在回话」几分钟没有任何事件就发静默预警：只提醒不擅自清在回话、不结轮、不放行排队。 */
const RUNNING_STALE_MS = 3 * 60 * 1000;
/** 多久查一次静默：比预警间隔密，提醒得及时，也不用每个事件都算一遍。 */
const RUNNING_SWEEP_MS = 30 * 1000;
/** 发话前等派活钉恢复点：3 秒没收到任何回帧就当派活不在，照常发。 */
const CHECKPOINT_FIRST_TIMEOUT_MS = 3_000;
/** 收到 pending 后等结果的上限：结果回来（含不在工作副本）马上发。 */
const CHECKPOINT_RESULT_TIMEOUT_MS = 30_000;

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value, fallback = '') {
  return typeof value === 'string' && value !== '' ? value : fallback;
}

function num(value, fallback = 0) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/**
 * apply 的第二个参数是内核下发的 resources；头像写到插件私有数据目录（dirs.pluginData/groups）。
 * 开发态是 运行数据/缓存/插件数据/groups，打包后是 exe 旁的 数据/缓存/插件数据/groups。
 */
export default async function apply(ctx, resources) {
  const state = createGroupState();
  // 群和消息落盘：清单 requires 写了 groups:store，基座先提供好才装本插件；单测的假上下文没有它，只在内存里。
  const persistence = createGroupsPersistence(ctx[GROUPS_STORE_SERVICE]);
  persistence.restore(state);
  const sessions = new Map();
  // 彻底删掉的会话留个记号：迟到的成员事件不能再把它建回来、把消息写回去。
  const purgedSessions = new Set();
  const runBars = new Map();
  /** 每个会话「在回话」最后一次有动静的时刻：静默预警只看这里。 */
  const runningSeenAt = new Map();
  /** 每个会话最近一次发静默预警的时刻：满 3 分钟可重提醒一次，避免每 30 秒刷屏。 */
  const staleAlertedAt = new Map();
  /** 派活发恢复点命令 3 秒没回帧就当它不在，之后的话不再等；收到派活任何状态事件再恢复。 */
  let checkpointAbsent = false;
  /** 派活装好时会发一帧状态：没见过它出声就不等，免得没装派活时每句都白等 3 秒。 */
  let dispatchSeen = false;
  let checkpointSequence = 0;

  /** 还能接话的成员：在回话、且没被暂停。全群暂停时一个也没有。 */
  function acceptingMembers(sessionId) {
    if (state.allPaused === true) {
      return [];
    }
    return runningMembers(state, sessionId).filter((memberId) => !isMemberPaused(state, memberId));
  }

  /** 清掉这个会话的「在回话」和计时：用户手动停、会话真实结束都走这里。 */
  function clearRunning(sessionId) {
    if (state.running instanceof Map) {
      state.running.delete(sessionId);
    }
    runningSeenAt.delete(sessionId);
    staleAlertedAt.delete(sessionId);
  }

  /** 有动静就重新计时：几分钟没有任何事件才发静默预警。 */
  function touchRunning(sessionId) {
    if (sessionId !== '' && runningMembers(state, sessionId).length > 0) {
      runningSeenAt.set(sessionId, Date.now());
      staleAlertedAt.delete(sessionId);
    }
  }

  /** 事件带来的会话号先找已有会话（含界面建的），找不到才建一个临时会话。 */
  function sessionFor(payload) {
    const record = isRecord(payload) ? payload : {};
    const id = str(record['sessionId'], 'idle');
    // 已彻底删掉的会话：迟到事件直接丢掉，不重建会话也不写消息。
    if (purgedSessions.has(id)) {
      return null;
    }
    let session = sessions.get(id);
    // 缓存命中也得确认会话还在 state 里，免得拿着删掉的对象把消息写回去。
    if (session !== undefined && !state.sessions.some((item) => item.id === id)) {
      sessions.delete(id);
      session = undefined;
    }
    if (session === undefined) {
      session = state.sessions.find((item) => item.id === id);
    }
    if (session === undefined) {
      // S24：占位会话不带标题，等第一句正文落库时由 appendMessage 生成自动标题。
      // 原来写死「临时会话」会被当成真标题（titleSource=app-generated），之后永远不改名。
      session = createSession(state, { id, groupId: state.activeGroupId });
    }
    sessions.set(id, session);
    return session;
  }

  /**
   * 建群时能选的成员：成员注册表插件经 `member-registry/state` 报名单，这里记下最新一份，
   * 显示名相同的只留第一个。不直接取别的插件登记的服务：没声明依赖就取会抛错，声明了又要等它先装好。
   */
  let members = [];
  function availableMembers() {
    return members;
  }

  function rememberMembers(list) {
    const seen = new Set();
    const result = [];
    for (const entry of Array.isArray(list) ? list : []) {
      const id = str(entry?.id);
      const label = str(entry?.label, id);
      if (id === '' || seen.has(label)) {
        continue;
      }
      seen.add(label);
      result.push({ id, label });
    }
    members = result;
    state.availableMembers = result;
    // 名单第一次到达、库里从来没建过群：先建好「主对话」，打开就能直接打字，不用先看「还没有群」。
    createDefaultGroup(state, result);
  }

  /** 这个会话和当前群「新会话」里没发的草稿：界面头一回看到这个会话时拿来填输入框。 */
  function draftsView(sessionId) {
    const result = {};
    for (const key of [sessionId, draftKey('', state.activeGroupId)]) {
      const draft = key === '' ? null : draftOf(state, key);
      if (draft !== null) result[key] = draft;
    }
    return result;
  }

  /**
   * 发给界面的群状态：群、会话、最新一页消息，加上还在回话的成员、排着的话、草稿和能拉进群的成员。
   * 状态事件每次都整份推，这里不背整份消息：要整份的只有 listMessages 命令，回包里单独给。
   */
  function view(sessionId) {
    ensureSessionTitles(state);
    // 老路径新建的会话补上成员和来路（G3），再拷进载荷；不动「最近删除」。
    migrateSessionModel(state, { moveTrash: false });
    return {
      ...viewState(state, sessionId),
      running: runningMembers(state, sessionId),
      // 会话里一句话都还没有时不显示排队：前面没有消息，排队列出来只会让人以为卡住了。
      queue: hasMessages(sessionId) ? queueView(state, sessionId) : [],
      drafts: draftsView(sessionId),
      availableMembers: availableMembers(),
    };
  }

  function hasMessages(sessionId) {
    return state.messages.some((item) => item.sessionId === sessionId);
  }

  /** 群状态都从这里发：先把变了的群、会话和新消息写进库，再推给界面（载荷里只有最新一页消息）。 */
  function emitGroupsState(payload) {
    migrateSessionModel(state, { moveTrash: false });
    persistence.sync(state);
    ctx.emit(GROUPS_STATE_EVENT, payload);
  }

  /** 没点名会话的状态事件按当前群最近一个可见会话推，别拿群号去分页出空页。 */
  function recentSessionId(groupId = state.activeGroupId) {
    let recent = null;
    for (const session of state.sessions) {
      if (session.groupId !== groupId || session.archived === true) continue;
      if (typeof session.deletedAt === 'number') continue;
      if (recent === null || session.updatedAt >= recent.updatedAt) recent = session;
    }
    return recent?.id ?? '';
  }

  function emitState(sessionId = recentSessionId()) {
    emitGroupsState({
      type: GROUPS_STATE_EVENT,
      pluginId: PLUGIN_ID,
      state: view(sessionId),
    });
  }

  /** 时间线增量：只推这次新建或改动的条目，回复每长一段推一次，不整份重发。 */
  function emitTimeline(sessionId, items) {
    persistence.saveItems(state, items);
    ctx.emit(GROUPS_TIMELINE_EVENT, {
      type: GROUPS_TIMELINE_EVENT,
      pluginId: PLUGIN_ID,
      sessionId,
      items: items.map((item) => ({
        ...item,
        content: item.text,
        ...(item.detail === undefined ? {} : { detail: { ...item.detail } }),
      })),
      running: runningMembers(state, sessionId),
    });
  }

  function emitAcp(op, payload) {
    ctx.emit(ACP_COMMAND_EVENT, {
      ...payload,
      type: ACP_COMMAND_EVENT,
      [PLUGIN_TARGET_FIELD]: ACP_DRIVER_PLUGIN_ID,
      op,
    });
  }

  /** 运行时取别的插件的服务：先问 reflect，再回落到 ctx；取不到给 null。 */
  function runtimeService(name) {
    let service = undefined;
    const reflect = ctx['reflect'];
    if (isRecord(reflect) && typeof reflect['get'] === 'function') {
      try {
        service = reflect['get'](name);
      } catch {
        service = undefined;
      }
    }
    if (service === undefined) {
      try {
        service = ctx[name];
      } catch {
        service = undefined;
      }
    }
    return isRecord(service) ? service : null;
  }

  /** 现读一份设置值；设置服务没装（单测假上下文）就空表，各项按默认。 */
  function settingValues() {
    const service = runtimeService('settings:service');
    if (service === null || typeof service['all'] !== 'function') return {};
    try {
      const all = service['all']();
      return isRecord(all) && isRecord(all['values']) ? all['values'] : {};
    } catch {
      return {};
    }
  }

  /** 派活插件的服务：给主会话成员的会话组装任务中心调度 MCP；没装、没开就是 null。 */
  function taskMcpService() {
    const service = runtimeService(DISPATCH_SERVICE);
    return service !== null && typeof service['schedulerMcpServers'] === 'function'
      ? service
      : null;
  }

  /** 「分工规则」里设的主会话成员编号；规则服务取不到或没设就是空串。 */
  function mainSessionMemberId() {
    const service = runtimeService(DISPATCH_RULES_SERVICE);
    if (service === null || typeof service['get'] !== 'function') return '';
    try {
      const rules = service['get']();
      return isRecord(rules) ? str(rules['mainSession']) : '';
    } catch {
      return '';
    }
  }

  /**
   * 这个群里顶主会话的成员：规则写 butler 时是管家群里的风（成员编号 feng），
   * 别的群没有这位管家，就不挂调度 MCP；规则写成员编号时照它认。
   */
  function mainSessionMemberIdIn(groupId) {
    const mainSession = mainSessionMemberId();
    if (mainSession !== BUTLER_MAIN_SESSION) return mainSession;
    return groupId === BUTLER_GROUP_ID ? BUTLER_GROUP_MEMBER_ID : '';
  }

  /** 「分工规则」里没点名时发给谁；每次定收件人现取，规则一改下一条就按新值。 */
  function chatDefaultTarget() {
    const service = runtimeService(DISPATCH_RULES_SERVICE);
    if (service === null || typeof service['get'] !== 'function') return '';
    try {
      const rules = service['get']();
      return isRecord(rules) ? str(rules['chatDefaultTarget']) : '';
    } catch {
      return '';
    }
  }

  /** 只有本群的主会话成员带调度 MCP；服务不在、抛错或返回空都不带，群对话照旧。 */
  function schedulerMcpServersFor(groupId, conversationId, memberId, sessionId) {
    if (memberId === '' || memberId !== mainSessionMemberIdIn(groupId)) return [];
    const service = taskMcpService();
    if (service === null) return [];
    try {
      const servers = service['schedulerMcpServers']({ memberId, sessionId, conversationId });
      return Array.isArray(servers) ? servers : [];
    } catch {
      return [];
    }
  }

  /**
   * 等一帧派活状态回帧：到点没回就当没等到（null），监听和定时器当场收掉。
   * 写法照 plugins/render-run/server/index.mjs 等 state.restore 那一段。
   */
  function waitCheckpointFrame(match, timeoutMs) {
    return new Promise((resolveWait) => {
      let finished = false;
      let stop = null;
      let timer = null;
      const settle = (frame) => {
        if (finished) return;
        finished = true;
        if (typeof stop === 'function') stop();
        stop = null;
        if (timer !== null) {
          globalThis.clearTimeout(timer);
          timer = null;
        }
        resolveWait(frame);
      };
      stop = ctx.on(DISPATCH_STATE_EVENT, (payload) => {
        const frame = match(isRecord(payload) ? payload : {});
        if (frame !== null) settle(frame);
      });
      timer = globalThis.setTimeout(() => settle(null), timeoutMs);
    });
  }

  /**
   * 发话前给这句钉恢复点：命令带 requestId，按它对齐派活状态回帧。
   * 3 秒没收到任何回帧就当派活不在，之后不再等；回 pending 就再等结果最多 30 秒；
   * 拿到恢复点编号记进这条 user 消息的 checkpoints[memberId]，存盘、推时间线。
   */
  async function collectCheckpoints(conversationId, memberIds, text, messageId) {
    if (checkpointAbsent === true || messageId === '' || memberIds.length === 0) return;
    await Promise.all(
      memberIds.map(async (memberId) => {
        const requestId = `checkpoint-${Date.now().toString(36)}-${(checkpointSequence += 1)}`;
        const match = (payload) => {
          const view = isRecord(payload['state']) ? payload['state'] : {};
          const checkpoint = isRecord(view['checkpoint']) ? view['checkpoint'] : {};
          return str(checkpoint['requestId']) === requestId ? checkpoint : null;
        };
        const first = waitCheckpointFrame(match, CHECKPOINT_FIRST_TIMEOUT_MS);
        ctx.emit(DISPATCH_COMMAND_EVENT, {
          type: DISPATCH_COMMAND_EVENT,
          op: 'checkpointForMessage',
          sessionId: memberSessionKey(conversationId, memberId),
          memberId,
          messageId,
          label: `${text.slice(0, 16)}之前`,
          requestId,
        });
        let frame = await first;
        if (frame === null) {
          checkpointAbsent = true;
          return;
        }
        if (frame['pending'] === true) {
          frame = await waitCheckpointFrame(match, CHECKPOINT_RESULT_TIMEOUT_MS);
        }
        if (frame === null) return;
        const checkpointId = str(frame['checkpointId']);
        if (checkpointId === '') return;
        const message = state.messages.find((item) => item.id === messageId);
        if (message === undefined) return;
        if (!isRecord(message['checkpoints'])) message['checkpoints'] = {};
        message['checkpoints'][memberId] = checkpointId;
        emitTimeline(conversationId, [message]);
      }),
    );
  }

  /**
   * 一句话经 ACP 驱动交给成员：同一群会话里每个成员各一条成员会话，回复带着群会话号回来。
   * 分出去的会话里，成员头一回收到的话前面带上分出来之前的对话。
   * 会话「回到这句之前」收起过、这个成员还没补上上下文的：先关掉它那条旧会话重开，
   * 头一句话前面带上没收起的历史；带过一次就从名单里去掉。
   */
  function promptMembers(conversationId, memberIds, text, messageId = '') {
    const sendToMembers = () => {
      const session =
        sessions.get(conversationId) ?? state.sessions.find((item) => item.id === conversationId);
      const labelOf = (id) => memberLabelOf(state, id);
      const pending = Array.isArray(session?.rewindPending) ? session.rewindPending : [];
      // 这次要补上下文的成员：名单里、这次也要发给它。
      const rewinding = new Set(pending.filter((id) => memberIds.includes(id)));
      for (const memberId of memberIds) {
        const sessionId = memberSessionKey(conversationId, memberId);
        const schedulerServers = schedulerMcpServersFor(
          str(session?.groupId),
          conversationId,
          memberId,
          sessionId,
        );
        const afterRound = lastRound(state, conversationId, memberId);
        const needsRewind = rewinding.has(memberId);
        // 驱动按收到的顺序处理：先关掉旧会话，这句就从新会话开头接上。
        if (needsRewind) {
          emitAcp('close', { memberId, sessionId, conversationId });
        }
        // 正要说的这句已经记进会话了，前情里要跳过它（不然同一句会带两遍）。
        const said = needsRewind
          ? withRewindContext(state, conversationId, text, labelOf, str(messageId))
          : withForkContext(state, conversationId, memberId, text, labelOf, str(messageId));
        // 这位成员在这条群会话里还没回过话，就是新对话：第一条换成记忆插件拼好的那段。
        const firstText = afterRound === 0 ? firstMessageFor(conversationId, memberId, said) : null;
        // 能否动只由 driver 判断；暂停时它会把这条 prompt 按顺序存起来。
        emitAcp('prompt', {
          memberId,
          sessionId,
          conversationId,
          afterRound,
          ...scopePayloadFor(session, settingValues()),
          text: said,
          ...(firstText === null ? {} : { firstText }),
          ...(schedulerServers.length > 0 ? { mcpServers: schedulerServers } : {}),
        });
      }
      if (rewinding.size > 0 && session !== undefined) {
        session.rewindPending = pending.filter((id) => !rewinding.has(id));
        // 名单用过就落盘，别让重开应用后再补一遍同样的历史。
        persistence.sync(state);
      }
    };
    // 派活发过状态才等它钉恢复点；没见它出声、或上次等超时记着它不在，照常直接发。
    if (
      dispatchSeen === false ||
      checkpointAbsent === true ||
      messageId === '' ||
      memberIds.length === 0
    ) {
      sendToMembers();
      return;
    }
    // 发话前先钉恢复点；结果记在这条消息上，等完再发。
    void collectCheckpoints(conversationId, memberIds, text, messageId).then(sendToMembers);
  }

  /**
   * 新对话第一条：勾了「新对话带上规则」就带规则，再带这个群的群记忆、这位成员的私有记忆。
   * 记忆插件的服务装载先后不定，运行时再取；关着、取不到或什么都没带上，给 null，照发原话。
   */
  function firstMessageFor(conversationId, memberId, said) {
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
    if (!isRecord(service) || typeof service['firstMessage'] !== 'function') return null;
    const session =
      sessions.get(conversationId) ?? state.sessions.find((item) => item.id === conversationId);
    try {
      const composed = service['firstMessage']({
        groupId: str(session?.groupId),
        memberId,
        taskText: said,
      });
      return typeof composed === 'string' && composed !== '' ? composed : null;
    } catch {
      return null;
    }
  }

  /** 你说的一句话：记进时间线、交给收件人。发不出去推一条说明、返回 ''；发出去返回所在会话编号。 */
  function deliver(record, fallbackSessionId) {
    // 默认收件人跟着分工规则走：现取一次交给时间线，和点名走同一条派活路。
    // 新建时选了接谁的会话（G3）：没点名先发给它；不在岗再按分工规则的默认成员往下退。
    const target = state.sessions.find(
      (item) => item.id === str(record['sessionId'], fallbackSessionId),
    );
    const sent = sendMessage(state, {
      ...record,
      chatDefaultTarget: str(target?.primaryMemberId, chatDefaultTarget()),
    });
    if (sent === null || (typeof sent.error === 'string' && sent.error !== '')) {
      emitGroupsState({
        type: GROUPS_STATE_EVENT,
        pluginId: PLUGIN_ID,
        state: {
          ...view(str(record['sessionId'], fallbackSessionId)),
          sendError: sent === null ? '没有可发的内容，或这个群里还没有成员' : sent.error,
        },
      });
      return '';
    }
    sessions.set(sent.session.id, sent.session);
    addSessionMembers(sent.session, sent.memberIds);
    // G8：计划、目标模式按模式带上说明再交给成员；时间线里记的还是你的原话。
    const said = promptTextFor(sent.session, sent.text, settingValues());
    void promptMembers(sent.session.id, sent.memberIds, said, sent.message.id);
    emitTimeline(sent.session.id, [sent.message]);
    touchRunning(sent.session.id);
    return sent.session.id;
  }

  /**
   * 模式替你接着说的一句（目标自动推进、计划批了接着做、计划要改）：照你发话的路记进时间线，
   * 消息 detail.auto 标是哪种模式替你发的，界面据此和你亲手发的分开画。text 记进时间线，prompt 交给成员。
   */
  function autoPrompt(session, memberId, text, prompt, auto) {
    const sent = sendMessage(state, { sessionId: session.id, text, memberIds: [memberId] });
    if (sent === null || (typeof sent.error === 'string' && sent.error !== '')) return false;
    sent.message.detail = { ...sent.message.detail, auto };
    void promptMembers(sent.session.id, sent.memberIds, prompt, sent.message.id);
    emitTimeline(sent.session.id, [sent.message]);
    touchRunning(sent.session.id);
    return true;
  }

  /** 时间线里留一句应用说的话（目标停下、计划交去批了）。 */
  function modeNote(session, text, detail) {
    const line = appendMessage(state, {
      sessionId: session.id,
      groupId: session.groupId,
      memberId: 'app',
      role: 'app',
      text,
      detail,
    });
    emitTimeline(session.id, [line]);
  }

  /**
   * 一轮回完（没人还在回话）按模式走下一步。返回 true 表示模式已经起了下一轮，排着的话留到再下一轮。
   * 你点了停止就只停目标，不再自动发。
   */
  function afterModeRound(session, memberId, stoppedByYou, memberError) {
    if (stoppedByYou || memberError) {
      const text = memberError ? failGoal(session) : stopGoal(session);
      if (text !== null) modeNote(session, text, { goal: { ...session.goal } });
      return false;
    }
    const step = roundEnd(state, session, memberId);
    if (step === null) return false;
    if (step.kind === 'plan') {
      const planId = `plan-${session.id}-${Date.now().toString(36)}`;
      const approvalSession = memberSessionKey(session.id, memberId);
      session.planCard = {
        id: planId,
        memberId,
        approvalSessionId: approvalSession,
        at: Date.now(),
      };
      ctx.emit(APPROVAL_COMMAND_EVENT, {
        type: APPROVAL_COMMAND_EVENT,
        pluginId: 'approvals',
        op: 'plan',
        sessionId: approvalSession,
        id: planId,
        taskId: session.id,
        goal: str(session.title, '这一轮要做的事'),
        memberId,
        steps: step.steps,
      });
      modeNote(session, '计划交给你批了：批准就按计划做，要改就写上意见', {
        planCard: { ...session.planCard },
      });
      return false;
    }
    if (step.kind === 'continue') {
      return autoPrompt(session, memberId, step.prompt, step.prompt, 'goal');
    }
    modeNote(session, step.text, { goal: { ...session.goal } });
    return false;
  }

  /** 侧边会话和原会话共用工作区：分出来时照抄原会话的档和文件夹；普通分叉不动。 */
  function shareSideScope(fork) {
    if (fork.kind !== 'side') return;
    const source = state.sessions.find((item) => item.id === fork.sourceSessionId);
    shareSessionScope(fork, source ?? null);
  }

  /** 计划卡定了：批准替你回「按计划做」，要改把意见发回成员。认不出是哪个会话的计划卡就不管。 */
  function planDecision(record) {
    const approvalId = str(record['approvalId']);
    const session = state.sessions.find((item) => item.planCard?.id === approvalId);
    if (session === undefined) return false;
    const memberId = str(session.planCard.memberId);
    delete session.planCard;
    if (record['allowed'] === true) {
      autoPrompt(session, memberId, '按计划做', PLAN_APPROVED_PROMPT, 'plan');
    } else if (record['dropped'] === true) {
      // 「不做了」：不叫成员重拆，这一轮就停在这（计划卡上写着没批）；下一句话照计划模式重新拆。
    } else {
      const reason = str(record['reason']).trim() || '计划要改';
      // 要改：再拆一遍计划，这一轮回完照样交卡。
      session.planPending = true;
      autoPrompt(session, memberId, reason, planRevisePrompt(reason), 'plan');
    }
    emitState(session.id);
    return true;
  }

  /**
   * 侧边会话捎来的话：原会话这一轮结束后，作为下一轮开头的一句送进去。
   * 多条捎话合成一条；promptMembers 会照 lastRound/afterRound 接着下一轮数。
   */
  function flushRelays(sessionId) {
    const items = relayEntries(state, sessionId);
    if (items.length === 0) return 0;
    const memberIds = [
      ...new Set(items.flatMap((item) => (Array.isArray(item.memberIds) ? item.memberIds : []))),
    ];
    const sent = deliver(
      { sessionId, text: items.map((item) => item.text).join('\n'), memberIds },
      sessionId,
    );
    if (sent === '') return 0;
    dropRelays(state, sessionId);
    return items.length;
  }

  function emitPreview(result) {
    ctx.emit(GROUPS_PREVIEW_EVENT, {
      type: GROUPS_PREVIEW_EVENT,
      pluginId: PLUGIN_ID,
      ...result,
    });
  }

  /** 图片数据写到插件私有数据目录；表里只留相对引用，不给前端返回原始字节。 */
  async function saveAvatar(record) {
    const raw = record['bytes'];
    if (typeof raw !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(raw) || raw.length % 4 !== 0) {
      return { ok: false, error: '头像内容必须是合法 base64' };
    }
    const padding = raw.endsWith('==') ? 2 : raw.endsWith('=') ? 1 : 0;
    const decodedBytes = (raw.length / 4) * 3 - padding;
    if (decodedBytes === 0) {
      return { ok: false, error: '头像内容不能为空' };
    }
    if (decodedBytes > MAX_AVATAR_BYTES) {
      return { ok: false, error: `头像不能超过 ${MAX_AVATAR_BYTES} 字节` };
    }
    const mime = str(record['mimeType'], 'image/png');
    const extension = AVATAR_MIME_TYPES[mime];
    if (extension === undefined) {
      return { ok: false, error: '头像只支持 PNG/JPEG/GIF/WebP/SVG' };
    }
    const safeId = str(record['id']);
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(safeId)) {
      return { ok: false, error: '头像对象编号只能用字母、数字、下划线和横线' };
    }
    const kind = normalizeAvatarKind(record['kind']);
    const filename = `${kind}-${safeId}-${Date.now().toString(36)}.${extension}.b64`;
    const handle = await resources.file.open(join(resources.dataDir, filename));
    try {
      await handle.write(raw);
    } finally {
      handle.dispose();
    }
    const result = uploadAvatar(state, {
      ...record,
      bytes: new Uint8Array(decodedBytes),
      reference: filename,
    });
    if (!result.ok) {
      return result;
    }
    return result;
  }

  /** 彻底删一个会话：内存和库里连消息一起删，删成了再广播出去。成员还在回话就不删，返回 false。 */
  function purge(sessionId) {
    const messages = state.messages.filter((message) => message.sessionId === sessionId);
    const messageIds = messages.map((message) => message.id);
    // 说过话的成员要跟着事件发出去：会话一删就查不到了，别的插件还得按成员清自己的会话记录。
    const memberIds = [
      ...new Set(
        messages.map((message) => message.memberId).filter((memberId) => str(memberId) !== ''),
      ),
    ].filter((memberId) => memberId !== 'user');
    if (deleteSession(state, sessionId) === null) return false;
    sessions.delete(sessionId);
    runBars.delete(sessionId);
    purgedSessions.add(sessionId);
    persistence.deleteSession(sessionId, messageIds);
    // 插件之间不碰对方数据：只报「这个会话没了、里面有谁」，各插件自己清自己的文件和登记。
    ctx.emit(GROUPS_SESSION_DELETED_EVENT, {
      type: GROUPS_SESSION_DELETED_EVENT,
      pluginId: PLUGIN_ID,
      sessionId,
      memberIds,
    });
    return true;
  }

  function busyNotice(text = '这个会话里还有成员在回话，等它说完再删') {
    state.noticeSeq += 1;
    state.memberNotice = { id: state.noticeSeq, text };
  }

  /** 一批会话进「最近删除」；还有成员在回话的跳过，跳过几个说一句。 */
  function trashMany(ids) {
    const now = Date.now();
    let busy = 0;
    for (const id of new Set(ids)) {
      if (trashSession(state, id, now) === null && state.sessions.some((item) => item.id === id)) {
        busy += 1;
      }
    }
    if (busy > 0) busyNotice(`有 ${busy} 个对话还有成员在回话，没删；等它们说完再删`);
  }

  /** 群管理命令没办成时说给人听的话：错误码在 state.mjs，文案在这里。 */
  function groupErrorText(code) {
    if (code === 'group-busy' || code === 'member-running') return '群里还有在跑的会话';
    if (code === 'butler-group') return '主会话所在的小组不能删';
    if (code === 'empty-name') return '群名不能为空';
    if (code === 'member-not-in-group') return '这个成员不在群里';
    return '群不存在或已删除';
  }

  /** 删群后界面该停在哪个会话：这个群最近有动静的那一个，一个不剩就是空串。 */
  function newestSessionId(groupId) {
    const rows = state.sessions.filter(
      (item) => item.groupId === groupId && typeof item.deletedAt !== 'number',
    );
    rows.sort((left, right) => right.updatedAt - left.updatedAt);
    return rows[0]?.id ?? '';
  }

  // G3：删除统一进归档，不再按 7 天自动彻底删；老的「最近删除」在读库时整批挪进归档（migrateSessionModel）。

  /**
   * 第一轮回完给会话起个正经标题（G3）：用风的模型总结第一问第一答，起不成就留首句截出的临时名。
   * 只试一次（modelTitleTried 落盘），人改过名的不动；模型服务没配、外壳代办不在都静默跳过。
   */
  async function titleAfterRound(sessionId) {
    const session = state.sessions.find((item) => item.id === sessionId);
    if (!needsModelTitle(session)) return;
    const exchange = firstExchange(state, sessionId);
    if (exchange === null) return;
    const values = settingValues();
    const choice = resolveModelChoice(
      parseModelServices(values[MODEL_SERVICES_SETTING_KEY]).services,
      values[FENG_MODEL_SETTING_KEY],
    );
    session.modelTitleTried = true;
    if (choice === null) {
      persistence.sync(state);
      return;
    }
    const call = titleCallFor(
      choice.service.type,
      choice.model,
      exchange.userText,
      exchange.replyText,
    );
    let result;
    try {
      result = await askModel({ serviceId: choice.service.id, ...call });
    } catch {
      result = null;
    }
    const raw =
      isRecord(result) && result['ok'] === true ? titleTextFromResponse(result['body']) : '';
    if (applyModelTitle(session, raw)) {
      emitState(sessionId);
      return;
    }
    persistence.sync(state);
  }

  /** 模型请求交外壳代发；单测经 resources.askHost 注入假代办。 */
  function askModel(args) {
    if (isRecord(resources) && typeof resources['askHost'] === 'function') {
      return resources['askHost']('modelServicesCall', args);
    }
    return askHost(ctx, 'modelServicesCall', args);
  }

  /**
   * 静默巡检：会话「在回话」但几分钟（RUNNING_STALE_MS）没有新事件，只发非破坏性预警。
   * 不清在回话、不强制定稿、不插「没接上」、不放行排队消息；是否中止由用户或上级显式决定。
   */
  function sweepRunning(now = Date.now()) {
    const sessionIds = state.running instanceof Map ? [...state.running.keys()] : [];
    for (const sessionId of sessionIds) {
      const memberIds = runningMembers(state, sessionId);
      if (memberIds.length === 0) {
        clearRunning(sessionId);
        continue;
      }
      const seenAt = runningSeenAt.get(sessionId);
      if (seenAt === undefined) {
        runningSeenAt.set(sessionId, now);
        continue;
      }
      const silentMs = now - seenAt;
      if (silentMs < RUNNING_STALE_MS) {
        continue;
      }
      // 满 3 分钟可重提醒一次：别每 30 秒刷屏。收到新事件或手动停都会清掉标记。
      const alertedAt = staleAlertedAt.get(sessionId);
      if (alertedAt !== undefined && now - alertedAt < RUNNING_STALE_MS) {
        continue;
      }
      staleAlertedAt.set(sessionId, now);
      const minutes = Math.max(1, Math.round(RUNNING_STALE_MS / 60000));
      ctx.emit(GROUPS_RUNNING_STALE_ALERT_EVENT, {
        type: GROUPS_RUNNING_STALE_ALERT_EVENT,
        pluginId: PLUGIN_ID,
        conversationId: sessionId,
        memberId: memberIds[0] ?? '',
        sessionId,
        silentMs,
        message: `超过 ${minutes} 分钟未收到新进展，会话仍在运行，如需中止请手动停止`,
      });
    }
  }

  const runningTimer = globalThis.setInterval(sweepRunning, RUNNING_SWEEP_MS);
  ctx.effect(() => () => globalThis.clearInterval(runningTimer));

  ctx.effect(() => {
    const stopCommand = ctx.on(GROUPS_COMMAND_EVENT, async (payload) => {
      const record = isRecord(payload) ? payload : {};
      const op = str(record['op']);
      let sessionId = state.activeGroupId;

      if (op === 'state') {
        // 只读快照：认请求里的会话号，不带时用当前群。
        sessionId = str(record['sessionId'], state.activeGroupId);
      } else if (op === 'createGroup') {
        createGroup(state, record);
      } else if (op === 'switchGroup') {
        // 当前对话跟着群换：推出去的状态带新群最近那条对话和它的消息页；空群照旧带群号
        // （对不上任何对话，消息页是空的；空串会被当成「不按对话筛」把所有消息都塞进来），界面据此清掉上一个群的对话。
        if (switchGroup(state, str(record['groupId'])) !== null) {
          sessionId = state.currentSessionId || state.activeGroupId;
        }
      } else if (op === 'setRoles') {
        setGroupRoles(state, str(record['groupId']), record['roles']);
      } else if (op === 'deleteGroup') {
        // 删群连群里的会话一起删：会话照既有删会话路径清（消息、落盘、「会话已删」广播都走 purge）。
        const groupId = str(record['groupId'], state.activeGroupId);
        const result = deleteGroup(state, groupId);
        if (result.ok !== true) {
          emitGroupsState({
            type: GROUPS_STATE_EVENT,
            pluginId: PLUGIN_ID,
            state: { ...view(sessionId), groupError: groupErrorText(result.error) },
          });
          return;
        }
        persistence.batch(() => {
          for (const purgedId of result.sessionIds) purge(purgedId);
        });
        sessionId = newestSessionId(state.activeGroupId);
      } else if (op === 'updateGroup') {
        const result = updateGroup(
          state,
          str(record['groupId'], state.activeGroupId),
          record['name'],
        );
        if (result.ok !== true) {
          emitGroupsState({
            type: GROUPS_STATE_EVENT,
            pluginId: PLUGIN_ID,
            state: { ...view(sessionId), groupError: groupErrorText(result.error) },
          });
          return;
        }
      } else if (op === 'removeMember') {
        const result = removeMember(
          state,
          str(record['groupId'], state.activeGroupId),
          str(record['memberId']),
        );
        if (result.ok !== true) {
          emitGroupsState({
            type: GROUPS_STATE_EVENT,
            pluginId: PLUGIN_ID,
            state: { ...view(sessionId), groupError: groupErrorText(result.error) },
          });
          return;
        }
      } else if (op === 'createSession') {
        sessionId = createSession(state, record).id;
      } else if (op === 'newSession') {
        // G3：新建直接开一个会话，交给 memberId（不给按设置「新会话默认接谁」，没设接风）。
        const created = newSession(state, record, settingValues());
        state.activeGroupId = created.groupId;
        sessions.set(created.id, created);
        sessionId = created.id;
      } else if (op === 'openDispatchSession') {
        // 派活起会话前先按任务标题开好这段对话：已经有的（界面建的、老历史）不动，
        // 之后成员回话按会话号落进来，sessionFor 找得到就不再建占位的「新对话」。
        const existed = state.sessions.some((item) => item.id === str(record['sessionId']));
        const opened = openDispatchSession(state, record);
        if (opened === null) return;
        // G3：新开的是派出会话，记下派出方和所属主会话（派活带了派活方会话号时）。
        if (!existed) {
          markDispatched(state, opened, {
            mainSessionId: record['mainSessionId'],
            dispatchedBy: record['dispatchedBy'],
            memberId: record['memberId'],
          });
        }
        sessions.set(opened.id, opened);
        sessionId = opened.id;
        // 派给成员的那句原话也落进来，对话里看得到当初派了什么，不只有成员的回答。
        const asked = appendDispatchPrompt(state, record);
        if (asked !== null) emitTimeline(opened.id, [asked]);
      } else if (op === 'setSessionPermission') {
        // G2：这个会话自己的权限档；传空回到跟设置里的默认档。下一句发话起生效。
        const target = str(record['sessionId']);
        const raw = record['permissionTier'];
        if (setSessionPermission(state, target, typeof raw === 'string' ? raw : '') === null) {
          return;
        }
        sessionId = target;
      } else if (op === 'setSessionMode') {
        // G8：普通、计划、目标三种模式；目标模式可带目标和最大轮数。下一句发话起生效。
        const target = str(record['sessionId']);
        if (setSessionMode(state, target, record, settingValues()) === null) return;
        sessionId = target;
      } else if (op === 'setSessionWorkspaces') {
        // G2：这个会话绑的文件夹；说过话的成员下次发话在新文件夹里重开，前情带上接着聊。
        const target = str(record['sessionId']);
        if (setSessionWorkspaces(state, target, record['workspaces']) === null) return;
        sessionId = target;
      } else if (op === 'renameSession') {
        renameSession(state, str(record['sessionId']), str(record['title']));
      } else if (op === 'listMessages' || op === 'pageMessages') {
        sessionId = str(record['sessionId'], state.activeGroupId);
      } else if (op === 'searchSessions') {
        // 左栏一个搜索框：会话标题和消息正文一起搜，正文命中最多给最近的 30 句。
        const keyword = str(record['keyword']);
        const matches = searchSessions(state, keyword);
        const messageMatches = searchHistory(state, keyword).reverse().slice(0, 30);
        // G3：命中句带前后文、高亮位置、第几条、在不在归档里（契约 SessionSearchHit）。
        const hits = searchMessages(state, keyword);
        emitGroupsState({
          type: GROUPS_STATE_EVENT,
          pluginId: PLUGIN_ID,
          state: { ...view(sessionId), matches, messageMatches, hits },
          matches,
        });
        return;
      } else if (op === 'archiveSession') {
        const targetId = str(record['sessionId']);
        // null 有两种：会话不存在、成员还在回话。只有会话还在才归到「在回话」，照删会话拒绝的写法说明原因。
        if (
          archiveSession(state, targetId) === null &&
          state.sessions.some((item) => item.id === targetId)
        ) {
          busyNotice('这个对话还有成员在回话，等回完或先停下再归档');
        }
      } else if (op === 'trashSession') {
        if (trashSession(state, str(record['sessionId'])) === null) busyNotice();
      } else if (op === 'trashSessions') {
        // 一次删多个（勾选的那几个）：一起进「最近删除」，只落一次盘、推一次状态。
        const ids = Array.isArray(record['sessionIds'])
          ? record['sessionIds'].map((id) => str(id)).filter((id) => id !== '')
          : [];
        trashMany(ids);
      } else if (op === 'trashGroupSessions') {
        // 一个群里的全部对话（连归档的）进「最近删除」；群本身留着。
        const groupId = str(record['groupId'], state.activeGroupId);
        trashMany(
          state.sessions
            .filter((item) => item.groupId === groupId && item.deletedAt === undefined)
            .map((item) => item.id),
        );
      } else if (op === 'untrashSession') {
        untrashSession(state, str(record['sessionId']));
      } else if (op === 'untrashSessions') {
        // 一次删的那批整批撤销：都从「最近删除」拿回来。
        const ids = Array.isArray(record['sessionIds'])
          ? record['sessionIds'].map((id) => str(id)).filter((id) => id !== '')
          : [];
        for (const id of new Set(ids)) untrashSession(state, id);
      } else if (op === 'archiveSessions') {
        // G3：删除统一进归档，一次归档几个（勾选的那几个）；在回话的跳过并提示。
        const ids = Array.isArray(record['sessionIds'])
          ? record['sessionIds'].map((id) => str(id)).filter((id) => id !== '')
          : [];
        let busy = 0;
        for (const id of new Set(ids)) {
          if (archiveSession(state, id) === null && state.sessions.some((s) => s.id === id)) {
            busy += 1;
          }
        }
        if (busy > 0) busyNotice(`有 ${busy} 个对话还有成员在回话，没归档`);
      } else if (op === 'purgeArchived') {
        // G3：永久删除只在归档里做：没归档的不删。
        const ids = Array.isArray(record['sessionIds'])
          ? record['sessionIds'].map((id) => str(id)).filter((id) => id !== '')
          : [];
        const archived = new Set(
          state.sessions.filter((s) => s.archived === true).map((s) => s.id),
        );
        persistence.batch(() => {
          for (const id of new Set(ids)) if (archived.has(id)) purge(id);
        });
      } else if (op === 'purgeSession') {
        // 永久删除只对已归档、在「最近删除」里的对话，或一句话都没有的空对话（旁问没发出去时回滚）；
        // 正在用的对话先归档再删。
        const target = state.sessions.find((s) => s.id === str(record['sessionId']));
        if (target === undefined) return;
        if (
          target.archived !== true &&
          typeof target.deletedAt !== 'number' &&
          hasMessages(target.id)
        ) {
          busyNotice('先归档这个对话，再从归档里永久删除');
        } else if (!purge(target.id)) busyNotice();
      } else if (op === 'emptyTrash') {
        // 带 groupId 只清这个群的「最近删除」（界面上按群列、按群数），不带清全部群的。
        const groupId = str(record['groupId']);
        const ids = state.sessions
          .filter(
            (s) => typeof s.deletedAt === 'number' && (groupId === '' || s.groupId === groupId),
          )
          .map((s) => s.id);
        // 几百个一起彻底删：同一个事务里删，只提交一次。
        persistence.batch(() => {
          for (const id of ids) purge(id);
        });
      } else if (op === 'restoreSession') {
        restoreSession(state, str(record['sessionId']));
      } else if (op === 'forkSession') {
        const fork = forkSession(state, {
          id: str(record['id']),
          sessionId: str(record['sessionId']),
          fromMessageId: str(record['fromMessageId']),
          title: str(record['title']),
          // mode: 'side' 是侧边会话：带原会话最近一条摘要加摘要之后的全部对话。
          mode: str(record['mode']),
        });
        if (fork !== null) {
          sessionId = fork.id;
          shareSideScope(fork);
        }
        emitGroupsState({
          type: GROUPS_STATE_EVENT,
          pluginId: PLUGIN_ID,
          state: { ...view(sessionId), fork },
        });
        return;
      } else if (op === 'forkFromSummary') {
        const fork = forkSessionFromSummary(state, {
          id: str(record['id']),
          sessionId: str(record['sessionId']),
          summary: str(record['summary']),
          title: str(record['title']),
          mode: str(record['mode']),
        });
        if (fork !== null) {
          sessionId = fork.id;
          shareSideScope(fork);
        }
        emitGroupsState({
          type: GROUPS_STATE_EVENT,
          pluginId: PLUGIN_ID,
          state: { ...view(sessionId), fork },
        });
        return;
      } else if (op === 'rewindSession') {
        const rewindTarget = str(record['sessionId'], sessionId);
        const result = rewindSession(state, {
          sessionId: rewindTarget,
          messageId: str(record['messageId']),
        });
        if (result.ok === true && result.items.length > 0) {
          // 时间线增量带上 rewound 标记给界面折叠，同时把改过的消息写回库里。
          emitTimeline(rewindTarget, result.items);
        }
        emitGroupsState({
          type: GROUPS_STATE_EVENT,
          pluginId: PLUGIN_ID,
          state: {
            ...view(rewindTarget),
            rewind:
              result.ok === true
                ? {
                    ok: true,
                    rewoundCount: result.rewoundCount,
                    rewindPending: result.rewindPending,
                  }
                : { ok: false, error: result.error },
          },
        });
        return;
      } else if (op === 'historyByMember') {
        const sessionsByMember = listSessionsByMember(state, str(record['memberId']));
        emitGroupsState({
          type: GROUPS_STATE_EVENT,
          pluginId: PLUGIN_ID,
          state: { ...view(sessionId), sessionsByMember },
        });
        return;
      } else if (op === 'searchHistory') {
        const historyMatches = searchHistory(state, str(record['keyword']));
        emitGroupsState({
          type: GROUPS_STATE_EVENT,
          pluginId: PLUGIN_ID,
          state: { ...view(sessionId), historyMatches },
        });
        return;
      } else if (op === 'sideQuestion') {
        const side = sideQuestion(state, {
          sessionId: str(record['sessionId'], state.activeGroupId),
          question: str(record['question']),
        });
        emitGroupsState({
          type: GROUPS_STATE_EVENT,
          pluginId: PLUGIN_ID,
          state: { ...view(side.sessionId), sideQuestion: side },
        });
        return;
      } else if (op === 'relayToSource') {
        const sideId = str(record['sessionId'], sessionId);
        const result = relayToSource(state, {
          sessionId: sideId,
          text: str(record['text']),
          memberIds: record['memberIds'],
        });
        if (result.ok === true) {
          const sourceId = result.relay.sourceSessionId;
          // 原会话空着就直接收；还在跑就攒在队列里，等这一轮结束（见 member/attention）。
          if (acceptingMembers(sourceId).length === 0) {
            flushRelays(sourceId);
          }
        }
        emitGroupsState({
          type: GROUPS_STATE_EVENT,
          pluginId: PLUGIN_ID,
          state: { ...view(sideId), relay: result },
        });
        return;
      } else if (op === 'closeSideQuestion') {
        const closed = closeSideQuestion(state, str(record['sessionId']));
        emitGroupsState({
          type: GROUPS_STATE_EVENT,
          pluginId: PLUGIN_ID,
          state: { ...view(sessionId), closedSideQuestions: closed },
        });
        return;
      } else if (op === 'exportToFile') {
        // 导出对话：正文在这里拼，存到哪请本体弹另存为（清单写了 host:saveFile），结果按请求编号推回界面。
        const targetSessionId = str(record['sessionId'], sessionId);
        const cached = runBars.get(targetSessionId) ?? { bars: [], steps: [] };
        const session = state.sessions.find((item) => item.id === targetSessionId);
        const title = session?.title ?? '对话导出';
        const markdown = renderSessionMarkdown(
          listMessages(state, { sessionId: targetSessionId }),
          cached,
          { title, now: Date.now() },
        );
        const requestId = str(record['requestId']);
        const finish = (exportFile) =>
          emitGroupsState({
            type: GROUPS_STATE_EVENT,
            pluginId: PLUGIN_ID,
            state: { ...view(targetSessionId), exportFile: { requestId, ...exportFile } },
          });
        void askHost(ctx, 'saveTextFile', {
          title: '对话导出到哪里',
          name: title,
          fallbackName: '对话导出',
          extension: 'md',
          text: markdown,
        })
          .then((result) => finish({ ok: true, result }))
          .catch((error) =>
            finish({ ok: false, error: error instanceof Error ? error.message : String(error) }),
          );
        return;
      } else if (op === 'exportMarkdown') {
        const targetSessionId = str(record['sessionId'], sessionId);
        const cached = runBars.get(targetSessionId) ?? { bars: [], steps: [] };
        const run = {
          bars: Array.isArray(record['bars']) ? record['bars'] : cached.bars,
          steps: Array.isArray(record['steps']) ? record['steps'] : cached.steps,
        };
        // 只拼正文、按请求编号交回界面：存到哪由你在另存为里选，文件由窗口壳写（覆盖写，不往旧文件后面追加）。
        const session = state.sessions.find((item) => item.id === targetSessionId);
        const title = str(record['title'], session?.title ?? '会话导出');
        const markdown = renderSessionMarkdown(
          listMessages(state, { sessionId: targetSessionId }),
          run,
          { title, now: typeof record['now'] === 'number' ? record['now'] : Date.now() },
        );
        emitGroupsState({
          type: GROUPS_STATE_EVENT,
          pluginId: PLUGIN_ID,
          state: {
            ...view(targetSessionId),
            export: { requestId: str(record['requestId']), title, markdown },
          },
        });
        return;
      } else if (op === 'saveDraft') {
        // 草稿只存不推：界面手里就是最新的那份，推回去反倒可能盖掉你刚打的字。
        setDraft(
          state,
          draftKey(str(record['sessionId']), str(record['groupId'])),
          record['draft'],
        );
        persistence.sync(state);
        return;
      } else if (op === 'send') {
        const sent = deliver(record, sessionId);
        if (sent === '') return;
        sessionId = sent;
        // 发出去了才清草稿：发不出去时界面把字放回框里，草稿得还在。
        clearDraft(state, str(record['draftKey']));
      } else if (op === 'enqueue') {
        sessionId = str(record['sessionId'], sessionId);
        // 还有能接话的成员就排着，等它们回完再发；一个能接话的都没有就直接发，
        // 别让这句话排在没人来取的队里（成员起不来时也不至于卡在排队）。
        if (acceptingMembers(sessionId).length > 0) {
          enqueue(state, { ...record, sessionId });
        } else {
          const sent = deliver(record, sessionId);
          if (sent === '') return;
          sessionId = sent;
        }
        clearDraft(state, str(record['draftKey']));
      } else if (op === 'sendQueued' || op === 'removeQueued') {
        sessionId = str(record['sessionId'], sessionId);
        const item = takeQueued(state, sessionId, str(record['id']));
        if (item !== null && op === 'sendQueued' && deliver(item.record, sessionId) === '') {
          putBack(state, sessionId, item);
        }
      } else if (op === 'editQueued') {
        sessionId = str(record['sessionId'], sessionId);
        editQueued(state, sessionId, str(record['id']), str(record['text']));
      } else if (op === 'moveQueued') {
        sessionId = str(record['sessionId'], sessionId);
        moveQueued(state, sessionId, str(record['id']), num(record['to'], -1));
      } else if (op === 'cancel') {
        sessionId = str(record['sessionId'], sessionId);
        for (const memberId of runningMembers(state, sessionId)) {
          emitAcp('cancel', {
            memberId,
            sessionId: memberSessionKey(sessionId, memberId),
          });
        }
      } else if (op === 'pauseMember') {
        const memberId = str(record['memberId']);
        beginMemberPause(state, memberId);
        emitAcp('pause-member', { memberId });
      } else if (op === 'resumeMember') {
        const memberId = str(record['memberId']);
        endMemberPause(state, memberId);
        emitAcp('resume-member', { memberId });
      } else if (op === 'message') {
        // 系统消息只往还在的会话里写：会话已删或压根没建过时回一条失败原因，
        // 不交给 appendMessage 凭空造孤儿消息，也不静默丢掉。
        const targetId = str(record['sessionId']);
        const target = state.sessions.find((item) => item.id === targetId);
        if (target === undefined) {
          emitGroupsState({
            type: GROUPS_STATE_EVENT,
            pluginId: PLUGIN_ID,
            state: {
              ...view(targetId),
              sendError: '消息未写入：会话不存在或已删除',
            },
          });
          return;
        }
        sessionId = target.id;
        appendMessage(state, { ...record, sessionId: target.id, groupId: target.groupId });
      } else if (op === 'handoff') {
        // S28：换成员接手时先落一条接手提示，它是新成员那一轮的第一块。
        // 会话还没开就照这条消息开一条，标题写接手哪件活，别让提示落进没人看的会话。
        const targetId = str(record['sessionId'], 'idle');
        const opened =
          sessions.get(targetId) ?? state.sessions.find((item) => item.id === targetId);
        let target = opened;
        if (target === undefined) {
          target = createSession(state, {
            id: targetId,
            groupId: state.activeGroupId,
            appTitle: `接手「${str(record['taskTitle'], '上一件活')}」`,
          });
          // 接手开的是派出会话：记下接手的成员当执行者，左栏「按执行者筛」才认得出是谁在做，
          // 不会退成小组第一位成员。
          markDispatched(state, target, { memberId: record['memberId'] });
        }
        sessions.set(targetId, target);
        const item = appendHandoff(state, {
          ...record,
          sessionId: target.id,
          groupId: target.groupId,
        });
        sessionId = item.sessionId;
        emitTimeline(sessionId, [item]);
      } else if (op === 'inboxUpsert') {
        upsertInbox(state, record);
      } else if (op === 'inboxReadAll') {
        markInboxRead(state);
      } else if (op === 'inboxRead') {
        markInboxRead(state, record['ids']);
      } else if (op === 'preview') {
        emitPreview(openPreview(state, record));
      } else if (op === 'avatarUpload') {
        let result;
        try {
          result = await saveAvatar(record);
        } catch (error) {
          result = { ok: false, error: error instanceof Error ? error.message : String(error) };
        }
        ctx.emit(AVATAR_UPDATED_EVENT, {
          type: AVATAR_UPDATED_EVENT,
          pluginId: PLUGIN_ID,
          ...(result.ok ? { avatar: result.avatar } : { error: result.error }),
        });
        return;
      } else if (op === 'avatarGet') {
        ctx.emit(AVATAR_UPDATED_EVENT, {
          type: AVATAR_UPDATED_EVENT,
          pluginId: PLUGIN_ID,
          view: avatarView(state, record['kind'], record['id']),
        });
        return;
      } else {
        return;
      }

      emitGroupsState({
        type: GROUPS_STATE_EVENT,
        pluginId: PLUGIN_ID,
        state: view(sessionId),
        messages: op === 'listMessages' ? listMessages(state, { sessionId }) : undefined,
        page: op === 'pageMessages' ? pageMessages(state, record) : undefined,
      });
    });

    const stopUpdate = ctx.on(MEMBER_UPDATE_EVENT, (payload) => {
      const record = isRecord(payload) ? payload : {};
      // 注册等事件不带会话号与正文，不能落进群会话，否则 sessionFor 会回退成 idle。
      if (str(record['sessionId']) === '' && str(record['text']) === '') {
        return;
      }
      // 群聊发起的回复带群会话号，落回发话的那个会话；老路子（派活等）按 ACP 会话号归。
      const conversationId = str(record['conversationId']);
      const session = sessionFor(conversationId === '' ? record : { sessionId: conversationId });
      if (session === null) return;
      touchRunning(session.id);
      const item = applyMemberUpdate(state, { ...record, conversationId: session.id });
      if (item === null) {
        return;
      }
      if (item.role === 'message') {
        upsertInbox(state, {
          sessionId: session.id,
          memberId: item.memberId,
          kind: 'unread',
          reason: 'message',
          message: item.text,
        });
      }
      emitTimeline(session.id, [item]);
    });

    // 拒绝时写了理由：理由作为用户的下一句话发回给提这件事的成员，落在同一个会话里。
    const stopDecision = ctx.on(APPROVAL_DECISION_EVENT, (payload) => {
      const record = isRecord(payload) ? payload : {};
      if (planDecision(record)) return;
      const reason = str(record['reason']).trim();
      if (record['allowed'] !== false || reason === '') {
        return;
      }
      const item = approvalItem(state, str(record['approvalId']));
      if (item === null) {
        return;
      }
      const title = item.text;
      const sent = sendMessage(state, {
        sessionId: item.sessionId,
        text: reason,
        memberIds: [item.memberId],
        replyTo: { approvalId: str(record['approvalId']), title },
      });
      if (sent === null || (typeof sent.error === 'string' && sent.error !== '')) {
        return;
      }
      void promptMembers(
        sent.session.id,
        sent.memberIds,
        `我没有批准「${title}」。理由：${reason}`,
        sent.message.id,
      );
      emitTimeline(sent.session.id, [sent.message]);
    });

    // 窗口不在时定不了的、成员退出后失效的卡，进收件箱「等你回复」，不再无声消失。
    const stopApprovalState = ctx.on(APPROVAL_STATE_EVENT, (payload) => {
      const record = isRecord(payload) ? payload : {};
      const approvalState = isRecord(record['state']) ? record['state'] : {};
      for (const raw of Array.isArray(approvalState['queue']) ? approvalState['queue'] : []) {
        const card = isRecord(raw) ? raw : {};
        const status = str(card['status']);
        if (status !== 'expired' && status !== 'withdrawn') {
          continue;
        }
        const item = approvalItem(state, card['approvalId'] ?? card['id']);
        if (item === null) {
          continue;
        }
        upsertInbox(state, {
          sessionId: item.sessionId,
          memberId: item.memberId,
          kind: 'waiting_reply',
          reason: 'missed_approval',
          message: `你没回复：${item.text}`,
        });
        emitState(item.sessionId);
      }
    });

    const stopPause = ctx.on(ACP_PAUSE_EVENT, (payload) => {
      const record = isRecord(payload) ? payload : {};
      const members = Array.isArray(record['members']) ? record['members'] : [];
      state.memberPauses = new Map(
        members
          .filter(isRecord)
          .map((item) => [
            str(item['memberId']),
            {
              memberId: str(item['memberId']),
              startedAt: num(item['startedAt']),
              stoppedRounds: num(item['stoppedRounds']),
              blockedPrompts: num(item['blockedPrompts']),
            },
          ])
          .filter(([memberId]) => memberId !== ''),
      );
      state.allPaused = record['paused'] === true;
      emitState();
    });

    const stopAttention = ctx.on(MEMBER_ATTENTION_EVENT, (payload) => {
      const record = isRecord(payload) ? payload : {};
      const conversationId = str(record['conversationId']);
      const session = sessionFor(conversationId === '' ? record : { sessionId: conversationId });
      if (session === null) return;
      const reason = str(record['reason']);
      const title = str(record['title']);
      // 成员回话出错（不是用户点停止）：收件箱和时间线用同一句中文，不再把原始报错当新回复。
      const memberError =
        reason === 'aborted' && (title === '成员出错了' || title === '成员已退出');
      let errorNote = null;
      if (reason === 'completed' || reason === 'aborted') {
        const memberId = str(record['memberId']);
        const wasRunning = runningMembers(state, session.id).includes(memberId);
        const finished = finishMemberTurn(state, { ...record, conversationId: session.id });
        emitTimeline(session.id, finished.items);
        if (reason === 'completed') void titleAfterRound(session.id);
        if (memberError) {
          errorNote = memberErrorText({
            memberLabel: memberLabelOf(state, memberId),
            title,
            body: str(record['body']),
          });
          const line = appendMemberError(state, {
            sessionId: session.id,
            groupId: session.groupId,
            memberId,
            text: errorNote.text,
            model: errorNote.model,
          });
          // 额度用完或被限流不带 settingTarget（不叫人去模型服务），带 quota 让界面指向「用量」。
          if (errorNote.quota === true) {
            line.detail = { ...line.detail, quota: true };
          }
          emitTimeline(session.id, [line]);
        }
        // 成员号不在「在回话」里：多半是它没接上就停了（起不来、进程没了）。按会话把在回话清干净，
        // 否则这个会话会一直以为有人在回话，新发的话全排进队里，对话就卡在排队。
        if (reason === 'aborted' && !wasRunning) {
          clearRunning(session.id);
        }
        // 没有能接话的成员了，排着的下一句照常发；你点了停止（aborted 且它本来就在回话）就不自动发，
        // 排着的话留给你决定。
        const stoppedByYou = reason === 'aborted' && wasRunning;
        const modeContinued =
          acceptingMembers(session.id).length === 0 &&
          afterModeRound(session, memberId, stoppedByYou, memberError);
        if (!stoppedByYou && !modeContinued && acceptingMembers(session.id).length === 0) {
          // 侧边捎话排在队首：这一轮完了先送进去，作为下一轮开头的一句（轮次接着 lastRound 数）。
          // 它起了新一轮，用户排队的话留到再下一轮。
          if (flushRelays(session.id) === 0) {
            const next = takeQueued(state, session.id);
            if (next !== null && deliver(next.record, session.id) === '') {
              putBack(state, session.id, next);
            }
          }
        }
      }
      const kind =
        reason === 'waiting_approval' || reason === 'waiting_answer' ? 'waiting_reply' : 'running';
      const inbox = upsertInbox(state, {
        sessionId: session.id,
        memberId: str(record['memberId'], 'fake-member'),
        kind,
        reason,
        message: errorNote === null ? str(record['body']) : errorNote.text,
      });
      if (errorNote !== null) {
        // upsertInbox 白名单只收 unread/running/waiting_reply/read；出错条就地归到界面认的
        // stopped（kindOf 落进「进展」），不再当「新回复」，字和时间线是同一句中文。
        inbox.kind = 'stopped';
      }
      emitState(session.id);
    });

    const stopUsage = ctx.on(USAGE_UPDATED_EVENT, (payload) => {
      const record = isRecord(payload) ? payload : {};
      recordUsage(state, {
        day: str(record['day'], new Date().toISOString().slice(0, 10)),
        memberId: str(record['memberId'], 'fake-member'),
        sessionId: str(record['sessionId']),
        used: record['used'],
        size: record['size'],
        cost: record['cost'],
        currency: record['currency'],
        estimated: record['estimated'],
        tokenReported: record['tokenReported'],
        at: Date.now(),
      });
      emitState();
    });

    const stopSessionEnv = ctx.on(SESSION_ENV_EVENT, (payload) => {
      const record = isRecord(payload) ? payload : {};
      recordSessionEnv(state, record);
      emitState();
    });

    const stopCompaction = ctx.on(CONTEXT_COMPACTED_EVENT, (payload) => {
      const record = isRecord(payload) ? payload : {};
      recordCompaction(state, {
        id: str(record['compactionId'], 'compact-unknown'),
        sessionId: str(record['sessionId'], 'idle'),
        memberId: str(record['memberId'], 'fake-member'),
        status: str(record['status'], 'completed'),
        summary: str(record['summary']),
      });
      emitState();
    });

    const stopRenderRun = ctx.on(RENDER_RUN_STATE_EVENT, (payload) => {
      const record = isRecord(payload) ? payload : {};
      const view = isRecord(record['state']) ? record['state'] : {};
      runBars.set(str(view['sessionId'], 'idle'), {
        bars: Array.isArray(view['bars']) ? view['bars'] : [],
        steps: Array.isArray(view['steps']) ? view['steps'] : [],
      });
    });

    const stopDispatchState = ctx.on(DISPATCH_STATE_EVENT, () => {
      // 派活发来任何状态事件就说明它还在：下句话恢复发话前等恢复点。
      dispatchSeen = true;
      checkpointAbsent = false;
    });

    const stopMembers = ctx.on(MEMBER_REGISTRY_STATE_EVENT, (payload) => {
      const record = isRecord(payload) ? payload : {};
      rememberMembers(record['members']);
      emitState();
    });
    // 注册表比群服务先装好时，靠这一句要名单；后装好时它装好那一刻自己会报一次。
    ctx.emit(MEMBER_REGISTRY_COMMAND_EVENT, { op: 'list' });

    return () => {
      stopCommand?.();
      stopUpdate?.();
      stopDecision?.();
      stopPause?.();
      stopApprovalState?.();
      stopAttention?.();
      stopUsage?.();
      stopSessionEnv?.();
      stopCompaction?.();
      stopRenderRun?.();
      stopDispatchState?.();
      stopMembers?.();
    };
  }, 'groups:events');

  emitState();
  return undefined;
}
