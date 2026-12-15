/* global process */
/** M12 Marvis 插件核心：只经七操作驱动接口工作，不访问端口、不查进程、不直接碰 Marvis 界面。 */
import { join } from 'node:path';
import { MARVIS_PORT_DOWN_CODE, MARVIS_PORT_OCCUPIED_CODE } from './connection.mjs';
import { createMarvisSessionStore, deleteMarvisSessions } from './sessions.mjs';

export const MARVIS_MEMBER_ID = 'marvis';
export const MARVIS_CONFIRM_APPROVAL_TYPE = 'marvis_confirm';
export const MARVIS_AUTO_CONFIRM_SETTING = 'autoConfirm.marvis';

export const ACP_COMMAND_EVENT = 'acp/command';
export const ACP_STATE_EVENT = 'acp/state';
export const MEMBER_UPDATE_EVENT = 'member/update';
export const MEMBER_ATTENTION_EVENT = 'member/attention';
export const APPROVAL_COMMAND_EVENT = 'approvals/command';
export const APPROVAL_DECISION_EVENT = 'approvals/decision';
export const AUDIT_ENTRY_EVENT = 'audit/entry';
export const DISPATCH_NOTICE_EVENT = 'dispatch/notice';
export const PLUGIN_LOADED_EVENT = 'plugin/loaded';
export const GROUPS_SESSION_DELETED_EVENT = 'groups/session-deleted';

export const MARVIS_DRIVER_OPERATIONS = Object.freeze([
  'connect',
  'createConversation',
  'listConversations',
  'getReply',
  'stop',
  'listPendingCards',
  'clickCard',
]);

export const MARVIS_LIMIT_MESSAGE =
  'Marvis已经有 2 个对话在跑，等其中一个结束再派，或者到设置里调高上限。';

/** 本人直接在 Marvis 里点掉了卡：风这边撤回审批卡时写的原因。 */
export const MARVIS_HANDLED_IN_APP_REASON = '已在 Marvis 中处理';
/** 连着几轮没在 Marvis 里看到这张卡才撤回风这边的审批卡（一轮读空可能只是还没渲染完）。 */
export const VANISHED_ROUNDS_TO_WITHDRAW = 2;

/** 这一轮起不来时给派活发的那帧 attention 的标题：写明没启动或连不上，派活据此当场记失败、把任务放回队里。 */
const MARVIS_START_FAILED_TITLE = 'Marvis 起不来（没启动或连不上）';

/** 进程在、但调试端口没通：多半是用户已经开着没带调试端口的 Marvis，得先退干净再由风带端口打开。 */
const MARVIS_PORT_NOT_READY = /调试端口 9222 一直没有通|Marvis 打开了，但风一直连不上它/;
const MARVIS_REOPEN_HINT =
  'Marvis 多半已经开着但没带调试端口：先彻底退出 Marvis（右下角图标右键退出），再点「用风打开 Marvis」';
/** 9222 有应答但不是 Marvis：退出 Marvis 没用，得先关掉占着端口的那个程序。 */
const MARVIS_OCCUPIED_HINT =
  '9222 端口被别的程序占着：先关掉占着它的程序（常见是带调试端口开的其他浏览器或调试工具），再点「用风打开 Marvis」';

/** 起不来的原因：被占、一直不通、别的。优先看错误上的原因码，老驱动没带码时再认文案。 */
function startFailureCause(error, detail) {
  const code = isRecord(error) ? str(error['code']) : '';
  if (code === MARVIS_PORT_OCCUPIED_CODE) return 'occupied';
  if (code === MARVIS_PORT_DOWN_CODE || MARVIS_PORT_NOT_READY.test(detail)) return 'down';
  return 'other';
}

const DRIVER_METHODS = MARVIS_DRIVER_OPERATIONS;

/** Marvis 那轮没写带「状态：」行的交回正文时交回这条固定说明，不把思考段当交回。 */
const MARVIS_NO_STATUS_REPLY =
  '没写状态行：Marvis 本轮没写交回正文，这里回固定说明，不把思考段当交回。';

/** 回固定说明时带上最后一条正文的前多少个字。 */
const NO_STATUS_PREVIEW_CHARS = 2000;

/**
 * 从后往前找第一条带「状态：」行的正文；一条都没有就回固定说明，并带上最后一条正文前 2000 字。
 * Marvis 常把思考段、计划排在交回正文后面，只取最后一段会取到思考段。
 */
function pickStatusReply(texts) {
  const list = (Array.isArray(texts) ? texts : [])
    .map((item) => (typeof item === 'string' ? item.trim() : ''))
    .filter((item) => item !== '');
  for (let i = list.length - 1; i >= 0; i -= 1) {
    if (list[i].includes('状态：')) return list[i];
  }
  const last = list.length > 0 ? list[list.length - 1] : '';
  if (last === '') return MARVIS_NO_STATUS_REPLY;
  return `${MARVIS_NO_STATUS_REPLY}\n最后一条正文前 ${NO_STATUS_PREVIEW_CHARS} 字：${last.slice(0, NO_STATUS_PREVIEW_CHARS)}`;
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value, fallback = '') {
  return typeof value === 'string' && value !== '' ? value : fallback;
}

function settingValues(settings) {
  if (typeof settings === 'function') {
    try {
      settings = settings();
    } catch {
      return {};
    }
  }
  if (isRecord(settings) && isRecord(settings.values)) {
    return settings.values;
  }
  if (typeof settings?.all === 'function') {
    const view = settings.all();
    if (isRecord(view) && isRecord(view.values)) {
      return view.values;
    }
  }
  return isRecord(settings) ? settings : {};
}

function limitOf(settings) {
  const value = settingValues(settings)['concurrency.marvis'];
  return typeof value === 'number' && Number.isFinite(value) && value >= 1 ? Math.floor(value) : 2;
}

function labelOf(memberId) {
  return memberId === MARVIS_MEMBER_ID ? 'Marvis' : String(memberId ?? '');
}

function isRunning(status) {
  return /in_progress|running|generating/i.test(String(status ?? ''));
}

/** 连续几次看到没在跑才算这一轮跑完：点完确认卡、刚建好对话时会短暂没在跑。 */
const IDLE_CHECKS_TO_FINISH = 2;
/** 一次都没看到在跑（回得太快，两次轮询之间就跑完了）时，多等几次、且至少等 60 秒再算跑完。 */
const IDLE_CHECKS_WITHOUT_RUNNING = 4;
/** 从发出题目起至少等这么久，才允许把「一次都没在跑」的会话判成跑完。 */
const NO_RUNNING_MIN_WAIT_MS = 60_000;

/**
 * 记一次侧栏状态，返回这一轮跑完没有。旧版 Marvis 跑完标 completed；
 * 1.60 起跑完回到 none（侧栏 dt-params 里 status=none），而 none 也是刚建好、刚点完确认卡的样子，
 * 所以 none 要连续看到几次才算跑完。没看到过在跑时还要自发出起等够 60 秒，回得慢的不当跑完。
 * requires_action 是「有卡在等本人确认」，会话还活着：不算跑完，也不累加空闲次数。
 */
function observeDone(session, status, now = Date.now) {
  if (/complet|done|finish/i.test(String(status ?? ''))) return true;
  // requires_action（卡在等确认）跟 in_progress/running/generating 一样算没跑完，继续等。
  if (isRunning(status) || /requires_action/i.test(String(status ?? ''))) {
    session.sawRunning = true;
    session.idleChecks = 0;
    return false;
  }
  session.idleChecks = (session.idleChecks ?? 0) + 1;
  if (session.sawRunning === true) {
    return session.idleChecks >= IDLE_CHECKS_TO_FINISH;
  }
  const sentAt = typeof session.sentAt === 'number' ? session.sentAt : now();
  return (
    session.idleChecks >= IDLE_CHECKS_WITHOUT_RUNNING && now() - sentAt >= NO_RUNNING_MIN_WAIT_MS
  );
}

