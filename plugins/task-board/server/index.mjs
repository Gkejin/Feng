/** M9 任务清单插件：把派活产生的任务、决策门、上下文日志和按群用量化成事件；任务中心也在这里。 */
import { isAbsolute, resolve } from 'node:path';
import { bindVerifyExec } from './auto-verify.mjs';
import {
  acceptTask,
  buildRecap,
  createDecision,
  createTaskBoardState,
  finishTask,
  loadDynamicContext,
  loadStaticContext,
  queueTask,
  recordUsageForGroup,
  resolveDecision,
  TASK_BOARD_HANDOFF_EVENT,
  viewState,
} from '../state.mjs';
import { createCenterService } from '../center-service.mjs';
import { isFinishedTask, nextWatchDeadline } from '../center.mjs';
import { buildCenterState, FINISHED_PAGE_SIZE } from '../state-payload.mjs';
import {
  aggregateReportRows,
  createReportStatsCache,
  buildTaskReports,
  buildDailyDiary,
} from '../report.mjs';
import { deliveryManifestOf, handoffPlan } from './handoff.mjs';
import {
  DISPATCH_SERVICE,
  GROUPS_SESSION_DELETED_EVENT,
  askHost,
  parseGroupsSessionDeletedEvent,
} from '@feng/contracts';

/** 计时用基座的 performance：本地声明一下，免得 eslint 当未定义全局。 */
const performance = globalThis.performance;
const TASK_BOARD_COMMAND_EVENT = 'task-board/command';
const TASK_BOARD_STATE_EVENT = 'task-board/state';
const TASK_BOARD_LOG_EVENT = 'task-board/log';
/** 插件不写 console：留痕经 plugin/log 交基座写进自己的日志（照常脱敏）。 */
const PLUGIN_LOG_EVENT = 'plugin/log';
const USAGE_UPDATED_EVENT = 'usage/updated';
const PLUGIN_ID = 'task-board';
const TASK_CENTER_STORE_SERVICE = 'task-center:store';
const KNOWLEDGE_SERVICE = 'knowledge:service';
/** 归档：装好后多久挪第一批（让开启动那一阵）、有积压时隔多久挪下一批、挪完以后多久再看一次。 */
const ARCHIVE_FIRST_DELAY_MS = 30_000;
const ARCHIVE_CATCH_UP_MS = 2_000;
const ARCHIVE_INTERVAL_MS = 30 * 60 * 1000;
/** 看门狗连着两次到点之间至少隔这么久：判过一轮没改成、库也没变时别空转。 */
const WATCH_FLOOR_MS = 1_000;
/**
 * 只读取件这几样动作管道不放行（白名单里只有 op=state 和几个写动作）：MCP 借 op=state
 * 这条只读通道进来，这里照 op=center 那条路分派，回执仍按 requestId 放进 results 槽。
 */
const READ_ONLY_CENTER_ACTIONS = new Set(['lookup', 'finishedPage', 'report', 'receipt']);
/** 写命令按请求号去重的窗口：10 分钟，够覆盖基座忙一轮排队；超窗的请求号当新命令。 */
const IDEMPOTENT_WINDOW_MS = 10 * 60 * 1000;
/** 去重台账最多留多少条写命令回执：几百条，够一轮繁忙的任务中心。 */
const WRITE_RECEIPTS_LIMIT = 512;
/** 会改任务中心、要按请求号去重的动作（心跳、续期这类高频的不进台账）。 */
const IDEMPOTENT_ACTIONS = new Set([
  'publish',
  'edit',
  'accept',
  'reject',
  'reassign',
  'cancel',
  'startBySelf',
  'propose',
  'approveProposal',
]);
/** 已结束件一页最多给多少：要得再大也不一次把载荷撑回原来的样子。 */
const MAX_FINISHED_PAGE_SIZE = 200;
/** 回执按请求编号留最近几条：回执只在这一阵并发里认领用，不必长留（和直写桥同一个上限）。 */
const RECEIPT_SLOTS_LIMIT = 32;
/** 界面能做的只有暂停领活、接着领活；改任务只有调度能做。 */
const USER_ACTOR = Object.freeze({ role: 'user' });

/** 用量归群只认派活时登记的 sessionId；conversationId 只是兼容备用键。 */
export function usageSessionId(record) {
  return str(record['sessionId']) || str(record['conversationId']);
}

/**
 * 发布这件活时把派活方对话号交给中心：命令外层带了就用它，没带就沿用 input 里的。
 * 中心据此记 sourceConversationId，再随状态载荷发给界面。
 */