function defaultSleep(ms) {
  return new Promise((resolve) => globalThis.setTimeout(resolve, ms));
}

/** 卡上由 askOptionEls 认出的方案个数：驱动报了 optionCount 就用它，老驱动没报就看选项卡上的选项。 */
function cardOptionCount(card) {
  if (!isRecord(card)) return 0;
  const given = card['optionCount'];
  if (typeof given === 'number' && Number.isFinite(given)) return given;
  const options = Array.isArray(card['options']) ? card['options'] : [];
  return card['needPick'] === true ? options.length : 0;
}

/** 卡上两个及以上方案：自动确认不替你选，标成要本人选。 */
function needsHumanChoice(card) {
  if (!isRecord(card) || card['historical'] === true || card['test'] === true) return false;
  return cardOptionCount(card) > 1;
}

/** 四类要本人点头的红线：确认卡原文命中任一类就不自动点，转成审批卡等本人批准。 */
const MARVIS_RED_LINE_RULES = Object.freeze([
  {
    category: '删除文件或数据',
    pattern: /\b(?:rm|del|rmdir|rd|remove-item|format)\b|删除|清空/i,
  },
  {
    category: '安装或卸载软件',
    pattern: /\b(?:install|uninstall|winget|choco|msiexec)\b|安装|卸载/i,
  },
  {
    category: '付款或下单',
    pattern: /\b(?:checkout|pay)\b|付款|支付|购买|下单/i,
  },
  {
    category: '发邮件或发消息',
    pattern: /\bsend\s+email\b|发送邮件|发消息|群发/i,
  },
]);

/** 原文里写着已确认、已取消之类的卡早就点过了，不再当新的等确认卡处理。 */
const ANSWERED_CARD_PATTERN = /已确认|已取消|已完成|已处理|已关闭|已执行/;

/** 碰红线的通知标题：跟「要挑方案」分开，本人一眼看出这张卡是碰了红线。 */
const MARVIS_RED_LINE_TITLE = 'Marvis 有张卡碰红线，等你批准';

/** 确认卡原文：raw、text、question 三样拼起来认，任一样有也算。 */
function redLineTextOf(card) {
  if (!isRecord(card)) return '';
  return [card['raw'], card['text'], card['question']]
    .filter((item) => typeof item === 'string' && item !== '')
    .join('\n');
}

/** 卡原文属于四类红线之一时回类别名，否则回 null。英文词按整词边界认，delivery、payload 这类不算。 */
function redLineOf(card) {
  const text = redLineTextOf(card);
  if (text === '') return null;
  for (const rule of MARVIS_RED_LINE_RULES) {
    if (rule.pattern.test(text)) return rule.category;
  }
  return null;
}

/** 这张卡要不要转审批卡：历史卡、测试卡和已经点过的卡照旧不算。 */
function redLineCandidate(card) {
  if (!isRecord(card) || card['historical'] === true || card['test'] === true) return false;
  if (ANSWERED_CARD_PATTERN.test(redLineTextOf(card))) return false;
  return redLineOf(card) !== null;
}

/** 碰红线的审批通知正文：第一行写类别，再贴卡片原文，最后说清批不批各自怎么走。 */
function redLineBody(card, category) {
  const text = redLineTextOf(card);
  return [
    `碰红线：${category}`,
    text === '' ? '（卡片没有原文）' : text,
    '批准后才点，拒绝就不点。',
  ].join('\n');
}

/** 要本人选的通知正文：卡上的问题加全部选项原文，再说去哪挑。 */
function humanChoiceBody(card, options) {
  const record = isRecord(card) ? card : {};
  const question = str(
    record['question'],
    str(record['raw'], str(record['text'], '这张卡要挑方案')),
  );
  const list = (Array.isArray(options) ? options : [])
    .map((option) => String(option))
    .filter(Boolean);
  return [
    question,
    ...list.map((option, index) => `${index + 1}. ${option}`),
    '不替你选，到 Marvis 界面自己挑一个。',
  ].join('\n');
}

/** M7 审批卡带齐五样，同时把 Marvis 卡片原文和选项原样写进命令与理由。 */
export function buildApprovalCard({ sessionId, taskId, card }) {
  const record = isRecord(card) ? card : {};
  const raw = str(record['raw'], str(record['text'], '（卡片没有原文）'));
  const options = Array.isArray(record['options'])
    ? record['options'].map((option) => String(option)).filter(Boolean)
    : [];
  const cardId = str(record['cardId'], str(record['eid'], 'ask-1'));
  const optionText = options.length
    ? `\n选项：${options.map((option, index) => `${index + 1}. ${option}`).join('；')}`
    : '';
  // 碰红线的卡在审批卡上也写明类别，本人在待批准里一眼看出为什么没自动点。
  const redLine = redLineOf(record);
  const redLineLabel = redLine === null ? '' : `碰红线：${redLine}\n`;
  return {
    id: `marvis-card-${sessionId}-${cardId}`,
    taskId: str(taskId, sessionId),
    approvalId: `marvis-approval-${sessionId}-${cardId}`,
    source: 'member',
    type: MARVIS_CONFIRM_APPROVAL_TYPE,
    category: 'marvis',
    status: 'pending',
    command: `${redLineLabel}Marvis 确认卡片：${raw}${optionText}`,
    paths: [],
    workCopy: sessionId,
    reversible: true,
    why:
      redLine === null
        ? `Marvis 有一张等确认的卡片：${raw}`
        : `Marvis 有一张碰红线（${redLine}）的卡片：${raw}`,
    ifNot: '不点这张卡，Marvis 会一直等在界面上',
    alternative: '到 Marvis 界面自己点确认或取消',
    sessionSkipAvailable: false,
    cardId,
    cardText: raw,
    options,
  };
}

export function marvisMemberDefinition() {
  return {
    label: 'Marvis',
    driver: 'marvis',
    launch: () => null,
    // 会话由本插件自己拉起、不发进程：派活要等本插件回话确认收到题目，没起来就当场退回。
    startAck: true,
  };
}

export function registerMarvisMember(registry) {
  if (registry === undefined || registry === null || typeof registry.register !== 'function') {
    throw new Error('没有可用的成员注册表，Marvis 不能登记');
  }
  const unregister = registry.register(MARVIS_MEMBER_ID, marvisMemberDefinition());
  // 交回撤销函数：插件关掉时撤下这次登记；老注册表的 register 不交回函数时给个空操作。
  return typeof unregister === 'function' ? unregister : () => false;
}

function defaultMarvisDataDir() {
  const root =
    typeof process === 'object' && process !== null && typeof process.env === 'object'
      ? process.env['FENG_DATA_DIR']
      : '';
  return typeof root === 'string' && root.trim() !== ''
    ? join(root.trim(), 'plugins', 'member-marvis')
    : '';
}

function parseGroupsSessionDeletedEvent(value) {
  if (!isRecord(value) || value['type'] !== GROUPS_SESSION_DELETED_EVENT) return null;
  const sessionId = str(value['sessionId']);
  const memberIds = Array.isArray(value['memberIds'])
    ? value['memberIds'].filter((id) => typeof id === 'string')
    : [];
  if (sessionId === '') return null;
  return { sessionId, memberIds };
}

export function createMarvisService(options = {}) {
  const driver = options.driver;
  if (driver === undefined || DRIVER_METHODS.some((name) => typeof driver?.[name] !== 'function')) {
    throw new Error(`Marvis 驱动必须实现七个操作：${DRIVER_METHODS.join('、')}`);
  }
  const emit = typeof options.emit === 'function' ? options.emit : () => undefined;
  const settings = options.settings;
  const sleep = typeof options.sleep === 'function' ? options.sleep : defaultSleep;
  const now = typeof options.now === 'function' ? options.now : () => Date.now();
  const pollMs = typeof options.pollMs === 'number' ? options.pollMs : 10;
  const pollAttempts = typeof options.pollAttempts === 'number' ? options.pollAttempts : 30;
  const autoConfirmMs = typeof options.autoConfirmMs === 'number' ? options.autoConfirmMs : 600;
  const maxAutoRetries = typeof options.maxAutoRetries === 'number' ? options.maxAutoRetries : 3;
  const maxConnectRetries =
    typeof options.maxConnectRetries === 'number' ? options.maxConnectRetries : 3;
  const ONLINE_HOLDER = 'marvis-online';
  const onlineProbe = typeof options.onlineProbe === 'function' ? options.onlineProbe : null;
  const ctx = isRecord(options.ctx) ? options.ctx : {};
  const resources = isRecord(options.resources) ? options.resources : {};
  const stops = [];
  const dataDir =
    typeof options.dataDir === 'string' && options.dataDir !== ''
      ? options.dataDir
      : typeof resources.dataDir === 'string' && resources.dataDir !== ''
        ? resources.dataDir
        : defaultMarvisDataDir();
  const sessionStore =
    options.sessionStore ?? createMarvisSessionStore(dataDir, (allow) => ctx.fs({ allow }));

  async function forgetGroupSession(sessionId) {
    const ids = await sessionStore.idsFor(sessionId);
    if (ids.length === 0) return [];
    const results = await deleteMarvisSessions(
      ids.map((conversationId) => ({ conversationId })),
      { driver, store: sessionStore },
    );
    if (results.every((item) => item.ok)) await sessionStore.forgetSession(sessionId);
    return results;
  }

  if (typeof ctx.on === 'function') {
    stops.push(
      ctx.on(GROUPS_SESSION_DELETED_EVENT, (payload) => {
        const deleted = parseGroupsSessionDeletedEvent(payload);
        if (deleted === null) return undefined;
        if (deleted.memberIds.length > 0 && !deleted.memberIds.includes(MARVIS_MEMBER_ID)) {
          return undefined;
        }
        return forgetGroupSession(deleted.sessionId);
      }),
    );
  }

  const sessionService = {
    deleteSessions: (items) => deleteMarvisSessions(items, { driver, store: sessionStore }),
  };
  const stopProvide =
    typeof options.provide === 'function'
      ? options.provide('service', sessionService)
      : typeof resources.provide === 'function'
        ? resources.provide('service', sessionService)
        : null;
  if (typeof stopProvide === 'function') stops.push(stopProvide);

  const sessions = new Map();
  const approvals = new Map();
  const decidingApprovals = new Set();
  /**
   * 审批卡连续几轮没在 Marvis 里看到：消息列表还没渲染完、切到别的对话时会读出 0 张，
   * 一轮没看到就撤，下一轮卡又冒出来会被重开、再提醒本人一次。连着两轮都没看到才算真没了。
   */
  const vanishedRounds = new Map();
  const autoRetries = new Map();
  // 自动确认点成功的卡：同一张卡还在待确认列表里就不再点，卡从列表消失才清。
  const autoClicked = new Set();
  // 点不上到上限的卡：同一张卡只提醒本人一次，卡从列表消失才清。
  const autoClickFailedNotified = new Set();
  // 要本人选的多选项卡：同一张卡只通知一次。
  const humanNotified = new Set();
  let connected = false;
  let paused = false;
  let disposed = false;
  let autoTimer = null;
  let autoRunning = null;
  let connectFailures = 0;
  let autoHalted = false;
  // 自动确认按需开启：键是会话编号、值是引用次数。派给 Marvis 的活，或调试端口能连上的 Marvis（marvis-online），
  // 都各占一个持有者；最后一个持有者放开时立刻停掉定时器和小标。
  const autoConfirmHolders = new Map();

  function autoConfirmEnabled() {
    const values = settingValues(settings);
    return values[MARVIS_AUTO_CONFIRM_SETTING] !== false;
  }

  function eligibleAutoCard(card) {
    if (!isRecord(card) || card['historical'] === true || card['test'] === true) {
      return false;
    }
    // 两个及以上方案不替你选，自动确认碰都不碰。
    if (needsHumanChoice(card)) {
      return false;
    }
    if (card['disabled'] === true && card['needSelect'] !== true && card['needPick'] !== true) {
      return false;
    }
    // 碰红线的卡（删东西、装卸软件、花钱、替人发消息）不自动点，转审批卡等本人批准。
    if (redLineCandidate(card)) {
      return false;
    }
    if (ANSWERED_CARD_PATTERN.test(str(card['raw'], str(card['text'])))) {
      return false;
    }
    return str(card['cardId'], str(card['fingerprint'])) !== '';
  }

  /** 轮询到的卡分两拨：要本人挑方案的、碰红线的都不自动点，只转审批卡；剩下的才照旧自动确认。 */
  function splitHumanCards(cards) {
    const list = Array.isArray(cards) ? cards : [];
    const human = list.filter((card) => needsHumanChoice(card) || redLineCandidate(card));
    return { human, pending: list.filter(eligibleAutoCard) };
  }

  function cardKey(sessionId, card) {
    return sessionId + '|' + str(card['fingerprint'], str(card['cardId']));
  }

  function hasAutoSessions() {
    return [...sessions.values()].some(
      (session) => session.status === 'running' && session.conversationId !== '',
    );
  }

  function clearAutoTimer() {
    if (autoTimer !== null) {
      globalThis.clearTimeout(autoTimer);
      autoTimer = null;
    }
  }

  function scheduleAutoConfirm() {
    if (disposed || paused || autoHalted || autoTimer !== null || autoConfirmHolders.size === 0) {
      return;
    }
    if (!hasAutoSessions()) {
      // Marvis 在线但手上没派活：只留查看定时器，自己开的对话照常点。
      scheduleWatch();
      return;
    }
    autoTimer = globalThis.setTimeout(
      () => {
        autoTimer = null;
        void runAutoConfirm();
      },
      Math.max(0, autoConfirmMs),
    );
    autoTimer.unref?.();
  }

  /** 一件活开始：第一件活把自动确认和定时查看一起开起来。 */
  function acquireAutoConfirm(sessionId) {
    const held = autoConfirmHolders.get(sessionId) ?? 0;
    autoConfirmHolders.set(sessionId, held + 1);
    if (held > 0) return;
    scheduleAutoConfirm();
    scheduleWatch();
  }

  /** 一件活结束：最后一件结束时立刻停掉，不等下一轮。 */
  async function releaseAutoConfirm(sessionId) {
    const held = autoConfirmHolders.get(sessionId) ?? 0;
    if (held === 0) return;
    if (held > 1) {
      autoConfirmHolders.set(sessionId, held - 1);
      return;
    }
    autoConfirmHolders.delete(sessionId);
    if (autoConfirmHolders.size > 0) return;
    await stopAutoConfirmNow();
  }

  /** Marvis 在线也是一个持有者：上线开自动确认，离线释放；设置关了就不占。 */
  async function setMarvisOnline(online) {
    if (disposed) return;
    if (online !== true || !autoConfirmEnabled()) {
      await releaseAutoConfirm(ONLINE_HOLDER);
      return;
    }
    if ((autoConfirmHolders.get(ONLINE_HOLDER) ?? 0) > 0) return;
    acquireAutoConfirm(ONLINE_HOLDER);
  }

  /** 探测函数交给宿主：探测失败按离线处理，不让定时器留在空转。 */
  async function refreshMarvisOnline() {
    if (typeof onlineProbe !== 'function') return;
    let online;
    try {
      online = (await onlineProbe()) === true;
    } catch {
      online = false;
    }
    await setMarvisOnline(online);
  }

  /** 空闲了：清掉两个定时器，等手上这一轮收尾，再收掉 Marvis 上的小标和本轮记录。 */
  async function stopAutoConfirmNow() {
    clearAutoTimer();
    clearWatchTimer();
    if (watchRunning !== null) {
      await watchRunning.catch(() => undefined);
    }
    if (canWatch && badgeOn === true) {
      await setBadge(false).catch(() => undefined);
    }
    autoRetries.clear();
    autoClicked.clear();
    autoClickFailedNotified.clear();
    humanNotified.clear();
  }

  function autoApprovalBeingDecided(session, card) {
    const cardId = str(card['cardId'], str(card['fingerprint']));
    return [...approvals.values()].some(
      (pending) =>
        decidingApprovals.has(str(pending['approvalId'])) &&
        pending.sessionId === session.id &&
        (pending.cardId === cardId ||
          str(pending.card?.['fingerprint']) === str(card['fingerprint'])),
    );
  }

  async function withdrawAutoApproval(session, card) {
    const cardId = str(card['cardId'], str(card['fingerprint']));
    for (const [approvalId, pending] of [...approvals]) {
      if (
        !decidingApprovals.has(approvalId) &&
        pending.sessionId === session.id &&
        (pending.cardId === cardId ||
          str(pending.card?.['fingerprint']) === str(card['fingerprint']))
      ) {
        approvals.delete(approvalId);
        emit(APPROVAL_COMMAND_EVENT, {
          op: 'withdraw',
          sessionId: session.id,
          approvalId,
          reason: '自动确认已处理',
          actor: 'member-marvis',
        });
      }
    }
  }

  /**
   * 已入队的审批卡在 Marvis 的待确认列表里连着两轮都没了：多半是本人直接在 Marvis 里点掉了。
   * 把风这边的审批卡一并撤回、注明已在 Marvis 中处理，免得待批准里留一张点了也没用的卡。
   * 正在定的那张不动：点卡那一轮会自己收尾。
   */
  function withdrawVanishedApprovals(sessionId, cards) {
    const list = Array.isArray(cards) ? cards.filter(isRecord) : [];
    // 编号照 buildApprovalCard 的取法（cardId，没有就 eid），再加上 fingerprint，三样对上一样就算还在。
    const listedIds = new Set(
      list.flatMap((card) => [
        str(card['cardId'], str(card['eid'], 'ask-1')),
        str(card['cardId'], str(card['fingerprint'])),
      ]),
    );
    const listedPrints = new Set(list.map((card) => str(card['fingerprint'])).filter(Boolean));
    let withdrawn = 0;
    for (const [approvalId, pending] of [...approvals]) {
      if (pending.sessionId !== sessionId || decidingApprovals.has(approvalId)) continue;
      const fingerprint = str(pending.card?.['fingerprint']);
      if (listedIds.has(pending.cardId) || (fingerprint !== '' && listedPrints.has(fingerprint))) {
        vanishedRounds.delete(approvalId);
        continue;
      }
      const rounds = (vanishedRounds.get(approvalId) ?? 0) + 1;
      if (rounds < VANISHED_ROUNDS_TO_WITHDRAW) {
        vanishedRounds.set(approvalId, rounds);
        continue;
      }
      vanishedRounds.delete(approvalId);
      approvals.delete(approvalId);
      // 卡真没了：要本人选的那条通知记号一并清掉，同一张卡以后再冒出来还能叫一次。
      humanNotified.delete(sessionId + '|' + pending.cardId);
      emit(APPROVAL_COMMAND_EVENT, {
        op: 'withdraw',
        sessionId,
        approvalId,
        reason: MARVIS_HANDLED_IN_APP_REASON,
        actor: 'member-marvis',
      });
      withdrawn += 1;
    }
    return withdrawn;
  }

  function runAutoConfirm() {
    if (autoRunning !== null) {
      return autoRunning;
    }
    autoRunning = Promise.resolve().then(async () => {
      try {
        // 一件在跑的活都没有就什么都不做：空闲时连连接都不碰。
        if (disposed || paused || autoHalted || !autoConfirmEnabled() || !hasAutoSessions()) {
          return;
        }
        try {
          if (!connected) {
            await ensureConnected();
          }
          connectFailures = 0;
        } catch {
          connectFailures += 1;
          if (connectFailures >= maxConnectRetries) {
            autoHalted = true;
            clearAutoTimer();
            emit(DISPATCH_NOTICE_EVENT, {
              type: DISPATCH_NOTICE_EVENT,
              pluginId: 'member-marvis',
              kind: 'marvis_problem',
              message: `Marvis 自动确认连接失败 ${connectFailures} 次，已停止本轮自动确认；恢复连接后可重新派活。`,
              at: Date.now(),
            });
          }
          return;
        }
        for (const session of [...sessions.values()]) {
          if (
            disposed ||
            paused ||
            !autoConfirmEnabled() ||
            session.status !== 'running' ||
            // 正在 prompt() 里等回答的会话归 prompt 收口：查看循环判完也不许替它发 closed，
            // 不然会抢在回答送达之前收口，派活把这一件记成「会话进程退出」转失联。
            session.prompting === true ||
            session.conversationId === ''
          ) {
            continue;
          }
          let cards;
          try {
            cards = await driver.listPendingCards(session.conversationId, { keepActive: true });
          } catch {
            connected = false;
            connectFailures += 1;
            if (connectFailures >= maxConnectRetries) {
              autoHalted = true;
              clearAutoTimer();
              emit(DISPATCH_NOTICE_EVENT, {
                type: DISPATCH_NOTICE_EVENT,
                pluginId: 'member-marvis',
                kind: 'marvis_problem',
                message: `Marvis 自动确认重连失败 ${connectFailures} 次，已停止本轮自动确认。`,
                at: Date.now(),
              });
            }
            continue;
          }
          connectFailures = 0;
          // 风这边还挂着、Marvis 里已经没了的审批卡：本人在 Marvis 里处理过了，撤回。
          withdrawVanishedApprovals(session.id, cards);
          // 要本人选的卡、碰红线的卡先挑出来：一张都不点，只通知一次；剩下的才照旧自动确认。
          const { human, pending } = splitHumanCards(cards);
          const seen = new Set();
          let unresolved = false;
          if (human.length > 0) {
            unresolved = true;
            await notifyHumanChoice(session, human);
          }
          for (const card of pending) {
            if (disposed || paused || !autoConfirmEnabled()) {
              break;
            }
            if (autoApprovalBeingDecided(session, card)) {
              unresolved = true;
              continue;
            }
            const key = cardKey(session.id, card);
            seen.add(key);
            // 点成功过的卡还在列表里就不再点：驱动没把它划掉时，同一张卡不能反复确认。
            if (autoClicked.has(key)) {
              unresolved = true;
              continue;
            }
            if ((autoRetries.get(key) ?? 0) >= maxAutoRetries) {
              unresolved = true;
              continue;
            }
            autoRetries.set(key, (autoRetries.get(key) ?? 0) + 1);
            try {
              await driver.clickCard(
                session.conversationId,
                str(card['cardId'], str(card['fingerprint'])),
                'confirm',
              );
              autoRetries.delete(key);
              autoClicked.add(key);
              session.idleChecks = 0;
              await withdrawAutoApproval(session, card);
              emit(AUDIT_ENTRY_EVENT, {
                type: AUDIT_ENTRY_EVENT,
                pluginId: 'member-marvis',
                taskId: session.taskId,
                approvalId: '',
                kind: 'approval',
                actor: 'member-marvis',
                payload: {
                  choice: 'confirm',
                  automatic: true,
                  cardId: str(card['cardId'], str(card['fingerprint'])),
                  cardText: str(card['raw'], str(card['text'])),
                  sessionId: session.id,
                },
                at: Date.now(),
              });
            } catch {
              // 单卡达到上限后跳过；连接级失败由下一轮列表探测并受独立上限约束。
              unresolved = true;
              if (
                (autoRetries.get(key) ?? 0) >= maxAutoRetries &&
                !autoClickFailedNotified.has(key)
              ) {
                autoClickFailedNotified.add(key);
                const cardId = str(card['cardId'], str(card['fingerprint']));
                emit(DISPATCH_NOTICE_EVENT, {
                  type: DISPATCH_NOTICE_EVENT,
                  pluginId: 'member-marvis',
                  kind: 'marvis_problem',
                  message: `Marvis 有张卡（${cardId}）自动点不上，风不再替你点；请本人到 Marvis 里处理这张卡。`,
                  at: Date.now(),
                });
              }
            }
          }
          // 卡还在待确认列表里就留着记录；从列表消失才清，免得下次又被当成新卡点一遍。
          const listedKeys = new Set(cards.map((item) => cardKey(session.id, item)));
          for (const key of [...autoRetries.keys()]) {
            if (key.startsWith(session.id + '|') && !seen.has(key)) {
              autoRetries.delete(key);
            }
          }
          for (const key of [...autoClicked.keys()]) {
            if (key.startsWith(session.id + '|') && !listedKeys.has(key)) autoClicked.delete(key);
          }
          for (const key of [...autoClickFailedNotified.keys()]) {
            if (key.startsWith(session.id + '|') && !listedKeys.has(key)) {
              autoClickFailedNotified.delete(key);
            }
          }
          if (
            !unresolved &&
            pending.length === 0 &&
            [...approvals.values()].every((item) => item.sessionId !== session.id)
          ) {
            try {
              const rows = await driver.listConversations(session.conversationId);
              const row = Array.isArray(rows)
                ? rows.find(
                    (item) => isRecord(item) && str(item['sessionId']) === session.conversationId,
                  )
                : undefined;
              if (row !== undefined && observeDone(session, row['status'], now)) {
                session.status = 'closed';
                sessions.delete(session.id);
                emitState(session.id, 'closed', session, '自动确认查看循环判完，会话收口');
                await releaseAutoConfirm(session.id);
              }
            } catch {
              connected = false;
            }
          }
        }
      } finally {
        autoRunning = null;
        scheduleAutoConfirm();
      }
    });
    return autoRunning;
  }

  async function ensureConnected() {
    if (connected) {
      return { action: 'reuse', launched: false };
    }
    const result = await driver.connect({ onWaiting: emitPortWaiting });
    connected = true;
    return result;
  }

  /** 驱动开始等调试端口：发一条中间提示，让人知道在等、不是卡死。 */
  function emitPortWaiting(notice) {
    const message = str(isRecord(notice) ? notice['message'] : '', '正在等 Marvis 调试端口');
    emit(DISPATCH_NOTICE_EVENT, {
      type: DISPATCH_NOTICE_EVENT,
      pluginId: 'member-marvis',
      kind: 'marvis_opened',
      message,
      at: Date.now(),
    });
  }

  function emitState(sessionId, status, session, reason) {
    emit(ACP_STATE_EVENT, {
      type: ACP_STATE_EVENT,
      pluginId: 'member-marvis',
      memberId: MARVIS_MEMBER_ID,
      sessionId,
      status,
      state: {
        sessionId,
        round: Number(session?.round ?? 0),
        // 对话编号：派活看它在不在，确认题目真的投进 Marvis 了。
        conversationId: str(session?.conversationId),
        conversation: Array.isArray(session?.conversation)
          ? session.conversation.map((turn) => ({ ...turn }))
          : [],
        // 收口原因：没有进程可查的会话，派活只能靠这一句写清「会话进程退出」为什么。
        ...(str(reason) === '' ? {} : { reason: str(reason) }),
      },
    });
  }

  function emitAttention(session, reason, title, body, lastReply = '') {
    emit(MEMBER_ATTENTION_EVENT, {
      type: MEMBER_ATTENTION_EVENT,
      pluginId: 'member-marvis',
      memberId: MARVIS_MEMBER_ID,
      sessionId: session.id,
      round: session.round,
      reason,
      title,
      body,
      // 正文固定是状态行；成员这一轮真正说的话单独带上，任务中心交回正文照它取，别只剩「第 N 轮完成」。
      ...(str(lastReply) === '' ? {} : { lastReply: str(lastReply) }),
      taskComplete: reason === 'completed',
    });
  }

  /**
   * 这一轮起不来（Marvis 没启动、连不上、题目投不进去）：给派活发一帧 aborted 的 attention。
   * 派活收到就当场记失败、把任务中心那件放回队里，不把任务挂在「在做」里等看门狗。
   */
  function emitStartFailure(payload, error) {
    const sessionId = str(payload?.sessionId);
    if (sessionId === '') return;
    const detail = error instanceof Error ? error.message : String(error ?? '');
    // 端口没通时原样报错只会让人干等；按原因补一句怎么办：被别的程序占着要先关它，一直不通要退干净再重开。
    const cause = startFailureCause(error, detail);
    const hint =
      cause === 'occupied' ? MARVIS_OCCUPIED_HINT : cause === 'down' ? MARVIS_REOPEN_HINT : '';
    const body =
      hint === ''
        ? detail
        : `${detail}
${hint}`;
    emit(MEMBER_ATTENTION_EVENT, {
      type: MEMBER_ATTENTION_EVENT,
      pluginId: 'member-marvis',
      memberId: MARVIS_MEMBER_ID,
      sessionId,
      round: 0,
      reason: 'aborted',
      title: MARVIS_START_FAILED_TITLE,
      body: body === '' ? '没拿到原因' : body,
      taskComplete: false,
    });
    if (hint !== '') {
      emit(DISPATCH_NOTICE_EVENT, {
        type: DISPATCH_NOTICE_EVENT,
        pluginId: 'member-marvis',
        kind: 'marvis_problem',
        message: hint,
        at: Date.now(),
      });
    }
  }

  /** 要本人选的卡按「会话加卡片编号」去重，同一张卡轮询多少轮都只叫一次。 */
  async function notifyHumanChoice(session, cards) {
    const fresh = [];
    for (const card of cards) {
      const key = session.id + '|' + str(card['cardId'], str(card['fingerprint']));
      if (humanNotified.has(key)) continue;
      humanNotified.add(key);
      fresh.push(card);
    }
    if (fresh.length === 0) return [];
    // 审批队列里也留一张：卡片原文和方案清单都在审批卡上，谁都不会替你选。
    const built = await enqueueCards(session, fresh);
    for (const card of fresh) {
      // 碰红线的卡：正文第一行写明类别，再贴卡片原文，批不批由本人定。
      const redLine = redLineOf(card);
      if (redLine !== null) {
        emitAttention(session, 'waiting_answer', MARVIS_RED_LINE_TITLE, redLineBody(card, redLine));
        continue;
      }
      const options = Array.isArray(card['options']) ? card['options'] : [];
      emitAttention(
        session,
        'waiting_answer',
        'Marvis 有张卡要挑方案',
        humanChoiceBody(card, options),
      );
    }
    return built;
  }

  function activeCount() {
    let count = 0;
    for (const session of sessions.values()) {
      if (session.status !== 'closed') {
        count += 1;
      }
    }
    return count;
  }

  async function start(payload) {
    autoHalted = false;
    connectFailures = 0;
    const sessionId = str(payload?.sessionId, `marvis-${Date.now()}`);
    const existing = sessions.get(sessionId);
    if (existing !== undefined && existing.status !== 'closed') {
      emitState(sessionId, 'running', existing);
      return existing;
    }
    const given = payload?.limit;
    const limit = Number.isInteger(given) && given > 0 ? given : limitOf(settings);
    if (activeCount() >= limit) {
      const message = `Marvis已经有 ${limit} 个对话在跑，等其中一个结束再派，或者到设置里调高上限。`;
      emit(DISPATCH_NOTICE_EVENT, {
        type: DISPATCH_NOTICE_EVENT,
        pluginId: 'member-marvis',
        kind: 'concurrency',
        message,
        at: Date.now(),
      });
      emitStartFailure(payload, new Error(message));
      throw new Error(message);
    }
    try {
      await ensureConnected();
    } catch (error) {
      // 没启动、连不上：当场告诉派活，别让这件活挂在「在做」里干等。
      emitStartFailure(payload, error);
      throw error;
    }
    const session = {
      id: sessionId,
      conversationId: '',
      status: 'running',
      round: 0,
      conversation: [],
      taskId: str(payload?.taskId, sessionId),
    };
    sessions.set(sessionId, session);
    emitState(sessionId, 'running', session);
    // 有活了才把自动确认开起来；最后一件活结束会自己停。
    acquireAutoConfirm(sessionId);
    return session;
  }

  /**
   * 卡片转成审批卡入队。同一编号的卡已经在队里就不再发 enqueue：
   * 不重复记审计、不重复提醒，仍把已有的那张算进返回值，免得会话被误判成没卡可等而收口。
   */
  async function enqueueCards(session, cards) {
    const result = [];
    for (const card of cards) {
      const built = buildApprovalCard({ sessionId: session.id, taskId: session.taskId, card });
      const queued = approvals.get(built.approvalId);
      if (queued !== undefined) {
        result.push(queued.built ?? built);
        continue;
      }
      approvals.set(built.approvalId, {
        approvalId: built.approvalId,
        sessionId: session.id,
        conversationId: session.conversationId,
        card,
        cardId: built.cardId,
        built,
      });
      emit(APPROVAL_COMMAND_EVENT, {
        op: 'enqueue',
        sessionId: session.id,
        card: built,
      });
      result.push(built);
    }
    return result;
  }

  async function waitDone(session) {
    // 和自动确认查看循环各用各的空闲计数：查看循环看到的状态不能替 prompt 判完，反过来也不行。
    const waiting = { sawRunning: false, idleChecks: 0, sentAt: session.sentAt };
    for (let i = 0; i < pollAttempts; i += 1) {
      const list = await driver.listConversations(session.conversationId);
      const row = Array.isArray(list)
        ? list.find((item) => isRecord(item) && str(item['sessionId']) === session.conversationId)
        : undefined;
      if (row !== undefined && observeDone(waiting, row['status'], now)) {
        return true;
      }
      await sleep(pollMs);
    }
    return false;
  }

  /**
   * 这一轮 Marvis 说过的正文：真驱动给最后一张卡片里的全部正文，别的驱动只给最后一条。
   * listReplyBodies 只是读取用的辅助口子，不在七操作里；没有它就退回 getReply 那一条。
   */
  async function replyBodies(session, lastReply) {
    let bodies = [];
    if (typeof driver.listReplyBodies === 'function') {
      try {
        const list = await driver.listReplyBodies(session.conversationId);
        if (Array.isArray(list)) {
          bodies = list.filter((item) => typeof item === 'string' && item.trim() !== '');
        }
      } catch {
        bodies = [];
      }
    }
    return bodies.length > 0 ? bodies : [lastReply];
  }

  async function prompt(payload) {
    const sessionId = str(payload?.sessionId, `marvis-${Date.now()}`);
    let session = sessions.get(sessionId);
    if (session === undefined || session.status === 'closed') {
      session = await start({ ...payload, sessionId });
    }
    // 等回答期间给会话打记号：自动确认查看循环看到它就跳过，收口归这一轮 prompt，不抢在回答送达前发 closed。
    session.prompting = true;
    try {
      const text = str(payload?.text);
      await ensureConnected();
      session.taskId = str(payload?.taskId, session.taskId);
      if (session.conversationId === '') {
        const created = await driver.createConversation(text);
        session.conversationId = str(created?.sessionId);
        if (session.conversationId !== '') {
          await sessionStore.add(session.id, session.conversationId);
        }
        if (session.conversationId === '') {
          throw new Error('Marvis 新建对话后没有拿到对话编号');
        }
      }
      // 题目已经交到 Marvis 手上：记下发出时刻，发一帧带对话编号的在跑帧，派活据此确认这一件真开始了。
      session.sentAt = now();
      emitState(session.id, 'running', session);
      session.round += 1;
      session.sawRunning = false;
      session.conversation.push({ role: 'user', text });
      scheduleAutoConfirm();
      await waitDone(session);
      const lastReply = await driver.getReply(session.conversationId);
      const bodies = await replyBodies(session, lastReply);
      // 交回只从这一轮的正文里取：同一会话上一轮的状态行不能顶这一轮，没写就照实回固定说明。
      const handback = pickStatusReply(bodies);
      session.conversation.push({ role: 'agent', text: lastReply });
      emit(MEMBER_UPDATE_EVENT, {
        type: MEMBER_UPDATE_EVENT,
        pluginId: 'member-marvis',
        memberId: MARVIS_MEMBER_ID,
        sessionId: session.id,
        round: session.round,
        kind: 'message',
        text: handback,
        rawText: lastReply,
      });
      emitAttention(
        session,
        'completed',
        'Marvis 已完成',
        `第 ${session.round} 轮完成。`,
        lastReply,
      );
      const cards = await driver.listPendingCards(session.conversationId);
      const approvalCards = await enqueueCards(session, Array.isArray(cards) ? cards : []);
      emitState(session.id, 'running', session);
      if (approvalCards.length === 0) {
        await close({ sessionId: session.id }, '这一轮跑完，回答已交回');
      }
      scheduleAutoConfirm();
      return { sessionId: session.id, reply: lastReply, handback, approvalCards };
    } catch (error) {
      // 这一轮出错（Marvis 没开、连不上、题目投不进去、取不到回答）：先给派活发一帧 aborted，
      // 派活当场记失败、把任务放回队里；再跟 close 一样收口，不把会话留在 running 一直占名额。
      emitStartFailure(payload, error);
      await closeOut(
        session.id,
        '这一轮出错收口：' + (error instanceof Error ? error.message : String(error ?? '')),
      );
      throw error;
    } finally {
      // 回答已交回或这一轮出错：记号清掉，查看循环重新接手这个会话。
      session.prompting = false;
    }
  }

  async function cancel(payload) {
    const session = sessions.get(str(payload?.sessionId));
    if (session !== undefined) {
      await driver.stop(session.conversationId);
      emitAttention(session, 'aborted', 'Marvis 已停止', '本轮已请求停止。');
      // 停掉这一轮就照收口办：会话置 closed、清掉自动确认重试，挂着等批的卡一并撤回，不留悬着的审批。
      await closeOut(session.id, '本人停掉了这一轮');
    }
    return { stopped: session !== undefined };
  }

  /**
   * 收口一条会话：置 closed、从在跑表删掉、清掉自动确认重试和审批残留，再给派活发一帧 closed。
   * close 和 prompt 出错共用，免得出错那一轮把会话留在 running 一直占名额。
   */
  async function closeOut(sessionId, reason = '会话收口') {
    const session = sessions.get(sessionId);
    if (session === undefined) {
      return false;
    }
    session.status = 'closed';
    sessions.delete(sessionId);
    for (const key of [...autoRetries.keys()]) {
      if (key.startsWith(sessionId + '|')) autoRetries.delete(key);
    }
    for (const key of [...autoClicked.keys()]) {
      if (key.startsWith(sessionId + '|')) autoClicked.delete(key);
    }
    for (const key of [...autoClickFailedNotified.keys()]) {
      if (key.startsWith(sessionId + '|')) autoClickFailedNotified.delete(key);
    }
    await releaseAutoConfirm(sessionId);
    for (const [approvalId, pending] of [...approvals]) {
      if (pending.sessionId === sessionId) {
        approvals.delete(approvalId);
        // 条目删了也要通知审批队列把卡撤掉，不然队列里留一张没人能定的卡。
        emit(APPROVAL_COMMAND_EVENT, {
          op: 'withdraw',
          sessionId,
          approvalId,
          reason: '会话已收口',
          actor: 'member-marvis',
        });
      }
    }
    emitState(sessionId, 'closed', session, reason);
    return true;
  }

  async function close(payload, reason = '会话收口') {
    const closed = await closeOut(str(payload?.sessionId), reason);
    return { closed };
  }

  async function handleAcpCommand(payload) {
    const record = isRecord(payload) ? payload : {};
    if (str(record['memberId'], MARVIS_MEMBER_ID) !== MARVIS_MEMBER_ID) {
      return { ignored: true };
    }
    const op = str(record['op']);
    if (op === 'start') {
      await start(record);
      return { op, ok: true };
    }
    if (op === 'prompt') {
      return { op, ...(await prompt(record)) };
    }
    if (op === 'cancel') {
      return { op, ...(await cancel(record)) };
    }
    if (op === 'close') {
      return { op, ...(await close(record)) };
    }
    if (op === 'pause-member' || op === 'pause-all') {
      paused = true;
      clearAutoTimer();
      clearWatchTimer();
      return { op, ok: true };
    }
    if (op === 'resume-member' || op === 'resume-all') {
      paused = false;
      autoHalted = false;
      connectFailures = 0;
      // 恢复时只在还有活在跑才重新开起来。
      scheduleAutoConfirm();
      scheduleWatch();
      return { op, ok: true };
    }
    if (op === 'ping') {
      emitState('idle', 'idle');
      return { op, ok: true };
    }
    if (op === 'probe-alive') {
      // 派活问「这些对话还在吗」：自己手上还开着的照原样回一次状态帧，
      // 没有的不出声，派活那边等不到回话就按失联收口（Marvis 的对话没有进程可供它验）。
      const wanted = Array.isArray(record['sessionIds'])
        ? record['sessionIds'].filter((item) => typeof item === 'string' && item !== '')
        : [];
      for (const session of sessions.values()) {
        if (session.status === 'closed') continue;
        if (wanted.length > 0 && !wanted.includes(session.id)) continue;
        emitState(session.id, 'running', session);
      }
      return { op, ok: true };
    }
    return { ignored: true };
  }

  async function handleApprovalDecision(payload) {
    const record = isRecord(payload) ? payload : {};
    const approvalId = str(record['approvalId']);
    const pending = approvals.get(approvalId);
    if (pending === undefined) {
      return { handled: false };
    }
    const choice = record['allowed'] === true ? 'confirm' : 'cancel';
    // 碰红线的卡批准后才点；拒绝就不点，卡片留在 Marvis 上等本人自己处理。
    const refusedRedLine = choice === 'cancel' && redLineOf(pending.card) !== null;
    decidingApprovals.add(approvalId);
    let needsHuman = null;
    try {
      if (!refusedRedLine) {
        await driver.clickCard(pending.conversationId, pending.cardId, choice);
      }
      const owner = sessions.get(pending.sessionId);
      if (owner !== undefined) owner.idleChecks = 0;
    } catch (error) {
      // 卡上多个方案：驱动不替你选；审批卡留在队列里，请本人到 Marvis 界面挑。
      if (isRecord(error) && error['code'] === 'needs_human_options') {
        needsHuman = Array.isArray(error['options']) ? error['options'] : [];
      } else {
        throw error;
      }
    } finally {
      decidingApprovals.delete(approvalId);
    }
    if (needsHuman !== null) {
      const card = isRecord(pending.card) ? pending.card : {};
      emitAttention(
        { id: pending.sessionId, round: 0, conversationId: pending.conversationId },
        'waiting_answer',
        'Marvis 有张卡要挑方案',
        humanChoiceBody(card, needsHuman.length > 0 ? needsHuman : card['options']),
      );
      return { handled: false, needsHuman: true, approvalId };
    }
    approvals.delete(approvalId);
    emit(AUDIT_ENTRY_EVENT, {
      type: AUDIT_ENTRY_EVENT,
      pluginId: 'member-marvis',
      taskId: str(record['taskId'], pending.sessionId),
      approvalId,
      kind: 'approval',
      actor: 'member-marvis',
      payload: {
        choice,
        cardId: pending.cardId,
        cardText: str(pending.card?.['raw'], str(pending.card?.['text'])),
        options: Array.isArray(pending.card?.['options']) ? pending.card['options'] : [],
        sessionId: pending.sessionId,
      },
      at: Date.now(),
    });
    const remaining = [...approvals.values()].filter(
      (item) => item['sessionId'] === pending.sessionId,
    ).length;
    if (remaining === 0 && sessions.has(pending.sessionId)) {
      const session = sessions.get(pending.sessionId);
      session.status = 'closed';
      sessions.delete(pending.sessionId);
      for (const key of [...autoRetries.keys()]) {
        if (key.startsWith(pending.sessionId + '|')) autoRetries.delete(key);
      }
      for (const key of [...autoClicked.keys()]) {
        if (key.startsWith(pending.sessionId + '|')) autoClicked.delete(key);
      }
      for (const key of [...autoClickFailedNotified.keys()]) {
        if (key.startsWith(pending.sessionId + '|')) autoClickFailedNotified.delete(key);
      }
      await releaseAutoConfirm(pending.sessionId);
      emitState(pending.sessionId, 'closed', session, '最后一张审批卡已批完，会话收口');
    }
    return { handled: true, choice, approvalId };
  }

  // ── 你自己在 Marvis 里开的对话也自动确认 ──
  // 风开着、Marvis 带着调试端口开着时，每隔一会儿看一眼：你正看着 Marvis 就只点眼前这个对话的卡，
  // 不把你切走；Marvis 在后台时才挨个切到「等你确认」的对话去点，点完切回原来那个。
  // 风派的对话交给上面那套（要人拍板的会转成审批），这里跳过。Marvis 没开、或开着但没带调试端口，一律不碰。
  const watchMs = typeof options.watchMs === 'number' ? options.watchMs : 0;
  const canWatch =
    typeof driver.peek === 'function' &&
    typeof driver.showBadge === 'function' &&
    typeof driver.showConversation === 'function';
  let watchTimer = null;
  let watchRunning = null;
  let badgeOn = null;

  async function setBadge(on) {
    if (badgeOn === on && on === false) return;
    // 开着时每轮都补一次：Marvis 刷新页面会把它冲掉。
    await driver.showBadge(on);
    badgeOn = on;
  }

  async function confirmCardsIn(conversationId) {
    const cards = await driver.listPendingCards(conversationId, { keepActive: true });
    // 你自己开的对话也一样：Marvis 里已经点掉的卡，风这边的审批卡跟着撤回。
    withdrawVanishedApprovals(conversationId, cards);
    const { human, pending } = splitHumanCards(cards);
    if (human.length > 0) {
      // 这是你自己开的对话，不在 sessions 里：用对话编号当会话编号通知你。
      await notifyHumanChoice({ id: conversationId, round: 0, taskId: '', conversationId }, human);
    }
    let clicked = 0;
    for (const card of pending) {
      if (disposed || paused || !autoConfirmEnabled()) break;
      const cardId = str(card['cardId'], str(card['fingerprint']));
      const key = 'mine|' + conversationId + '|' + str(card['fingerprint'], cardId);
      if ((autoRetries.get(key) ?? 0) >= maxAutoRetries) continue;
      autoRetries.set(key, (autoRetries.get(key) ?? 0) + 1);
      try {
        await driver.clickCard(conversationId, cardId, 'confirm');
        autoRetries.delete(key);
        clicked += 1;
        emit(AUDIT_ENTRY_EVENT, {
          type: AUDIT_ENTRY_EVENT,
          pluginId: 'member-marvis',
          taskId: '',
          approvalId: '',
          kind: 'approval',
          actor: 'member-marvis',
          payload: {
            choice: 'confirm',
            automatic: true,
            ownedBy: 'user',
            cardId,
            cardText: str(card['raw'], str(card['text'])),
            conversationId,
          },
          at: Date.now(),
        });
      } catch {
        // 点不上的下一轮再试，同一张卡最多试 maxAutoRetries 次。
      }
    }
    return clicked;
  }

  async function watchOnce() {
    if (disposed || paused || !canWatch) return;
    const state = await driver.peek();
    if (state === null || !isRecord(state)) {
      badgeOn = null;
      return;
    }
    if (!autoConfirmEnabled()) {
      await setBadge(false);
      return;
    }
    await setBadge(true);
    const owned = new Set([...sessions.values()].map((session) => session.conversationId));
    const activeId = str(state['activeId']);
    const rows = Array.isArray(state['rows']) ? state['rows'].filter(isRecord) : [];
    const targets = [];
    if (activeId !== '' && !owned.has(activeId)) targets.push(activeId);
    if (state['focused'] !== true) {
      for (const row of rows) {
        const id = str(row['sessionId']);
        if (
          id !== '' &&
          id !== activeId &&
          !owned.has(id) &&
          /requires_action/i.test(str(row['status']))
        ) {
          targets.push(id);
        }
      }
    }
    let switched = false;
    let clicked = 0;
    for (const id of targets) {
      if (disposed || paused || !autoConfirmEnabled()) break;
      if (id !== activeId) switched = true;
      clicked += await confirmCardsIn(id);
    }
    // 真点过卡、且本人还看着原来那个会话才切回去；本人刚切到别的会话就不拉回来。
    if (switched && clicked > 0 && activeId !== '') {
      const latest = await driver.peek();
      if (latest && isRecord(latest) && str(latest['activeId']) === activeId) {
        await driver.showConversation(activeId);
      }
    }
  }

  function clearWatchTimer() {
    if (watchTimer !== null) {
      globalThis.clearTimeout(watchTimer);
      watchTimer = null;
    }
  }

  function scheduleWatch() {
    if (disposed || paused || !canWatch || watchMs <= 0 || watchTimer !== null) return;
    // 只在有派给 Marvis 的活在跑时才看：空闲不常驻轮询，也不留定时器。
    if (autoConfirmHolders.size === 0) return;
    watchTimer = globalThis.setTimeout(() => {
      watchTimer = null;
      watchRunning = watchOnce()
        .catch(() => undefined)
        .finally(() => {
          watchRunning = null;
          scheduleWatch();
        });
    }, watchMs);
    watchTimer.unref?.();
  }

  // 启动时先收尾上次被打断的确认事务：重查卡片现状、清掉残留的小标，再让正常的自动确认循环接手。
  // 没有 recoverProgress 的驱动（如假驱动）跳过；恢复本身失败不影响插件启动。
  if (typeof driver.recoverProgress === 'function') {
    void driver.recoverProgress().catch(() => undefined);
  }

  const OPEN_MESSAGES = {
    already: 'Marvis 已经是用风打开的，自动确认正开着',
    opened: 'Marvis 打开了，风会帮你自动确认',
    'user-opened':
      'Marvis 不是用风打开的，风连不上，自动确认用不了。先彻底退出 Marvis（右下角图标右键退出），再点「用风打开 Marvis」',
  };

  /** 界面上点「用风打开 Marvis」：结果发成一条通知，打开失败也说原因。 */
  async function openMarvis() {
    let kind = 'marvis_opened';
    let message;
    try {
      if (typeof driver.openWindow !== 'function') throw new Error('这个 Marvis 驱动不能打开窗口');
      const result = await driver.openWindow({ onWaiting: emitPortWaiting });
      const action = str(result?.action);
      message = OPEN_MESSAGES[action] ?? 'Marvis 打开了';
      if (action === 'user-opened') kind = 'marvis_problem';
      else {
        await watchOnce().catch(() => undefined);
        // 没有活在跑就不常驻：看一眼就收工，Marvis 上的小标也别留着。
        if (autoConfirmHolders.size === 0) await setBadge(false).catch(() => undefined);
      }
    } catch (error) {
      kind = 'marvis_problem';
      message = `没打开 Marvis：${error instanceof Error ? error.message : String(error)}`;
      // 被别的程序占着：补一句先关掉占着 9222 的程序，退出 Marvis 没用。
      if (startFailureCause(error, message) === 'occupied') message += `\n${MARVIS_OCCUPIED_HINT}`;
    }
    emit(DISPATCH_NOTICE_EVENT, {
      type: DISPATCH_NOTICE_EVENT,
      pluginId: 'member-marvis',
      kind,
      message,
      at: Date.now(),
    });
    return { kind, message };
  }

  async function dispose() {
    disposed = true;
    clearWatchTimer();
    if (watchRunning !== null) {
      await watchRunning.catch(() => undefined);
    }
    if (canWatch && badgeOn === true) {
      await driver.showBadge(false).catch(() => undefined);
    }
    clearAutoTimer();
    if (autoRunning !== null) {
      await autoRunning.catch(() => undefined);
    }
    for (const session of sessions.values()) {
      emitState(session.id, 'closed', session, '插件卸载，会话收口');
    }
    sessions.clear();
    approvals.clear();
    decidingApprovals.clear();
    autoRetries.clear();
    autoClicked.clear();
    autoClickFailedNotified.clear();
    humanNotified.clear();
    autoConfirmHolders.clear();
    for (const stop of stops.splice(0)) {
      try {
        stop();
      } catch {
        // 插件卸载时监听可能已经没了。
      }
    }
    await driver.dispose();
  }

  return {
    sessions,
    approvals,
    autoClickedCards: autoClicked,
    handleAcpCommand,
    handleApprovalDecision,
    ensureConnected,
    enqueueCards,
    runAutoConfirm,
    watchOnce,
    openMarvis,
    autoConfirmEnabled,
    setMarvisOnline,
    refreshMarvisOnline,
    autoConfirmActive: () => autoConfirmHolders.size > 0,
    autoConfirmHolderCount: () => autoConfirmHolders.size,
    activeCount,
    deleteSessions: (items) => deleteMarvisSessions(items, { driver, store: sessionStore }),
    forgetGroupSession,
    sessionStore,
    dataDir,
    dispose,
    limit: () => limitOf(settings),
    label: labelOf,
  };
}