export function publishInputOf(record) {
  const input = isRecord(record?.['input']) ? { ...record['input'] } : {};
  if (str(input['requesterConversationId']) !== '') return input;
  const fromCommand = str(record?.['requesterConversationId']);
  if (fromCommand !== '') input['requesterConversationId'] = fromCommand;
  return input;
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 插件不写 console：留痕经 plugin/log 交基座写日志，基座按级别记一行。 */
function logPlugin(ctx, level, message) {
  ctx.emit(PLUGIN_LOG_EVENT, { type: PLUGIN_LOG_EVENT, pluginId: PLUGIN_ID, level, message });
}

function str(value, fallback = '') {
  return typeof value === 'string' && value !== '' ? value : fallback;
}

function num(value, fallback = 0) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** 结束时间：没有就按更新时间，两样都没有算 0。 */
function finishedAtOf(task) {
  return num(task?.['finishedAt'], num(task?.['updatedAt']));
}

/** 已结束的件，结束时间新的在前；同一时间按序号倒序，翻页才稳定。 */
function finishedTasksOf(view) {
  const tasks = Array.isArray(view?.tasks) ? view.tasks : [];
  return tasks
    .filter((task) => isFinishedTask(task))
    .sort((a, b) => finishedAtOf(b) - finishedAtOf(a) || num(b?.['order']) - num(a?.['order']));
}

/** 已结束的件的先后：结束时间新的在前，同一时间按序号倒序；活跃表和归档里取出来的件合在一起排。 */
function byFinishedDesc(a, b) {
  return finishedAtOf(b) - finishedAtOf(a) || num(b?.['order']) - num(a?.['order']);
}

/** 存档有归档口子才用；老替身没有就当归档是空的。 */
function archiveOf(store) {
  return store !== null &&
    typeof store.archiveStamp === 'function' &&
    typeof store.archivedPage === 'function' &&
    typeof store.archivedByIds === 'function' &&
    typeof store.archivedTasks === 'function'
    ? store
    : null;
}

/** 已结束的件有几件：只数不排，状态广播和 lookup 回执用，几千件时也不拷不排。 */
function countFinished(view) {
  const tasks = Array.isArray(view?.tasks) ? view.tasks : [];
  let total = 0;
  for (const task of tasks) if (isFinishedTask(task)) total += 1;
  return total;
}

/** 列整张板时一件只带这几样：摘要档够用，回包大小不随件数涨。 */
function listedBriefOf(task) {
  return {
    id: str(task?.id),
    parentId: str(task?.parentId),
    title: str(task?.title),
    taskType: str(task?.taskType),
    status: str(task?.status),
    statusLabel: str(task?.statusLabel),
    version: num(task?.version),
    blocked: task?.blocked === true,
    claim: isRecord(task?.claim) ? { memberId: str(task.claim.memberId) } : null,
    updatedAt: num(task?.updatedAt),
    finishedAt: typeof task?.finishedAt === 'number' ? task.finishedAt : null,
    container: task?.container === true,
  };
}

/** 整张板的先后：未结束的按板上顺序在前，已结束的按结束时刻新的在前，和 MCP 切页同口径。 */
function orderBoardTasks(tasks) {
  const finished = (task) => task?.status === 'accepted' || task?.status === 'cancelled';
  return tasks
    .map((task, index) => ({ task, index, ended: finished(task) }))
    .sort((a, b) => {
      if (a.ended !== b.ended) return a.ended ? 1 : -1;
      if (!a.ended) return a.index - b.index;
      const byTime = finishedAtOf(b.task) - finishedAtOf(a.task);
      return byTime !== 0 ? byTime : num(b.task?.order) - num(a.task?.order);
    })
    .map((entry) => entry.task);
}

/** 整张板按页取：先按状态、上级、执行人、更新时间筛，再照板上先后切一页摘要。 */
function listedPageOf(all, input) {
  const status = str(input['status']);
  const parentId = str(input['parentId']);
  const memberId = str(input['memberId']);
  const updatedAfter = num(input['updatedAfter']);
  const offset = Math.max(0, Math.floor(num(input['offset'])));
  const asked = Math.floor(num(input['limit'], 50));
  const limit = asked < 1 ? 50 : asked > 200 ? 200 : asked;
  const matched = all.filter(
    (task) =>
      (status === '' || task.status === status) &&
      (parentId === '' || task.parentId === parentId) &&
      (memberId === '' || str(task?.claim?.memberId) === memberId) &&
      (updatedAfter === 0 || num(task?.updatedAt) > updatedAfter),
  );
  const ordered = orderBoardTasks(matched);
  return {
    offset,
    pageSize: limit,
    page: Math.floor(offset / limit) + 1,
    total: ordered.length,
    tasks: ordered.slice(offset, offset + limit).map(listedBriefOf),
  };
}

/** 页号从 1 起：给 0、负数、小数、给不成数的，都按第 1 页。 */
function pageNumberOf(value) {
  const page = Math.floor(num(value, 1));
  return page < 1 ? 1 : page;
}

/** 一页多少条：缺省、给不成数、给 0 都按默认，超过上限按上限。 */
function pageSizeOf(value) {
  const fallback = FINISHED_PAGE_SIZE;
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  const size = Math.floor(value);
  if (size < 1) return fallback;
  return size > MAX_FINISHED_PAGE_SIZE ? MAX_FINISHED_PAGE_SIZE : size;
}

function storeOf(ctx) {
  const store = ctx?.[TASK_CENTER_STORE_SERVICE];
  return isRecord(store) && typeof store.load === 'function' ? store : null;
}

/** 资料库服务：单测可经 resources.knowledgeService 或 ctx[常量] 注入替身；真实运行每次从 ctx.get 现取，资料库中途开关也跟得上。 */
function knowledgeOf(ctx, resources) {
  const injected = isRecord(resources) ? resources.knowledgeService : null;
  const fromCtx = ctx?.get?.(KNOWLEDGE_SERVICE) ?? ctx?.[KNOWLEDGE_SERVICE];
  return isRecord(injected) && typeof injected.search === 'function'
    ? injected
    : isRecord(fromCtx) && typeof fromCtx.search === 'function'
      ? fromCtx
      : null;
}

/** 派活插件的只读名额服务：现取（热加载或插件开关后可能换过），没装派活就取不到。 */
function dispatchCapacityOf(ctx) {
  let service;
  try {
    service = ctx?.reflect?.get?.(DISPATCH_SERVICE) ?? ctx?.[DISPATCH_SERVICE] ?? null;
  } catch {
    service = null;
  }
  return isRecord(service) && typeof service['memberCapacity'] === 'function' ? service : null;
}

/** 逐成员名额：派活服务给出 id/limit/running/reason；没装派活插件就给空数组，不碰派活内部状态。 */
function membersOf(ctx) {
  const service = dispatchCapacityOf(ctx);
  if (service === null) return [];
  let raw;
  try {
    raw = service['memberCapacity']();
  } catch {
    return [];
  }
  if (!Array.isArray(raw)) return [];
  return raw.filter(isRecord).map((item) => ({
    id: str(item['id']),
    limit: num(item['limit']),
    running: num(item['running']),
    reason: str(item['reason']),
  }));
}

/** 请外壳代办：单测经 resources.askHost 注入假代办，真实运行用契约里的 askHost 走 host/request。 */
function hostAskerOf(ctx, resources) {
  return isRecord(resources) && typeof resources.askHost === 'function'
    ? resources.askHost
    : (op, args) => askHost(ctx, op, args);
}

/** 外面（MCP、调度）发来的动作带着角色和名字；界面发来的一律当用户。 */
function actorOf(record) {
  const actor = isRecord(record['actor']) ? record['actor'] : {};
  const role = str(actor['role']);
  if (role === 'executor') {
    return { role, memberId: str(actor['memberId']), sessionId: str(actor['sessionId']) };
  }
  return ['scheduler', 'dispatcher', 'member'].includes(role)
    ? { role, memberId: str(actor['memberId']) }
    : USER_ACTOR;
}

export default async function apply(ctx, resources) {
  /** 自动验收的起进程能力由基座下发，插件服务端不自己引 child_process。 */
  bindVerifyExec(resources?.exec ?? null);
  const state = createTaskBoardState();
  let lastDiarySignature = '';
  let lastDiaryError = '';
  let diaryQueue = Promise.resolve();
  function queueDiary() {
    const run = diaryQueue.then(() => writeDiaryIfEnabled());
    diaryQueue = run.catch(() => undefined);
    return run;
  }
  /**
   * 命令处理器嵌套深度：中心动作写盘时 onChange 不再另发一次状态，由最外层命令入口收尾统一发一次。
   * 用深度不用布尔：嵌套命令结束时不能提前清零，否则外层收尾那次状态和日记会漏发。
   */
  let commandHandlerDepth = 0;
  let commandIsHeartbeat = false;
  /** 最近一次任务中心动作的结果：MCP 拿请求编号来认是不是自己那次。 */
  let lastResult = null;
  /** 最近一次资料包命令（导出/交付文件）的结果：请求编号随 task-board/state 回界面。 */
  let lastHandoff = null;
  /**
   * 每条命令的回执按请求编号各留一份。管道和外壳回给调用方的都是「此刻最新的那一份状态」，
   * 界面的只读查询、另一个成员的动作随时会把 lastResult 换成自己那条：并发时只有按编号
   * 分槽，调用方（命令行、MCP）才认得到自己这次的结果，不会把别人的成功当成自己领上了。
   */
  const receipts = new Map();
  /**
   * 最近写命令的回执按请求号留一份：管道超时后调用方原样重发同一请求号，这里直接回上次的结果，
   * 不再把 publish/edit 跑第二遍（12-11 那次重发把版本从 2 抬到 3、发卡发两回）。
   */
  const writeReceipts = new Map();
  function pruneWriteReceipts() {
    const cutoff = Date.now() - IDEMPOTENT_WINDOW_MS;
    for (const [id, entry] of writeReceipts) {
      if (entry['at'] < cutoff) writeReceipts.delete(id);
    }
    while (writeReceipts.size > WRITE_RECEIPTS_LIMIT) {
      const oldest = writeReceipts.keys().next();
      if (oldest.done === true) break;
      writeReceipts.delete(oldest.value);
    }
  }
  /** 刚发出去的 report 回执：全文只在这一次广播里带，广播完换成不带全文的回执。 */
  const reportReceiptsToSlim = new Set();
  /** 统计按库版本缓存：库没变、没有别的动作时不再每次重算 members/byType。 */
  const reportStats = createReportStatsCache();
  /** 只有一条命令超过 500 毫秒才写一行分段计时：高频心跳平时不写，免得日志撑大。 */
  const SLOW_COMMAND_MS = 500;
  let commandStartedAt = 0;
  let commandLabel = '';
  let commandTimings = null;

  /** 把这条命令的回执按编号留下，超过上限先丢最早的。 */
  function rememberReceipt(result) {
    const requestId = str(result?.requestId);
    if (requestId === '') return;
    receipts.set(requestId, result);
    while (receipts.size > RECEIPT_SLOTS_LIMIT) {
      const oldest = receipts.keys().next();
      if (oldest.done === true) break;
      receipts.delete(oldest.value);
    }
  }

  /** report 全文只发一次：把广播过的回执换成不带全文的副本，已经发出的那份状态载荷不受影响。 */
  function slimDeliveredReport(receipt) {
    if (!isRecord(receipt) || receipt['report'] === undefined) return;
    const delivered = { ...receipt, delivered: true };
    delete delivered['report'];
    if (lastResult === receipt) lastResult = delivered;
    const requestId = str(receipt['requestId']);
    if (requestId !== '' && receipts.get(requestId) === receipt) receipts.set(requestId, delivered);
  }
  const center = createCenterService({
    store: storeOf(ctx),
    exec: resources?.exec ?? null,
    onChange: () => {
      if (commandHandlerDepth > 0) {
        // 命令入口收尾会统一 emitState()：这里只管写日记，心跳连日记也不排队。
        if (!commandIsHeartbeat) void queueDiary();
        return;
      }
      emitState();
      void queueDiary();
    },
    onTimeoutAlert: (alert) => {
      const command = Array.isArray(alert?.command) ? alert.command.join(' ') : '';
      ctx.emit('dispatch/notice', {
        type: 'dispatch/notice',
        pluginId: PLUGIN_ID,
        kind: 'warning',
        message: `验收超时预警：任务 ${String(alert?.taskId ?? '')} 的命令还没跑完（${command}），只报警、未强杀`,
        at: Date.now(),
      });
    },
  });

  /** 任务中心的归档（已结束满三天的件挪去的那张表）：存档没有这个口子时一律当空的。 */
  const archive = archiveOf(storeOf(ctx));
  /** 归档那些件的统计垫底和它对应的归档戳：归档没动就一直用，不每次把归档的件读出来重算。 */
  let archiveBase = null;
  let archiveBaseKey = '';

  /** 归档有几件、统计垫底、垫底对应的戳；读不出来当空的，不拦着发状态。 */
  function archiveSummary() {
    if (archive === null) return { count: 0, base: null, key: '' };
    try {
      const stamp = archive.archiveStamp();
      const key = `${stamp.count}:${stamp.lastArchivedAt}:${stamp.revSum}`;
      if (stamp.count === 0) {
        archiveBase = null;
        archiveBaseKey = key;
        return { count: 0, base: null, key };
      }
      if (key !== archiveBaseKey || archiveBase === null) {
        archiveBase = aggregateReportRows(archive.archivedTasks());
        archiveBaseKey = key;
      }
      return { count: stamp.count, base: archiveBase, key };
    } catch {
      return { count: 0, base: null, key: '' };
    }
  }

  /** 归档里全部件的视图项：只在按需出全文报告、列整张板时取，读不出来当空的。 */
  function archivedAll() {
    if (archive === null) return [];
    try {
      return [...archive.archivedTasks()];
    } catch {
      return [];
    }
  }

  /** 已结束的件按页取：活跃表里近期结束的和归档里的合在一起，按结束时间新的在前切页。 */
  function finishedPageWithArchive(view, pageInput, sizeInput) {
    const live = finishedTasksOf(view);
    const size = pageSizeOf(sizeInput);
    const page = pageNumberOf(pageInput);
    const start = (page - 1) * size;
    let archived = [];
    let archivedCount = 0;
    if (archive !== null) {
      try {
        archivedCount = archive.archiveStamp().count;
        // 归档按结束时间排好了：取到这一页末尾为止就够，前面的页再和活跃表里的合着排。
        archived = archivedCount > 0 ? [...archive.archivedPage(0, start + size)] : [];
      } catch {
        archived = [];
        archivedCount = 0;
      }
    }
    const merged = archived.length === 0 ? live : [...live, ...archived].sort(byFinishedDesc);
    return {
      page,
      pageSize: size,
      total: live.length + archivedCount,
      tasks: merged.slice(start, start + size),
    };
  }

  /**
   * 定时把已结束满三天的件挪进归档：装好 30 秒后挪第一批，有积压隔 2 秒接着挪下一批，挪完每 30 分钟看一次。
   * 只在任务板服务这里挪：派活直写桥那份中心不挪，免得两边同时挑件。
   */
  let archiveStopped = false;
  function runArchive() {
    if (archiveStopped) return;
    let result;
    try {
      result = center.archiveFinished();
    } catch {
      result = { archived: 0, more: false };
    }
    if (result.archived > 0) {
      logPlugin(ctx, 'info', `任务中心归档：已结束满三天的件挪了 ${result.archived} 件`);
    }
    resources?.timer?.setTimeout?.(
      runArchive,
      result.more ? ARCHIVE_CATCH_UP_MS : ARCHIVE_INTERVAL_MS,
    );
  }
  if (archive !== null) resources?.timer?.setTimeout?.(runArchive, ARCHIVE_FIRST_DELAY_MS);

  async function writeDiaryIfEnabled() {
    try {
      const settings = ctx['settings:service'];
      const view = typeof settings?.all === 'function' ? settings.all() : null;
      const values = isRecord(view?.values) ? view.values : {};
      if (values['taskCenter.autoDiary'] !== true) return;
      const directory = str(values['taskCenter.diaryDirectory']);
      if (!isAbsolute(directory)) throw new Error('日记文件夹必须是这台电脑上的完整位置');
      const root = resolve(directory);
      const diary = buildDailyDiary(center.view());
      const signature = `${diary.filename}\n${diary.text}`;
      if (signature === lastDiarySignature) return;
      const fs = ctx.fs({ allow: [root] });
      await fs.mkdir(root, { recursive: true });
      const realRoot = await fs.realpath(root);
      if (realRoot.toLocaleLowerCase() !== root.toLocaleLowerCase()) {
        throw new Error('日记文件夹不能选快捷方式，请选实际文件夹');
      }
      const target = resolve(root, diary.filename);
      if ((await fs.exists(target)) && (await fs.readText(target)) === diary.text) {
        lastDiarySignature = signature;
        lastDiaryError = '';
        return;
      }
      await fs.writeTextAtomic(target, diary.text);
      lastDiarySignature = signature;
      lastDiaryError = '';
    } catch (error) {
      const message = `今日日记没写成：${error instanceof Error ? error.message : String(error)}`;
      if (message === lastDiaryError) return;
      lastDiaryError = message;
      ctx.emit('dispatch/notice', {
        type: 'dispatch/notice',
        pluginId: PLUGIN_ID,
        kind: 'warning',
        message,
        at: Date.now(),
      });
    }
  }

  resources?.timer?.setInterval?.(() => void queueDiary(), 60 * 60 * 1000);
  resources?.timer?.setTimeout?.(() => void queueDiary(), 5_000);

  const stopProvide =
    isRecord(resources) && typeof resources.provide === 'function'
      ? resources.provide('center', center)
      : null;

  /**
   * 看门狗：队列里有活才挂一个 setTimeout，到点重读库、扫一遍到点的、发状态，再按下一个到期时刻重挂；
   * 没活就一个定时器都不留。60 秒扫描和 10 秒重读两个常驻 setInterval 都砍了，空闲时零轮询。
   */
  let watchTimer = null;
  /** 眼下挂着的定时器是按哪个到期时刻挂的：到期时刻没变就不拆了重挂。 */
  let armedDeadline = null;
  let lastWatchFireAt = 0;

  function disarmWatch() {
    watchTimer?.dispose?.();
    watchTimer = null;
    armedDeadline = null;
  }

  /** 按「最近该判的时刻」重挂一个定时器；没有要等的活就把定时器清掉。 */
  function armWatch(view) {
    const now = Date.now();
    const deadline = nextWatchDeadline(view ?? center.view(), now);
    // 心跳连发时到期时刻多半没变：定时器还挂着就原样留着，不每条心跳拆一次重挂一次。
    if (deadline !== null && watchTimer !== null && deadline === armedDeadline) return;
    disarmWatch();
    if (deadline === null) return;
    const late = deadline - now;
    const delay = late > 0 ? late : now - lastWatchFireAt < WATCH_FLOOR_MS ? WATCH_FLOOR_MS : 0;
    watchTimer =
      resources?.timer?.setTimeout?.(() => {
        watchTimer = null;
        armedDeadline = null;
        lastWatchFireAt = Date.now();
        // 外部直写（派活、命令行）不经过这里：到点先重读库，再接住它们写进来的领取和改动。
        center.reload();
        center.sweep();
        emitState();
      }, delay) ?? null;
    if (watchTimer !== null) armedDeadline = deadline;
  }

  /** 中心这一截只发未结束的件和最近 20 条事件：已结束的件改按页取，整份载荷从 800KB 降到几十 KB。 */
  function emitState(timingLabel = '') {
    const startedAt = performance.now();
    const revision = typeof center.revision === 'function' ? center.revision() : -1;
    const view = center.view();
    const viewMs = performance.now() - startedAt;
    const statsStartedAt = performance.now();
    // 统计按库版本缓存：心跳连发时库没变就不重算；running 件的时长按分钟显示，差一分钟内不碍事。
    const archive = archiveSummary();
    const cachedStats = reportStats.get(view, revision, Date.now(), archive.base, archive.key);
    const statsMs = performance.now() - statsStartedAt;
    const statePayload = {
      type: TASK_BOARD_STATE_EVENT,
      pluginId: PLUGIN_ID,
      state: {
        ...viewState(state),
        members: membersOf(ctx),
        center: {
          ...buildCenterState(view, { finishedTotal: countFinished(view) + archive.count }),
          lastResult,
          ...(receipts.size === 0 ? {} : { results: Object.fromEntries(receipts) }),
        },
        // 三份全文不再随状态广播和每条管道回包发：这里只留统计，全文按 kind 用 report 命令现算。
        reports: { stats: cachedStats },
        handoff: lastHandoff,
      },
    };
    const broadcastStartedAt = performance.now();
    ctx.emit(TASK_BOARD_STATE_EVENT, statePayload);
    const broadcastMs = performance.now() - broadcastStartedAt;
    // report 全文只在这一次广播里带：发完换成不带全文的回执，之后的心跳不再重复这份大文本。
    for (const receipt of reportReceiptsToSlim) slimDeliveredReport(receipt);
    reportReceiptsToSlim.clear();
    // 每次发状态都按最新的活重挂看门狗：领了活才挂、活都结了当场清掉。
    armWatch(view);
    // 命令以外的发状态（看门狗到点、后台日记）也把积下的计时取走清零，免得留到下一条命令头上；
    // 但只有命令路径才把各段记进 commandTimings。
    const timings = typeof center.takeTimings === 'function' ? center.takeTimings() : {};
    if (timingLabel !== '') {
      commandTimings = {
        probe: timings.probe ?? 0,
        load: timings.load ?? 0,
        rebuild: timings.rebuild ?? 0,
        signature: timings.signature ?? 0,
        // viewMs 已经含 viewCenter 的耗时，不再叠加 center 那边记的 view，免得同一段翻倍。
        view: viewMs,
        stats: statsMs,
        broadcast: broadcastMs,
        tasks: view.tasks.length,
      };
    }
  }

  /** 一条命令收尾时：超过 500 毫秒才写一行，平时不碰日志。 */
  function logSlowCommand() {
    const total = performance.now() - commandStartedAt;
    if (commandLabel === '' || total <= SLOW_COMMAND_MS || commandTimings === null) return;
    const part = (value) => (Number.isFinite(value) ? value : 0).toFixed(1);
    const timing = commandTimings;
    logPlugin(
      ctx,
      'info',
      `任务中心计时 op=${commandLabel} 总=${part(total)}ms 探测=${part(timing.probe)}ms 读库解析=${part(timing.load)}ms 重建=${part(timing.rebuild)}ms 签名=${part(timing.signature)}ms view=${part(timing.view)}ms 统计=${part(timing.stats)}ms 广播=${part(timing.broadcast)}ms 件=${timing.tasks}`,
    );
  }

  function emitLog(log) {
    if (log === undefined) {
      return;
    }
    ctx.emit(TASK_BOARD_LOG_EVENT, { type: TASK_BOARD_LOG_EVENT, pluginId: PLUGIN_ID, log });
  }

  function emitHandoffResult(result) {
    lastHandoff = result;
    emitState();
  }

  /** 资料库问话用的目录，取设置里的 knowledge.directory。 */
  async function knowledgeDirectory() {
    const settings = ctx['settings:service'];
    let view = null;
    if (isRecord(settings) && typeof settings.all === 'function') {
      view = await Promise.resolve(settings.all());
    }
    return str(isRecord(view) && isRecord(view.values) ? view.values['knowledge.directory'] : '');
  }

  /** 相关记忆走资料库服务；没连上、没设目录、问话出错都写成一句原因，不拦着导出。 */
  async function relatedMemoryOf(task) {
    const service = knowledgeOf(ctx, resources);
    if (service === null) return { problem: '资料库服务没连上' };
    try {
      const directory = await knowledgeDirectory();
      if (directory === '') return { problem: '设置里还没选资料文件夹' };
      const question = `${str(task.title)} ${str(task.goal)}`.trim();
      const found = await service.search(directory, question, 5);
      const passages = Array.isArray(found?.passages)
        ? found.passages.map((passage) => ({
            file: str(passage.path),
            heading: str(passage.heading),
            startLine: num(passage.startLine),
            endLine: num(passage.endLine),
            text: str(passage.text),
          }))
        : [];
      return { passages };
    } catch (error) {
      return { problem: error instanceof Error ? error.message : String(error) };
    }
  }

  /** 导出任务资料包：选文件夹 → 组四份说明 → 请外壳写盘，结果按 requestId 随状态回界面。 */
  async function exportHandoffCommand(record) {
    const requestId = str(record['requestId']);
    const taskId = str(record['taskId']);
    const base = { requestId, op: 'exportHandoff', taskId, ok: false };
    let result;
    try {
      const hostAsk = hostAskerOf(ctx, resources);
      const picked = await hostAsk('taskHandoffFolder', { title: '选任务资料包保存到哪' });
      if (isRecord(picked) && picked['canceled'] === true) {
        emitHandoffResult({ ...base, canceled: true });
        return;
      }
      if (
        !isRecord(picked) ||
        typeof picked['token'] !== 'string' ||
        typeof picked['folder'] !== 'string'
      ) {
        throw new Error('选文件夹没拿到有效结果');
      }
      const task = center.view().tasks.find((item) => item.id === taskId);
      if (task === undefined) throw new Error(`找不到任务 ${taskId}`);
      const related = await relatedMemoryOf(task);
      const session = await hostAsk('taskHandoffSession', { taskId });
      const run = isRecord(session) && isRecord(session['run']) ? session['run'] : null;
      const files = deliveryManifestOf(task);
      const plan = handoffPlan(task, files, related, run, Date.now());
      const written = await hostAsk('taskHandoffWrite', {
        token: picked['token'],
        documents: plan.documents,
        files: plan.files.map((file) => ({ taskId, relative: file.relative })),
      });
      const folder = isRecord(written) ? str(written['folder']) : '';
      result = {
        ...base,
        ok: true,
        folder: folder === '' ? picked['folder'] : folder,
        copied: isRecord(written) && Array.isArray(written['copied']) ? written['copied'] : [],
        missing:
          isRecord(written) && Array.isArray(written['missing'])
            ? written['missing']
            : plan.missing,
      };
    } catch (error) {
      result = { ...base, error: error instanceof Error ? error.message : String(error) };
    }
    emitHandoffResult(result);
  }

  /** 交付文件的打开/定位/复制路径交外壳办；结果按 requestId 随状态回界面。 */
  async function deliveryFileCommand(record) {
    const requestId = str(record['requestId']);
    const taskId = str(record['taskId']);
    const relative = str(record['relative']);
    const action = str(record['action']);
    const base = { requestId, op: 'deliveryFile', taskId, ok: false };
    let result;
    try {
      const hostAsk = hostAskerOf(ctx, resources);
      const reply = await hostAsk('taskDeliveryFile', { taskId, relative, action });
      result =
        isRecord(reply) && reply['ok'] === true
          ? { ...base, ok: true }
          : {
              ...base,
              reason: isRecord(reply) ? str(reply['reason'], '外壳没办成') : '外壳没办成',
            };
    } catch (error) {
      result = { ...base, reason: error instanceof Error ? error.message : String(error) };
    }
    emitHandoffResult(result);
  }

  /**
   * 任务中心的动作：结果连同请求编号放进状态里，发命令的一方按编号认。
   * 存档写不进去、动作自己算错都不往插件里抛：回一张 ok:false 回执，状态由外层照发一次，界面不留鬼影。
   */
  function centerCommand(record) {
    const action = str(record['action']);
    const requestId = str(record['requestId']);
    const idempotent = IDEMPOTENT_ACTIONS.has(action) && requestId !== '';
    if (idempotent) {
      const prior = writeReceipts.get(requestId);
      if (isRecord(prior?.['result']) && Date.now() - prior['at'] < IDEMPOTENT_WINDOW_MS) {
        // 同一笔已办过：原样回上次那份，别再动库；回执仍进分槽，调用方按号认得出。
        lastResult = prior['result'];
        rememberReceipt(lastResult);
        return;
      }
    }
    try {
      runCenterCommand(record, action);
    } catch (error) {
      lastResult = {
        requestId,
        action,
        ok: false,
        error: `任务中心这次没办成（${error instanceof Error ? error.message : String(error)}）`,
      };
      rememberReceipt(lastResult);
    }
    // 成功、失败都留一份：同一请求号再来回同一份，不去重跑（失败也不该莫名其妙跑成另一结果）。
    if (idempotent) {
      writeReceipts.set(requestId, { at: Date.now(), result: lastResult });
      pruneWriteReceipts();
    }
  }

  /**
   * 旧内存队列（state.tasks）是派活时给右栏画的镜子：中心那件走到终态（通过/取消）时，
   * 同编号的镜子跟着收口成 completed，不然 12-04 那批做完的旧表永远挂 queued，
   * query_task 不带编号列出来的是僵尸行。只收口还没结束的（completed/failed 旧账不动，
   * failed 带派活原因单独留给界面 failed 组）。
   */
  function closeOldQueueMirror(result) {
    const task = isRecord(result) ? result['task'] : null;
    if (!isRecord(task)) return;
    const status = str(task['status']);
    if (status !== 'accepted' && status !== 'cancelled') return;
    const old = state.tasks.find((item) => item.id === task.id);
    if (old === undefined || old.status === 'completed' || old.status === 'failed') return;
    finishTask(state, { taskId: task.id, memberId: str(task['memberId']), ok: true });
  }

  /** 心跳回执只带调用方要用的任务字段：编号、状态、预警；不重建整张任务卡文字。 */
  function heartbeatTaskOf(task) {
    if (!isRecord(task)) return null;
    const claim = isRecord(task['claim']) ? task['claim'] : {};
    return {
      id: str(task['id']),
      status: str(task['status']),
      claim: {
        ...(claim['watchAlert'] === undefined ? {} : { watchAlert: claim['watchAlert'] }),
      },
    };
  }

  /** centerCommand 的本体：按名字分派到状态机，结果写进 lastResult。 */
  function runCenterCommand(record, action) {
    const actor = actorOf(record);
    const rawInput = isRecord(record['input']) ? record['input'] : {};
    const input = action === 'publish' ? publishInputOf(record) : rawInput;
    // 直写桥可能在后台往库里写了新任务、改了这件，别的进程也可能刚把它领走：动手前先重读一次库
    // （库没变只是一次指纹比对），免得拿旧内存判「能不能领」、把别人的领取当成没有。
    center.reload();
    let result;
    if (action === 'pause' || action === 'resume') {
      // 「自动派给成员」开关已去掉：任务中心不自动派，排队的活只在主会话点名派或你点「派出」时开工。
      result = {
        ok: false,
        error: '任务中心不再自动派，没有这个开关了：排队的活由主助手点名派，或在任务中心点「派出」',
        events: [],
        changed: [],
      };
    } else if (action === 'state') {
      // 只查不写也算主脑在场：界面「主脑不在」看的是最后一次露面时间。
      center.touchScheduler(actor);
      result = { ok: true, error: '', events: [], changed: [] };
    } else if (action === 'receipt') {
      // 写命令超时后按请求号查那一笔的结果：借 op=state 的只读通道进来，不重做命令。
      center.touchScheduler(actor);
      const wanted = str(input['requestId']);
      const entry = writeReceipts.get(wanted);
      const fromSlots = receipts.get(wanted);
      const foundResult = isRecord(entry?.['result'])
        ? entry['result']
        : isRecord(fromSlots)
          ? fromSlots
          : null;
      lastResult = {
        requestId: str(record['requestId']),
        action,
        ok: true,
        error: '',
        found: foundResult !== null,
        queriedRequestId: wanted,
        result: foundResult === null ? null : foundResult,
      };
      rememberReceipt(lastResult);
      return;
    } else if (action === 'finishedPage') {
      // 已结束的件不在 emitState 那份载荷里：右栏翻到哪页要哪页，页里的件照旧带完整字段。
      center.touchScheduler(actor);
      const view = center.view();
      lastResult = {
        requestId: str(record['requestId']),
        action,
        ok: true,
        error: '',
        page: finishedPageWithArchive(view, input['page'], input['pageSize']),
      };
      rememberReceipt(lastResult);
      return;
    } else if (action === 'lookup') {
      // 广播里只有未结束的件：查已结束的件、列整张板的人按编号单独取，回执和 finishedPage 同一条路。
      center.touchScheduler(actor);
      const view = center.view();
      const live = Array.isArray(view?.tasks) ? view.tasks : [];
      const wanted = Array.isArray(input['taskIds'])
        ? input['taskIds'].filter((id) => str(id) !== '')
        : null;
      const archiveCount = archiveSummary().count;
      // 按编号查：活跃表里没有的再去归档里找。列整张板：要列已结束的件时把归档的件也算进来。
      const wantsFinished = ['', 'accepted', 'cancelled'].includes(str(input['status']));
      let all = live;
      if (wanted !== null && archive !== null && archiveCount > 0) {
        const liveIds = new Set(live.map((task) => task.id));
        const missing = wanted.filter((id) => !liveIds.has(id));
        if (missing.length > 0) {
          try {
            all = [...live, ...archive.archivedByIds(missing)];
          } catch {
            all = live;
          }
        }
      } else if (wanted === null && archiveCount > 0 && wantsFinished) {
        all = [...live, ...archivedAll()];
      }
      lastResult = {
        requestId: str(record['requestId']),
        action,
        ok: true,
        error: '',
        // 给了编号只回这几件的全量字段；没给就按页回摘要——几千件已结束时回全量会把回包撑爆。
        ...(wanted === null
          ? listedPageOf(all, input)
          : { total: wanted.length, tasks: all.filter((task) => wanted.includes(task.id)) }),
        finishedTotal: countFinished(view) + archiveCount,
      };
      rememberReceipt(lastResult);
      return;
    } else if (action === 'report') {
      // 三份全文按需取：按 kind 现算一份，回执走和 finishedPage / lookup 同一条路，不进状态广播的 reports。
      center.touchScheduler(actor);
      const kind = str(input['kind']);
      const reportView = center.view();
      const archivedTasks = archivedAll();
      const full = buildTaskReports(
        archivedTasks.length === 0
          ? reportView
          : { ...reportView, tasks: [...reportView.tasks, ...archivedTasks] },
      );
      const report =
        kind === 'handoff'
          ? full.handoff
          : kind === 'changes'
            ? full.changes
            : kind === 'diary'
              ? full.diary
              : undefined;
      lastResult = {
        requestId: str(record['requestId']),
        action,
        ok: report !== undefined,
        error: report === undefined ? 'kind 只能是 handoff / changes / diary' : '',
        ...(report === undefined ? {} : { kind, report }),
      };
      rememberReceipt(lastResult);
      if (report !== undefined) reportReceiptsToSlim.add(lastResult);
      return;
    } else if (action === 'release') {
      // 界面「派出」：排队的这件交给派活程序按空位派，停下的顺带清掉停住记号；状态机的 release 只放用户角色，经放回排队那条路进来。
      result = center.act('requeue', actor, { ...input, hold: false });
    } else {
      result = center.act(action, actor, input);
      // 中心那件到终态，旧表同编号那件跟着收口，收完再照常 emitState。
      closeOldQueueMirror(result);
    }
    const heartbeat = action === 'heartbeat';
    lastResult = {
      requestId: str(record['requestId']),
      action,
      ok: result.ok,
      error: result.error,
      // 心跳回执只留调用方要用的：编号、状态、预警和上级指令，不再拼整张任务卡。
      ...(heartbeat || result.returned !== true ? {} : { returned: true }),
      ...(heartbeat || result.empty !== true ? {} : { empty: true }),
      // 心跳回执带回上级指令（停命令、停会话）：命令行成员只认回执顶层的 watchCommand，漏了就收不到。
      ...(result.watchCommand == null ? {} : { watchCommand: result.watchCommand }),
      ...(result.task === undefined
        ? {}
        : { task: heartbeat ? heartbeatTaskOf(result.task) : result.task }),
      ...(heartbeat || result.task === undefined
        ? {}
        : { card: center.card(result.task.id, record['session']) }),
    };
    rememberReceipt(lastResult);
  }

  ctx.effect(() => {
    const stopCommand = ctx.on(TASK_BOARD_COMMAND_EVENT, (payload) => {
      const record = isRecord(payload) ? payload : {};
      const op = str(record['op']);
      // 计时日志只认状态快照和心跳这两条高频命令：其余命令不逐条记，免得把日志撑大。
      const timingLabel = op === 'state' ? 'state' : op === 'center' ? str(record['action']) : '';
      commandHandlerDepth += 1;
      commandIsHeartbeat =
        commandIsHeartbeat || (op === 'center' && str(record['action']) === 'heartbeat');
      commandStartedAt = performance.now();
      commandLabel = timingLabel;
      commandTimings = null;
      try {
        if (op === 'exportHandoff') {
          void exportHandoffCommand(record);
          return;
        } else if (op === 'deliveryFile') {
          void deliveryFileCommand(record);
          return;
        } else if (op === 'state') {
          // 只读快照：先重读一次库，直写桥刚写进去的领取当场就看得见（不再靠定时轮询）。
          center.reload();
          // 带只读取件动作的（lookup / finishedPage / report）照 center 那条路算回执，
          // 下面照发一次状态，回执随 results 槽回给发命令的一方。
          if (READ_ONLY_CENTER_ACTIONS.has(str(record['action']))) centerCommand(record);
        } else if (op === 'center') {
          centerCommand(record);
        } else if (op === 'queue') {
          queueTask(state, record);
        } else if (op === 'decision') {
          createDecision(state, record);
        } else if (op === 'resolve') {
          resolveDecision(state, record);
        } else if (op === 'accept') {
          acceptTask(state, record);
        } else if (op === 'finish') {
          finishTask(state, record);
        } else if (op === 'staticContext') {
          emitLog(loadStaticContext(state, record).log);
        } else if (op === 'dynamicContext') {
          emitLog(loadDynamicContext(state, record));
        } else if (op === 'handoff') {
          const result = buildRecap(state, record);
          if (result !== null) {
            ctx.emit(TASK_BOARD_HANDOFF_EVENT, {
              taskId: result.taskId,
              memberId: result.memberId,
              recap: result.recap,
              taskTitle: result.taskTitle,
              previousMemberId: result.previousMemberId,
              previousSessionId: result.previousSessionId,
            });
          }
        } else if (op === 'usage') {
          recordUsageForGroup(state, record);
        } else {
          return;
        }
      } finally {
        commandHandlerDepth -= 1;
        if (commandHandlerDepth === 0) commandIsHeartbeat = false;
      }
      // 嵌套命令由最外层收尾：内层到这里时深度还不为 0，不再发一次状态。
      if (commandHandlerDepth > 0) return;
      emitState(timingLabel);
      logSlowCommand();
      commandStartedAt = 0;
      commandLabel = '';
      commandTimings = null;
    });

    const stopUsage = ctx.on(USAGE_UPDATED_EVENT, (payload) => {
      const record = isRecord(payload) ? payload : {};
      center.recordUsage({ role: 'dispatcher' }, record);
      recordUsageForGroup(state, {
        sessionId: usageSessionId(record),
        groupId: str(record['groupId']),
        day: str(record['day']),
        memberId: str(record['memberId'], 'fake-member'),
        used: num(record['used']),
        size: num(record['size']),
        cost: record['cost'],
        currency: str(record['currency']),
        estimated: record['estimated'] === true,
        tokenReported:
          typeof record['tokenReported'] === 'boolean'
            ? record['tokenReported']
            : record['used'] !== undefined && record['size'] !== undefined,
        costReported:
          typeof record['costReported'] === 'boolean'
            ? record['costReported']
            : typeof record['cost'] === 'number' || isRecord(record['cost']),
      });
      emitState();
    });

    /**
     * 会话被彻底删掉（不是进「最近删除」）：它手上在做的那件照失联处理，
     * 记一笔失败放回队里，别一直挂在「在做」。派活那边只清自己的登记，任务由这里收。
     */
    const stopSessionDeleted = ctx.on(GROUPS_SESSION_DELETED_EVENT, (payload) => {
      const deleted = parseGroupsSessionDeletedEvent(payload);
      if (deleted === null) return;
      const view = center.view();
      const tasks = Array.isArray(view?.tasks) ? view.tasks : [];
      for (const task of tasks) {
        if (task.status !== 'claimed') continue;
        if (str(task.claim?.sessionId) !== deleted.sessionId) continue;
        try {
          center.sessionFailed(
            { role: 'dispatcher' },
            {
              taskId: task.id,
              kind: 'crashed',
              message: '会话被删掉，失联放回队里',
            },
          );
        } catch {
          // 这一件刚好被改掉了：跳过，别拦着其余的。
        }
      }
      // 放回队里的那件写盘后 onChange 已经发过状态；手上没活的会话删掉不必再发一遍整份状态
      // （删小组、清「最近删除」一次删几十个会话，每个都发一遍整份状态会把事件循环占住，走查 55）。
    });

    return () => {
      stopCommand?.();
      stopUsage?.();
      stopSessionDeleted?.();
      archiveStopped = true;
      disarmWatch();
      stopProvide?.dispose?.();
      // 插件卸载/进程收尾：停掉异步核真和自动验收，别在库关掉后还去碰它。
      center.dispose();
    };
  }, 'task-board:events');

  // 到点的失联、催验、再并都由看门狗按最近的到期时刻唤醒；定时器由基座记账，插件卸载时一起收。
  emitState();
  return undefined;
}
