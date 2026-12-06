/**
 * 任务中心的状态机：纯函数，不碰文件、不起进程。插件层负责存盘、发事件、接派活和工作副本。
 * 调度拆活、辅助蜂群一次领一件、交了验收过才算完；
 * 只有调度能改任务，辅助蜂群只能领、续、交、报遇到问题；同一批文件同时只有一件在做。
 */

import { spawnSync } from 'node:child_process';

/** 状态：排队中、进行中、待验收、已完成、卡住、待重排、失联、已取消。 */
export const STATUS = Object.freeze({
  open: 'open',
  claimed: 'claimed',
  submitted: 'submitted',
  accepted: 'accepted',
  stuck: 'stuck',
  replan: 'replan',
  lost: 'lost',
  cancelled: 'cancelled',
});

export const STATUS_LABELS = Object.freeze({
  open: '排队中',
  claimed: '进行中',
  submitted: '待验收',
  accepted: '已完成',
  stuck: '卡住',
  replan: '待重排',
  lost: '失联',
  cancelled: '已取消',
});

/**
 * 方案里给这几个状态起了另一种叫法：和界面叫法（STATUS_LABELS）一样认，
 * 筛任务、查任务都从这里取，别处不另记一份，免得两边叫法走岔。
 */
export const STATUS_ALIASES = Object.freeze({
  open: ['待领'],
  claimed: ['在做'],
  submitted: ['已交'],
  accepted: ['通过'],
  replan: ['要重排'],
  cancelled: ['作废'],
});

/** 英文键、界面叫法、方案叫法都认成英文状态键；认不出的原样回，调用方自己看得出筛不到。 */
export function statusKeyOf(raw) {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (trimmed === '') return '';
  if (Object.hasOwn(STATUS_LABELS, trimmed)) return trimmed;
  const labeled = Object.entries(STATUS_LABELS).find(([, label]) => label === trimmed);
  if (labeled !== undefined) return labeled[0];
  const aliased = Object.entries(STATUS_ALIASES).find(([, names]) => names.includes(trimmed));
  if (aliased !== undefined) return aliased[0];
  return trimmed;
}

/** 领到以后多久没续就算无响应：续租由辅助蜂群的任何一次调用、或派活看到会话还在跑时自动做。 */
export const LEASE_MS = 30 * 60_000;
/** 主会话自己接的活多久没报进展算无响应：它一轮常做一两个小时，比成员宽；到点没报，界面上看得出没人在管了。 */
export const SELF_LEASE_MS = 4 * 60 * 60_000;
/** 会话每 30 秒报一声平安；连着 3 次没报（90 秒）标疑似卡死，文件先不放开，等派活收进程。 */
export const HUNG_AFTER_MS = 90_000;
/** 报过平安的会话也可能是死了：连着 5 分钟一声没报就标无响应、放开文件，别让任务永远挂在进行中。 */
export const HUNG_RELEASE_MS = 5 * 60_000;
/** 报平安只说明进程还在，不等于在干活：领活、报进展、交回这些真动静 5 分钟没有，照样判失联、放开文件。 */
export const REAL_ACTIVITY_LOST_MS = 5 * 60_000;
/** 成员会话 3 分钟没有模型请求、思考或输出事件就判卡住；生成视频这类自带长耗时的模型放到 5 分钟。 */
export const SESSION_IDLE_STUCK_MS = 3 * 60_000;
export const VIDEO_SESSION_IDLE_STUCK_MS = 5 * 60_000;
/** 模型或点名成员带这些字样的是生成类长耗时成员。 */
const VIDEO_MODEL_HINT = /video|视频/iu;
/** 一件活从领走到现在挂了这么久（12 小时）还没交，准是会话死了没人收拾：照样标无响应、放开文件。 */
export const MAX_CLAIM_MS = 12 * 60 * 60_000;
/** 报平安时没给这一步自带的超时就按 10 分钟算；长命令跑自己的超时。 */
export const DEFAULT_DOING_TIMEOUT_MS = 10 * 60_000;
/** 一步最多认多长的声明时限：再长的值不认，免得一个坏值让失联判定永远不触发。 */
const MAX_DOING_TIMEOUT_MS = 30 * 60_000;
/** 会话进程退出时，会话记录最后几行最多留这么多字。 */
export const EXIT_TAIL_LIMIT = 600;
/** 验收不过几次就不再退回原人，等调度换人或拆细（用户 2026-11-28 定的特殊情况表：两次）。 */
export const MAX_REJECTS = 2;
/** 会话起不来、没登录、额度用完、中途崩这类失败，换人换模型重试几次后等调度重排。 */
export const MAX_SESSION_FAILURES = 3;
/** 调度（群里的主脑）多久没动静就在界面上标「主脑不在」：进行中的照做，待验收的排着等它回来验。 */
export const SCHEDULER_AWAY_MS = 30 * 60_000;
/** 在岗指挥多久没动静，别人就能接班：调度工具调用顺带刷新这个时间；5 分钟。 */
export const COMMANDER_IDLE_MS = 5 * 60_000;
/** 标题是任务列表里一行的字，太长折成几行看不清；和界面 new-task.ts 同一个上限。 */
export const TITLE_MAX = 120;
/** 待验收太久没人验，发一次催验事件；不自动放开写范围，改动还在里面。 */
export const REVIEW_NUDGE_MS = 60 * 60_000;
/** 机器能核的件自动通过时每五件抽一件留给主会话：核得了的也不能全信机器，留一份人工看。 */
export const AUTO_ACCEPT_SAMPLE = 5;
/** 改动没并回去时自动再并的间隔：一次比一次等得久，免得一直撞同一个冲突把派活占死。 */
const MERGE_RETRY_WAIT_MS = [30_000, 2 * 60_000, 5 * 60_000, 15 * 60_000, 30 * 60_000];
/** 自动再并的次数上限；用完就停在「已完成、改动没并回去」，等人工出口。 */
const MAX_MERGE_ATTEMPTS = MERGE_RETRY_WAIT_MS.length;
/** 要本人出面的件：任务类型写「等本人」，老数据按标题前缀认；判据和右栏 center-view.ts 的 needsUser 同一套。 */
const NEEDS_USER_TYPE = '等本人';
const NEEDS_USER_PREFIX = /^等本人[：:]\s*/u;
const NEEDS_USER_TITLE = '等本人：';
/** 标成等本人的件标题带上前缀；老数据用半角冒号或已经带了的都不重复加。 */
function withNeedsUserTitle(task) {
  if (task.taskType !== NEEDS_USER_TYPE) return;
  const title = str(task.title);
  task.title = NEEDS_USER_PREFIX.test(title) ? title : NEEDS_USER_TITLE + title;
}
/** 自做打勾的 note 要写提交号（7 位以上十六进制）或文件位置（带扩展名或 /）。 */
function hasCommitOrPath(note) {
  return (
    /[0-9a-fA-F]{7,}/u.test(note) || /(?:\/[\w./-]+|\b[\w.-]+\.[A-Za-z0-9]{1,8}\b)/u.test(note)
  );
}

import { resolve } from 'node:path';
import { diffText, safeRelativePath } from '@feng/contracts';

const FINAL = new Set([STATUS.accepted, STATUS.cancelled]);
/** 占着写范围的状态：进行中和待验收的都占着，验收过了或退回放开前别人不能改同一批文件。 */
const HOLDING = new Set([STATUS.claimed, STATUS.submitted]);
const EDITABLE_FIELDS = [
  'title',
  'goal',
  'repoPath',
  'writeScope',
  'readOnly',
  'steps',
  'verify',
  'stopWhen',
  'notes',
  'dependsOn',
  'order',
  'pinnedMember',
  'sessionPolicy',
  'taskType',
  'moreRounds',
  'heavy',
  'held',
];
const SESSION_POLICIES = new Set(['auto', 'new', 'continue']);

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function strings(value) {
  return Array.isArray(value)
    ? value
        .filter((item) => typeof item === 'string' && item.trim() !== '')
        .map((item) => item.trim())
    : [];
}

/** 报错里说清收到的是什么类型，别让调用方照着「缺步骤」去补。 */
function receivedType(value) {
  if (value === null) return '空值';
  if (Array.isArray(value)) return '数组';
  if (typeof value === 'string') return '字符串';
  if (typeof value === 'number') return '数字';
  if (typeof value === 'boolean') return '布尔值';
  if (typeof value === 'object') return '对象';
  return typeof value;
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

/** 路径统一成正斜杠、去掉开头的 ./ 和结尾的 /、Windows 上不分大小写；空串表示整个仓库。 */
export function normalizeScopePath(path) {
  return String(path)
    .replaceAll('\\', '/')
    .replace(/^\.\/+/u, '')
    .replace(/\/+$/u, '')
    .toLowerCase();
}

/**
 * 整段写这些共享目录会把不相关的活串成一条队（12-04 七个空位只跑一件），必须写到具体文件。
 * 只拦非 container、非 readOnly、非 fromDispatch 的件；老存档 edit 没改范围时照常放过。
 */
const SHARED_SCOPE_DIRS = new Set(['tests', 'tests/unit', 'docs', 'docs/代码结构']);

/** 把一条写范围归成仓库相对路径：绝对路径落在 repoPath 下就削掉前缀，其余照 normalizeScopePath。 */
function toRepoRelativeScope(entry, root) {
  const path = normalizeScopePath(entry);
  if (root !== '' && (path === root || path.startsWith(`${root}/`))) {
    return path === root ? '' : path.slice(root.length + 1);
  }
  return path;
}

/** 把写范围条目归成仓库相对路径并查是不是整段共享目录，是就返回那条原文。 */
function sharedScopeHit(writeScope, repoPath) {
  const root = normalizeScopePath(repoPath ?? '');
  for (const entry of writeScope ?? []) {
    if (SHARED_SCOPE_DIRS.has(toRepoRelativeScope(entry, root))) return entry;
  }
  return null;
}

function within(path, scope) {
  return scope === '' || scope === '*' || path === scope || path.startsWith(`${scope}/`);
}

/** 两份写范围有没有交集：同一个仓库里，一方是另一方本身或上级目录就算撞。 */
export function scopesOverlap(a, b) {
  const root = normalizeScopePath(a.repoPath ?? '');
  if (root !== normalizeScopePath(b.repoPath ?? '')) return false;
  const left = (a.writeScope ?? []).map((entry) => toRepoRelativeScope(entry, root));
  const right = (b.writeScope ?? []).map((entry) => toRepoRelativeScope(entry, root));
  return left.some((x) => right.some((y) => within(x, y) || within(y, x)));
}

/** 改了的文件里，哪些不在写范围内。 */
export function outOfScope(task, changedFiles) {
  const scope = (task.writeScope ?? []).map(normalizeScopePath);
  return changedFiles.filter(
    (file) => !scope.some((entry) => within(normalizeScopePath(file), entry)),
  );
}

/**
 * 交付产物和差异只收派活程序从工作目录核过的；状态机再核一遍相对路径、写范围和实际位置。
 * 老存档／老调用没有这两个字段时按空清单走，验收过的旧任务照样能看。
 */
function deliveryOf(task, record, changedFiles) {
  const root = task.workspace?.path || task.repoPath || '';
  const changed = new Set(changedFiles.map(normalizeScopePath));
  const seen = new Set();
  const artifacts = [];
  for (const item of Array.isArray(record.artifacts) ? record.artifacts : []) {
    if (!isRecord(item)) return { error: '产物清单格式不对' };
    const path = safeRelativePath(str(item.path));
    if (path === '') return { error: '产物路径必须是工作目录内的相对路径' };
    if (seen.has(normalizeScopePath(path))) return { error: `产物重复：${path}` };
    seen.add(normalizeScopePath(path));
    if (!changed.has(normalizeScopePath(path))) return { error: `产物不在改动清单里：${path}` };
    const outside = task.readOnly ? [path] : outOfScope(task, [path]);
    if (outside.length > 0) return { error: `产物不在写范围内：${path}` };
    const expected = resolve(root, ...path.split('/'));
    const absolutePath = str(item.absolutePath);
    if (root === '' || absolutePath === '' || resolve(absolutePath) !== expected) {
      return { error: `产物位置和工作目录不一致：${path}` };
    }
    artifacts.push({
      path,
      absolutePath,
      type: str(item.type) || '文件',
      description: str(item.description) || '程序从工作目录收集的新产物',
    });
  }
  const diffs = {};
  let remaining = 256_000;
  for (const [file, value] of Object.entries(isRecord(record.diffs) ? record.diffs : {})) {
    const path = safeRelativePath(file);
    if (path === '' || !changed.has(normalizeScopePath(path))) {
      return { error: `差异不在改动清单里：${file}` };
    }
    if (typeof value !== 'string') return { error: `差异格式不对：${path}` };
    const limited = diffText(value, remaining);
    diffs[path] = limited.text;
    remaining -= limited.text.length;
  }
  return { artifacts, diffs };
}

/** 编号里的序号（t12 → 12）；不是这种写法的算 0。 */
function seqOfId(id) {
  const match = /^t(\d+)$/u.exec(String(id));
  return match === null ? 0 : Number(match[1]);
}

/** 存档里的「做到哪」：老任务没有这个字段，读成 null。 */
function normalizeProgress(value) {
  if (!isRecord(value) || typeof value.text !== 'string') return null;
  return { text: value.text, at: Number.isFinite(value.at) ? value.at : 0, by: str(value.by) };
}

/** 存档里的「成员递的方案」标记：老任务没有，读成 null；有就留 by／at。 */
function normalizeProposal(value) {
  if (!isRecord(value)) return null;
  return { by: str(value.by), at: Number.isFinite(value.at) ? value.at : 0 };
}

/** 存档里的在岗记录：老存档没有、或字段不对就当空岗；since 丢了按 lastBeatAt 顶上。 */
function normalizeCommander(value) {
  if (!isRecord(value) || typeof value.who !== 'string' || value.who.trim() === '') return null;
  const since = Number.isFinite(value.since) ? value.since : 0;
  return {
    who: value.who,
    since,
    lastBeatAt: Number.isFinite(value.lastBeatAt) ? value.lastBeatAt : since,
  };
}

/** 老存档缺字段兜底：可选/新增的字段补默认值，缺了不崩、还照常能看能派。 */
function normalizeTask(task) {
  const loaded = { ...clone(task) };
  // 字符串字段老任务可能没有：卡片、范围、依赖这些按空读，不影响继续用。
  for (const field of [
    'parentId',
    'title',
    'goal',
    'repoPath',
    'verify',
    'stopWhen',
    'notes',
    'pinnedMember',
    'taskType',
    'versionNote',
    'stuckReason',
    'cancelReason',
    'lastMemberId',
    'lastSessionId',
  ]) {
    if (typeof loaded[field] !== 'string') loaded[field] = '';
  }
  // 标失联时留下的原领取记录：老存档没有就当没留，验收时只按提交号认。
  loaded.lastClaim = isRecord(loaded.lastClaim)
    ? {
        memberId: str(loaded.lastClaim.memberId),
        sessionId: str(loaded.lastClaim.sessionId),
        bySelf: loaded.lastClaim.bySelf === true,
      }
    : null;
  loaded.writeScope = strings(loaded.writeScope);
  loaded.steps = strings(loaded.steps);
  loaded.dependsOn = strings(loaded.dependsOn);
  loaded.failures = Array.isArray(loaded.failures)
    ? loaded.failures.filter((item) => isRecord(item))
    : [];
  // doneBySelf：主会话自己做完直接打勾的（没经成员领和交），报表靠它单独统计，不拉低成员耗时。
  // held：右栏「停下」放回的件停在队里，等人点「接着派」；正常放回是 false。
  for (const field of ['readOnly', 'moreRounds', 'container', 'needsSplit', 'doneBySelf', 'held']) {
    if (typeof loaded[field] !== 'boolean') loaded[field] = false;
  }
  // 重活标记：老存档没有按 null（不表态，派活照文字认）；只认 true/false。
  loaded.heavy = typeof loaded.heavy === 'boolean' ? loaded.heavy : null;
  if (typeof loaded.sessionPolicy !== 'string' || !SESSION_POLICIES.has(loaded.sessionPolicy)) {
    loaded.sessionPolicy = 'auto';
  }
  for (const field of [
    'order',
    'createdAt',
    'updatedAt',
    'version',
    'attempt',
    'activeMs',
    'claimEpoch',
  ]) {
    if (!Number.isFinite(loaded[field])) loaded[field] = 0;
  }
  for (const field of ['startedAt', 'finishedAt', 'segmentStartedAt', 'reviewNudgedAt']) {
    if (loaded[field] !== null && typeof loaded[field] !== 'number') loaded[field] = null;
  }
  // 状态非法值原样保留、不改成 open：改成 open 会被当成能领的派出去重做。
  if (typeof loaded.status !== 'string') loaded.status = '';
  // 老存档没有 claim 字段：当场当成没领，别让取 leaseUntil / memberId 崩。
  // 老的领取记录没有代际号：当成第 task.claimEpoch 代（默认 0），带代际号的迟交回照样拦得住。
  if (loaded.claim == null) loaded.claim = null;
  else if (!Number.isFinite(loaded.claim.claimEpoch)) loaded.claim.claimEpoch = loaded.claimEpoch;
  loaded.progress = normalizeProgress(loaded.progress);
  const proposal = normalizeProposal(loaded.proposal);
  if (proposal === null) delete loaded.proposal;
  else loaded.proposal = proposal;
  for (const field of ['usage', 'merge', 'review', 'workspace', 'submission']) {
    if (!isRecord(loaded[field])) loaded[field] = null;
  }
  return loaded;
}

/**
 * 从存档建任务中心。reservedIds：存档里读不出来的那几件的编号，新任务不许再用，免得盖掉它们。
 * 序号取存的序号和已有编号里最大的那个，存的序号丢了也不会撞号。
 */
export function createCenter(snapshot = {}) {
  const tasks = new Map();
  for (const task of Array.isArray(snapshot.tasks) ? snapshot.tasks : []) {
    if (isRecord(task) && typeof task.id === 'string') {
      tasks.set(task.id, normalizeTask(task));
    }
  }
  const reserved = strings(snapshot.reservedIds);
  const problems = [];
  // 载入时查出来的毛病：状态取值非法、依赖成环。原样保留不改，由 center-service 记进
  // storeProblem 让界面隔离；绝不改成 open，改了就当成能领的误派出去重做。
  for (const task of tasks.values()) {
    const status = typeof task.status === 'string' ? task.status : '';
    if (!Object.values(STATUS).includes(status)) {
      problems.push(
        `任务 ${task.id} 的状态「${status === '' ? '空' : status}」不是任务中心认的，原样保留、不派发`,
      );
    }
    if (makesCycle({ tasks }, task.id, task.dependsOn)) {
      problems.push(`任务 ${task.id} 的依赖成了环，原样保留、不派发`);
    }
  }
  const highest = Math.max(0, ...[...tasks.keys(), ...reserved].map(seqOfId));
  return {
    seq: Math.max(Number.isFinite(snapshot.seq) ? snapshot.seq : 0, highest),
    reservedIds: new Set(reserved),
    tasks,
    paused: snapshot.paused === true,
    pausedBy: typeof snapshot.pausedBy === 'string' ? snapshot.pausedBy : '',
    pausedAt: Number.isFinite(snapshot.pausedAt) ? snapshot.pausedAt : 0,
    schedulerSeenAt: Number.isFinite(snapshot.schedulerSeenAt) ? snapshot.schedulerSeenAt : 0,
    // 机器自动通过的抽样计数：每五件抽一件留给主会话，重启后接着算（存进 meta 那一行）。
    autoAcceptCount:
      Number.isFinite(snapshot.autoAcceptCount) && snapshot.autoAcceptCount > 0
        ? Math.trunc(snapshot.autoAcceptCount)
        : 0,
    // 载入发现的问题；center-service 并进 storeProblem 给界面看，任务本身原样留着。
    problems,
    // 在岗指挥的记录随存档走：重启、重读库后还认得是谁在当指挥。
    commander: normalizeCommander(snapshot.commander),
  };
}

/** 存盘用的整份快照：任务、序号、暂停、调度最后一次露面。 */
export function snapshotOf(center) {
  return {
    seq: center.seq,
    tasks: [...center.tasks.values()].map(clone),
    paused: center.paused,
    pausedBy: center.pausedBy,
    pausedAt: center.pausedAt,
    schedulerSeenAt: center.schedulerSeenAt,
    autoAcceptCount: Number.isFinite(center.autoAcceptCount) ? center.autoAcceptCount : 0,
    commander: center.commander === null ? null : { ...center.commander },
  };
}

function childrenOf(center, id) {
  return [...center.tasks.values()].filter((task) => task.parentId === id);
}

function isLeaf(center, task) {
  return !childrenOf(center, task.id).some((child) => child.status !== STATUS.cancelled);
}

/**
 * 视图要用的两样东西一遍建好：按上级分好的下级（先后和存档里一致）和各状态的件数。
 * 每件都现扫全表的话，件数一多就是平方开销——10 秒一次的刷新会越跑越慢。
 */
function indexForView(center) {
  const children = new Map();
  const counts = Object.fromEntries(Object.keys(STATUS).map((key) => [key, 0]));
  for (const task of center.tasks.values()) {
    const siblings = children.get(task.parentId);
    if (siblings === undefined) children.set(task.parentId, [task]);
    else siblings.push(task);
    // 认不出的状态原样保留但不数：界面只认这几个，别让计数里冒出别的字段。
    if (Object.hasOwn(counts, task.status)) counts[task.status] += 1;
  }
  return { children, counts };
}

/** 这件是不是叶子：带了视图索引就用索引，别处单件调用照旧现扫全表。 */
function leafIn(center, task, viewIndex) {
  if (viewIndex === null) return isLeaf(center, task);
  const children = viewIndex.children.get(task.id);
  return children === undefined || !children.some((child) => child.status !== STATUS.cancelled);
}

function fail(error, extra = {}) {
  return { ok: false, error, events: [], changed: [], ...extra };
}

function done(task, events, changed = [task]) {
  return {
    ok: true,
    error: '',
    task: clone(task),
    events,
    changed: changed.map((item) => item.id),
  };
}

function event(taskId, actor, kind, text, now) {
  return { taskId, actor: actorLabel(actor), kind, text, at: now };
}

function actorLabel(actor) {
  const role = str(actor?.role);
  const member = str(actor?.memberId);
  return member === '' ? role : `${member}（${roleLabel(role)}）`;
}

function roleLabel(role) {
  return role === 'scheduler'
    ? '调度'
    : role === 'executor'
      ? '执行'
      : role === 'dispatcher'
        ? '派活'
        : role === 'user'
          ? '用户'
          : '程序';
}

/**
 * 只有调度能改任务；派活程序替辅助蜂群领、续、交、报失败。角色由 MCP 按会话定：
 * 任务中心派出去的会话只拿辅助蜂群工具，调度身份是群里的主脑，谁当主脑在建群时选。
 */
function checkRole(center, actor, allowed) {
  const role = str(actor?.role);
  if (!allowed.includes(role)) {
    return `${roleLabel(role)}不能做这件事，只有${allowed.map(roleLabel).join('、')}能做`;
  }
  return '';
}

/** 主脑露面：只有调度角色算。只查不写的动作（列板、翻已结束的页、按编号查）也走这里，界面才不误标「主脑不在」。 */
export function touchScheduler(center, actor, now) {
  if (str(actor?.role) === 'scheduler') center.schedulerSeenAt = now;
}

/** 在岗记录的对外形状：空岗回 null，否则拷一份，免得调用方改到内部对象。 */
function commanderBrief(center) {
  return center.commander === null ? null : { ...center.commander };
}

/** 能不能接班：空岗、或原指挥超过 COMMANDER_IDLE_MS 没动静才行。 */
function commanderIdle(center, now) {
  return center.commander === null || now - center.commander.lastBeatAt >= COMMANDER_IDLE_MS;
}

/**
 * 登记当指挥：空岗、或原指挥 5 分钟没动静才接得住；force:true 可强行接管。
 * who 是在岗者的名字，空的按调用方身份顶上；接岗时 since 和最后一次动静都从现在算。
 */
export function commanderTake(center, actor, input, now) {
  const record = isRecord(input) ? input : {};
  const rawWho = str(record['who']);
  const who = rawWho === '' ? str(actor?.memberId) || str(actor?.role) || '指挥' : rawWho;
  const current = center.commander;
  const force = record['force'] === true;
  if (current !== null && !commanderIdle(center, now) && !force) {
    const left = Math.max(0, COMMANDER_IDLE_MS - (now - current.lastBeatAt));
    return {
      ok: false,
      error: `现在由 ${current.who} 当指挥，${Math.ceil(left / 1000)} 秒没动静后才能接班；确要接管传 force:true`,
      events: [],
      changed: [],
    };
  }
  center.commander = { who, since: now, lastBeatAt: now };
  const text =
    force && current !== null ? `${who} 强行接班（原指挥 ${current.who}）` : `${who} 登记当指挥`;
  return {
    ok: true,
    error: '',
    events: [event('', actor, 'commander_take', text, now)],
    changed: [],
    commander: commanderBrief(center),
  };
}

/** 交出指挥岗：没人在岗是空操作；给了 who 就只认这个人交，免得别人替你放。 */
export function commanderRelease(center, actor, input, now) {
  const record = isRecord(input) ? input : {};
  const who = str(record['who']);
  const current = center.commander;
  if (current === null) {
    return { ok: true, error: '', events: [], changed: [], note: '现在没人在岗' };
  }
  if (who !== '' && who !== current.who) {
    return {
      ok: false,
      error: `现在在岗的是 ${current.who}，不是 ${who}，放不了岗`,
      events: [],
      changed: [],
    };
  }
  center.commander = null;
  return {
    ok: true,
    error: '',
    events: [event('', actor, 'commander_release', `${current.who} 交出指挥岗`, now)],
    changed: [],
    note: `${current.who} 已交出指挥岗`,
  };
}

/**
 * 在岗者调调度工具时顺带刷新动静：who 对得上当前在岗的人才刷；
 * 没给 who 就刷当前在岗的。不当指挥的人调工具不替别人续命，5 分钟后照样能被接班。
 */
export function commanderBeat(center, actor, input, now) {
  const record = isRecord(input) ? input : {};
  const who = str(record['who']);
  const current = center.commander;
  if (current === null || (who !== '' && who !== current.who)) {
    return { ok: true, error: '', events: [], changed: [], beat: false };
  }
  current.lastBeatAt = now;
  return {
    ok: true,
    error: '',
    events: [],
    changed: [],
    beat: true,
    commander: commanderBrief(center),
  };
}

/** 依赖成不成环：从新依赖出发顺着依赖往下走，走回自己就是环。 */
function makesCycle(center, taskId, dependsOn) {
  const seen = new Set();
  const stack = [...dependsOn];
  while (stack.length > 0) {
    const id = stack.pop();
    if (id === taskId) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    stack.push(...(center.tasks.get(id)?.dependsOn ?? []));
  }
  return false;
}

/** 顺着 dependsOn 从 fromId 走，能不能到 targetId：直接依赖或隔几层都算。 */
function dependsReaches(center, fromId, targetId) {
  const seen = new Set();
  const stack = [...(center.tasks.get(fromId)?.dependsOn ?? [])];
  while (stack.length > 0) {
    const id = stack.pop();
    if (id === targetId) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    stack.push(...(center.tasks.get(id)?.dependsOn ?? []));
  }
  return false;
}

/** 新发的件和板上没结束、也没用 dependsOn 排过先后的件，写范围撞在哪几件。 */
function overlappingUnrelated(center, task) {
  if (task.container || task.readOnly) return [];
  const overlaps = [];
  for (const other of center.tasks.values()) {
    if (other.id === task.id || FINAL.has(other.status)) continue;
    if (!scopesOverlap(task, other)) continue;
    if (dependsReaches(center, task.id, other.id) || dependsReaches(center, other.id, task.id)) {
      continue;
    }
    overlaps.push({ id: other.id, title: other.title, status: other.status });
  }
  return overlaps;
}

/**
 * 缺目标、步骤、怎么验，或改代码却没写范围，就不让发布：需求含糊先问清楚再派
 * （用户 2026-11-28 的派活设置：思考能力很弱的模型照着也能做好）。
 */
function missingFields(task) {
  const missing = [];
  if (task.title === '') missing.push('标题');
  if (task.goal === '') missing.push('要做成什么');
  if (task.steps.length === 0) missing.push('步骤');
  if (task.verify === '') missing.push('怎么验');
  if (!task.readOnly && task.writeScope.length === 0)
    missing.push('改哪些文件（只读的活写 readOnly）');
  return missing;
}

/**
 * 卡里不许写人称和来历：发布、改卡都查标题、目标、步骤、补充、验收。
 * 只拦两类：第一二人称（你、您、我、咱）和第三人称（他、她）；引述用户原话的来历句式（用户说、用户要、用户定、用户原话、原话：、用户 2026- 这类）。产品里把用户当使用者的写法（「用户点开浮层」）放行。反引号包的代码、路径里的字不算；「自我」「其他」「其它」「他人」「吉他」「原话出处」里的字也不算。
 */
const VOICE_FIELDS = [
  ['title', '标题'],
  ['goal', '目标'],
  ['steps', '步骤'],
  ['notes', '补充'],
  ['verify', '验收'],
];
/** 去掉反引号里的代码和路径，剩下的才查人称和来历。 */
function withoutCodeAndPaths(text) {
  return String(text)
    .replace(/`+[\s\S]*?`+/gu, '')
    .replace(/[^\s，。；：、（）「」]*[/\\][^\s，。；：、（）「」]*/gu, '')
    .replace(/\b[\w-]+\.[A-Za-z0-9]{1,8}\b/gu, '');
}
/** 人称：第一二人称代词和第三人称的字。 */
const PERSON_WORDS = ['您', '你', '咱', '我', '他', '她'];
/** 来历：把用户当外人引述的句式，和带日期的「用户 2026-」。单写「用户」是产品里的人，不算。 */
const SOURCE_PATTERNS = [
  [/用户\s*原话/u, '用户原话'],
  [/用户\s*说/u, '用户说'],
  [/用户\s*要/u, '用户要'],
  [/用户\s*定/u, '用户定'],
  [/原话\s*[：:「]/u, '原话：'],
  [/[（(]\s*用户\s*20/u, '（用户 20'],
  [/用户\s*20\d{2}/u, '用户 20xx'],
];
/** 这段文字里命中的人称/来历的词；先剥掉词里带这些字、整词不算的那些，再查。 */
function voiceWords(text) {
  const clean = withoutCodeAndPaths(text)
    .replaceAll('自我', '')
    .replaceAll('其他', '')
    .replaceAll('其它', '')
    .replaceAll('他人', '')
    .replaceAll('吉他', '')
    .replaceAll('原话出处', '');
  const hits = new Set();
  for (const word of PERSON_WORDS) if (clean.includes(word)) hits.add(word);
  for (const [pattern, label] of SOURCE_PATTERNS) if (pattern.test(clean)) hits.add(label);
  return [...hits];
}
/**
 * 口吻校验：返回报错串，干净就返回空串。onlyFields 给了就只查这些字段（改卡只查这次改的），
 * 不给就五个都查（发布）。报错写明哪个字段、命中哪几个字，调用方照着改。
 */
function checkCardVoice(task, onlyFields) {
  const problems = [];
  for (const [field, label] of VOICE_FIELDS) {
    if (onlyFields && !onlyFields.includes(field)) continue;
    const value = task[field];
    const parts = Array.isArray(value) ? value : [value];
    const hits = new Set();
    for (const part of parts) for (const word of voiceWords(part)) hits.add(word);
    if (hits.size > 0) problems.push(`${label}里写了「${[...hits].join('」「')}」`);
  }
  return problems.length === 0 ? '' : `任务卡不许有人称和来历：${problems.join('；')}`;
}

function applyFields(task, input) {
  // 重活标记只收 true/false：写成别的当场报，别静默当成没表态。
  if ('heavy' in input && input.heavy !== undefined && typeof input.heavy !== 'boolean') {
    return '重活标记（heavy）只能写 true 或 false';
  }
  for (const field of EDITABLE_FIELDS) {
    if (!(field in input)) continue;
    const value = input[field];
    if (value === undefined) continue;
    if (field === 'writeScope' || field === 'steps' || field === 'dependsOn') {
      // 字段在但类型不对就直接说类型，别先转成空数组再让 missingFields 报缺什么。
      if (!Array.isArray(value)) return `${field} 要写成字符串数组，收到的是${receivedType(value)}`;
      task[field] = strings(value);
    } else if (
      field === 'readOnly' ||
      field === 'moreRounds' ||
      field === 'heavy' ||
      field === 'held'
    ) {
      if (typeof value !== 'boolean')
        return `${field} 要写成 true 或 false，收到的是${receivedType(value)}`;
      task[field] = value;
    } else if (field === 'order') {
      task.order = Number.isFinite(value) ? value : task.order;
    } else if (field === 'sessionPolicy') {
      task.sessionPolicy = SESSION_POLICIES.has(value) ? value : 'auto';
    } else {
      task[field] = str(value);
    }
  }
  return '';
}

function checkDependsOn(center, task) {
  for (const id of task.dependsOn) {
    if (id === task.id) return '不能依赖自己';
    if (!center.tasks.has(id)) return `依赖的任务 ${id} 不存在`;
  }
  if (makesCycle(center, task.id, task.dependsOn)) return '依赖成了环：顺着依赖走会走回这件';
  return '';
}

/** publish 和 propose 共用：组装并登记一件任务，差别只在谁能调、要不要挂 proposal。 */
function publishAs(center, actor, input, now, allowed, proposal) {
  const denied = checkRole(center, actor, allowed);
  if (denied !== '') return fail(denied);
  const record = isRecord(input) ? input : {};
  // 派活程序双写记的几笔（input 带 fromDispatch）不代表主脑在场：
  // 主会话其实不在，别把 schedulerSeenAt 刷新，界面才照实显示「主脑不在」。
  if (record.fromDispatch !== true) touchScheduler(center, actor, now);
  const parentId = str(record.parentId);
  const parent = parentId === '' ? null : (center.tasks.get(parentId) ?? null);
  if (parentId !== '' && parent === null) return fail(`上级任务 ${parentId} 不存在`);
  if (parent !== null && FINAL.has(parent.status)) {
    return fail(`上级任务已经${STATUS_LABELS[parent.status]}，不能往下拆`);
  }
  if (parent !== null && HOLDING.has(parent.status)) {
    return fail('上级任务正有人在做，先取消它或等交回，再往下拆');
  }
  // 校验全过了才推序号，发布失败的别把号吃掉；显式给的编号照用，mcp-… 这种非 tN 的也收。
  const nextSeq = center.seq + 1;
  const task = {
    id: str(record.id) || `t${nextSeq}`,
    parentId,
    title: '',
    goal: '',
    repoPath: parent?.repoPath ?? '',
    writeScope: [],
    readOnly: false,
    steps: [],
    verify: '',
    stopWhen: '',
    notes: '',
    dependsOn: [],
    order: nextSeq,
    pinnedMember: '',
    sessionPolicy: 'auto',
    taskType: '未分类',
    moreRounds: false,
    heavy: null,
    held: false,
    status: STATUS.open,
    version: 1,
    versionNote: '',
    attempt: 0,
    failures: [],
    claim: null,
    progress: null,
    workspace: null,
    merge: null,
    lastMemberId: '',
    lastSessionId: '',
    lastClaim: null,
    submission: null,
    review: null,
    reviewNudgedAt: null,
    stuckReason: '',
    cancelReason: '',
    createdAt: now,
    updatedAt: now,
    startedAt: null,
    finishedAt: null,
    segmentStartedAt: null,
    activeMs: 0,
    usage: {
      input: 0,
      contextSize: 0,
      cost: 0,
      currency: '',
      tokenReported: false,
      costReported: false,
      estimated: false,
    },
  };
  if (center.tasks.has(task.id) || center.reservedIds?.has(task.id)) {
    return fail(`任务编号 ${task.id} 已经有了`);
  }
  const badField = applyFields(task, record);
  if (badField !== '') return fail(badField);
  withNeedsUserTitle(task);
  // 标题超长单独报错，别塞进 missingFields 拼成「缺标题太长」；界面和状态机用同一个上限。
  if ([...task.title].length > TITLE_MAX) {
    return fail(`标题最多 ${TITLE_MAX} 个字，多的写进补充说明`);
  }
  const container = record.container === true;
  if (!container && !task.readOnly && record.fromDispatch !== true) {
    const broad = sharedScopeHit(task.writeScope, task.repoPath);
    if (broad !== null) return fail(`写范围要写到具体文件，不能写整个共享目录「${broad}」`);
  }
  const voiceBad = checkCardVoice(task);
  if (voiceBad !== '') return fail(voiceBad);
  const missing = missingFields(task);
  // 界面（用户身份）发来的只要求写标题：目标、步骤、怎么验、写范围写得粗的先进待主助手拆，
  // 标 needsSplit、状态照常待领，但派活程序不自动派它，等主助手补全。
  const rough = str(actor?.role) === 'user' && !container && task.title !== '';
  // 有下级的上级任务只是个分组，不领不做，不要求步骤和怎么验；最小的那层才要写全。
  if (!container && missing.length > 0 && !rough) {
    return fail(`任务写得不够清楚，不能发布：缺${missing.join('、')}；补齐这些再发布`);
  }
  task.container = container;
  task.needsSplit = rough && missing.length > 0;
  if (proposal) task.proposal = { by: str(actor?.memberId), at: now };
  const cycle = checkDependsOn(center, task);
  if (cycle !== '') return fail(cycle);
  center.tasks.set(task.id, task);
  // 同一批文件上已经排着别的活、又没用 dependsOn 排先后：发布照常成功，只把撞的那几件带回去提醒。
  const overlaps = overlappingUnrelated(center, task);
  // 显式 tN 的编号把序号推到它后面：以后自动编号不会撞上去，撞一次就报错停一次的老毛病没了（Z10）。
  center.seq = Math.max(nextSeq, seqOfId(task.id));
  const events = [
    event(
      task.id,
      actor,
      proposal ? 'proposed' : 'published',
      `${proposal ? '提出' : '发布'}「${task.title}」`,
      now,
    ),
  ];
  if (parent !== null && parent.status === STATUS.open && !parent.container) {
    parent.container = true;
    parent.updatedAt = now;
    events.push(event(parent.id, actor, 'split', `拆出下级「${task.title}」`, now));
    return { ...done(task, events, [task, parent]), overlaps };
  }
  return { ...done(task, events), overlaps };
}

export function publish(center, actor, input, now) {
  // 界面也发任务：界面发来的命令按用户身份走，写得粗的标 needsSplit 等主助手拆。
  return publishAs(center, actor, input, now, ['scheduler', 'user'], false);
}

/** 成员（和主脑）递方案：登记成任务但挂着 proposal，主脑 approveProposal 点头前领不了。 */
export function propose(center, actor, input, now) {
  return publishAs(center, actor, input, now, ['member', 'scheduler'], true);
}

export function approveProposal(center, actor, input, now) {
  const denied = checkRole(center, actor, ['scheduler']);
  if (denied !== '') return fail(denied);
  touchScheduler(center, actor, now);
  const task = center.tasks.get(str(input?.taskId));
  if (task === undefined) return fail('任务不存在');
  if (!task.proposal) return fail('这件不是待点头的方案');
  delete task.proposal;
  task.updatedAt = now;
  return done(task, [
    event(task.id, actor, 'proposal-approved', `主助手同意「${task.title}」`, now),
  ]);
}

export function edit(center, actor, input, now) {
  const denied = checkRole(center, actor, ['scheduler']);
  if (denied !== '') return fail(denied);
  touchScheduler(center, actor, now);
  const record = isRecord(input) ? input : {};
  const task = center.tasks.get(str(record.taskId));
  if (task === undefined) return fail(`找不到任务 ${str(record.taskId)}`);
  if (FINAL.has(task.status)) return fail(`这件已经${STATUS_LABELS[task.status]}，不能再改`);
  // 待验收却没领取记录：退回那一步会拼出缺 memberId 的残缺 claim，先拦住让调度放回队里。
  if (task.status === STATUS.submitted && task.claim == null) {
    return fail('这件待验收但没有领取记录，先放回队里再改');
  }
  const note = str(record.note);
  if (note === '') return fail('改任务要写一句改了什么，交回时要拿它告诉辅助蜂群');
  if (!isRecord(record.changes) || !EDITABLE_FIELDS.some((field) => field in record.changes)) {
    return fail('没写要改什么：改的字段放进 changes');
  }
  const changes = record.changes;
  const next = clone(task);
  const wasHeld = task.held === true;
  const holdChanged = 'held' in changes && changes.held !== undefined;
  const badField = applyFields(next, changes);
  if (badField !== '') return fail(badField);
  withNeedsUserTitle(next);
  // 只在真改了标题时查长度：老存档里的超长标题不动它就不锁死。
  if ('title' in changes && [...next.title].length > TITLE_MAX) {
    return fail(`标题最多 ${TITLE_MAX} 个字，多的写进补充说明`);
  }
  // 只在真改了写范围时拦共享目录：老存档里的 ['docs']/['*'] 不动它就不锁死。
  if (
    'writeScope' in changes &&
    !next.container &&
    !next.readOnly &&
    record.fromDispatch !== true
  ) {
    const broad = sharedScopeHit(next.writeScope, next.repoPath);
    if (broad !== null) return fail(`写范围要写到具体文件，不能写整个共享目录「${broad}」`);
  }
  const voiceBad = checkCardVoice(next, Object.keys(changes));
  if (voiceBad !== '') return fail(voiceBad);
  const missing = next.container ? [] : missingFields(next);
  if (missing.length > 0) return fail(`改完还缺${missing.join('、')}，不能这样改`);
  const cycle = checkDependsOn(center, next);
  if (cycle !== '') return fail(cycle);
  if (HOLDING.has(task.status) && next.claim !== null) {
    // 别人正在做：新范围撞上别的进行中的活就不让改，免得两个人改同一批文件。
    const clash = [...center.tasks.values()].find(
      (other) => other.id !== task.id && HOLDING.has(other.status) && scopesOverlap(next, other),
    );
    if (clash !== undefined) return fail(`改后的写范围在进行中的「${clash.title}」撞了`);
  }
  Object.assign(task, next, {
    version: task.version + 1,
    versionNote: note,
    updatedAt: now,
    // 主助手补全了步骤、怎么验、写范围：不再待拆，派活程序可以自动派了。
    needsSplit: false,
    // 改过的件不再默认「停下等人接着派」：没明说要继续停就清掉，照常排队。
    held: holdChanged ? next.held : false,
  });
  const events = [event(task.id, actor, 'edited', `改成第 ${task.version} 版：${note}`, now)];
  if (holdChanged && wasHeld && task.held === false) {
    events.push(event(task.id, actor, 'released', '接着派：清掉停住，照常排队', now));
  }
  if (
    task.status === STATUS.stuck ||
    task.status === STATUS.replan ||
    task.status === STATUS.lost
  ) {
    // 调度改写完（拆细、补位置），放回队里等人领。
    task.status = STATUS.open;
    task.claim = null;
    events.push(event(task.id, actor, 'requeued', '改写后放回队里', now));
  } else if (task.status === STATUS.submitted) {
    // 交上来的是旧版本：退回原人原会话，照新版本补做。
    task.status = STATUS.claimed;
    task.claim = { ...task.claim, version: task.version, leaseUntil: now + LEASE_MS };
    events.push(
      event(
        task.id,
        actor,
        'returned_stale',
        `需求改了，退回照第 ${task.version} 版补做：${note}`,
        now,
      ),
    );
  }
  // 主会话最后一轮做完时把「还有下一轮」改回 false：下级已经全通过，就当场按同样的规则收掉。
  if (task.moreRounds !== true) {
    const settled = settleFrom(center, task, actor, now);
    events.push(...settled.events);
    return done(task, events, [task, ...settled.changed]);
  }
  return done(task, events);
}

export function cancel(center, actor, input, now) {
  const denied = checkRole(center, actor, ['scheduler', 'user']);
  if (denied !== '') return fail(denied);
  const record = isRecord(input) ? input : {};
  // 派活程序双写记的几笔（input 带 fromDispatch）不代表主脑在场。
  if (record.fromDispatch !== true) touchScheduler(center, actor, now);
  const task = center.tasks.get(str(record.taskId));
  if (task === undefined) return fail(`找不到任务 ${str(record.taskId)}`);
  const reason = str(record.reason);
  if (reason === '') return fail('取消要写原因');
  if (task.status === STATUS.accepted) return fail('已经验收通过的不能取消');
  const isUser = str(actor?.role) === 'user';
  if (isUser) {
    // 界面右栏只给排队中和卡住的件取消；进行中、待验收的不从这里取消。
    if (![STATUS.open, STATUS.stuck, STATUS.replan, STATUS.lost].includes(task.status)) {
      return fail('进行中和待验收的件不能在这里取消');
    }
    // 有下级的是分组，界面不许整组取消，去对话里让主助手做。
    if (childrenOf(center, task.id).length > 0) {
      return fail('有下级，去对话里让主助手取消');
    }
  }
  const changed = [];
  const events = [];
  const stack = [task];
  while (stack.length > 0) {
    const item = stack.pop();
    stack.push(...childrenOf(center, item.id));
    if (FINAL.has(item.status)) continue;
    closeSegment(item, now);
    item.status = STATUS.cancelled;
    item.finishedAt = now;
    item.cancelReason = reason;
    item.claim = null;
    item.updatedAt = now;
    changed.push(item);
    events.push(
      event(
        item.id,
        actor,
        'cancelled',
        item === task ? `取消：${reason}` : `上级取消，跟着取消`,
        now,
      ),
    );
  }
  return done(task, events, changed);
}

/** 改动算并完了：并回去了，或者明说了不再自动并（交给人手工处理）。 */
function mergeSettled(task) {
  const status = task.merge == null ? 'merged' : task.merge.status;
  return status === 'merged' || status === 'abandoned';
}

/** 并回失败过几次：老存档没这项按 0 算。 */
function mergeAttemptsOf(task) {
  return Number.isFinite(task.merge?.attempts) ? task.merge.attempts : 0;
}

/**
 * 这件算不算彻底做完：通过了，改动也并回去了（没有工作副本的不用并）；上级要下级都做完。
 * 排在它后面的要等到这一步，免得从还没并进改动的旧代码上接着做。
 */
function settled(center, task) {
  if (task === undefined || task.status !== STATUS.accepted) return false;
  if (!mergeSettled(task)) return false;
  return childrenOf(center, task.id).every(
    (child) => child.status === STATUS.cancelled || settled(center, child),
  );
}

/**
 * 只查依赖有没有做完：给 startBySelf 和 accept(selfHeld) 用。
 * 不套 blockedReason——暂停、进行中、有下级、写范围被占都挡不住主会话自己做的活，
 * 但前面的依赖确实没做完（或作废了）就是没做完，自接也得等。
 */
function unmetDependencies(center, task) {
  return task.dependsOn.filter((id) => !settled(center, center.tasks.get(id)));
}

/**
 * 排队为什么还没开始，按种类给：kind 和 blockedReason 的拦截顺序一致，
 * refs 是卡住它的那几件（依赖没做完的、作废的依赖、占着文件的那件）。
 * 不看 paused：暂停是整个任务中心的状态，不是某一件自己的原因，右栏另说。
 * viewIndex 是 viewCenter 一次建好的上级索引；别处单件调用不传，照旧现扫全表。
 */
export function blockedDetail(center, task, memberId = '', viewIndex = null) {
  if (task.proposal) return { kind: 'proposal', refs: [] };
  if (task.status !== STATUS.open) return { kind: '', refs: [] };
  if (task.container || !leafIn(center, task, viewIndex)) {
    return { kind: 'container', refs: [] };
  }
  if (task.pinnedMember !== '' && memberId !== '' && task.pinnedMember !== memberId) {
    return { kind: 'pinned', refs: [] };
  }
  const voided = task.dependsOn.filter((id) => center.tasks.get(id)?.status === STATUS.cancelled);
  if (voided.length > 0) return { kind: 'voidedDependency', refs: refsOf(center, voided) };
  const waiting = task.dependsOn.filter((id) => !settled(center, center.tasks.get(id)));
  if (waiting.length > 0) return { kind: 'dependency', refs: refsOf(center, waiting) };
  const clash = [...center.tasks.values()].find(
    (other) => other.id !== task.id && HOLDING.has(other.status) && scopesOverlap(task, other),
  );
  if (clash !== undefined) return { kind: 'scope', refs: [{ id: clash.id, title: clash.title }] };
  return { kind: '', refs: [] };
}

/** 任务编号换成 { id, title }：缺了的那件标题给空串，右栏退回用编号。 */
function refsOf(center, ids) {
  return ids.map((id) => ({ id, title: center.tasks.get(id)?.title ?? '' }));
}

/**
 * 依赖都做完了、写范围没被占、没暂停、点名点的是它，才轮得到它领。
 * viewIndex 同 blockedDetail：viewCenter 传建好的索引，别处不传就现扫。
 */
export function blockedReason(center, task, memberId = '', viewIndex = null) {
  return blockedReasonOf(center, task, memberId, viewIndex, false);
}

/** 要本人出面的件：只有本人处理，不派给成员。判据和右栏 center-view.ts 的 needsUser 一样。 */
function needsUser(task) {
  return task.taskType === NEEDS_USER_TYPE || NEEDS_USER_PREFIX.test(str(task.title));
}

/**
 * blockedReason 的本体：manual 是点名领（用户或主助手按编号点名要它做，见 claim 的 manual）。
 * 等本人的件只留在右栏「等你处理」：自动派件的选件、列候选、成员自己领都挡，点名领的照样能领。
 */
function blockedReasonOf(center, task, memberId, viewIndex, manual) {
  if (task.proposal) return '成员提出的，等主助手同意后才能接手';
  if (task.status !== STATUS.open) return STATUS_LABELS[task.status];
  // 停下放回的件停在队里等人点「接着派」：自动派活的选件和领件都跳过它。
  if (task.held) return '已停下，点接着派再派';
  if (needsUser(task) && !manual) return '等本人处理';
  if (task.container || !leafIn(center, task, viewIndex)) return '有下级，领下级';
  if (task.needsSplit) return '等主助手补步骤';
  if (task.pinnedMember !== '' && memberId !== '' && task.pinnedMember !== memberId) {
    return `点名给 ${task.pinnedMember}`;
  }
  const voided = task.dependsOn.filter((id) => center.tasks.get(id)?.status === STATUS.cancelled);
  if (voided.length > 0) {
    return `前面的 ${voided.join('、')} 取消了，等主助手改掉这条依赖或一起取消`;
  }
  const waiting = task.dependsOn.filter((id) => !settled(center, center.tasks.get(id)));
  if (waiting.length > 0) return `等前面的 ${waiting.join('、')} 通过并把改动并回去`;
  const clash = [...center.tasks.values()].find(
    (other) => other.id !== task.id && HOLDING.has(other.status) && scopesOverlap(task, other),
  );
  if (clash !== undefined) return `文件被「${clash.title}」占着`;
  // 依赖、写范围、点名都查过没有原因，暂停开着才说「待恢复安排」。
  return center.paused ? '待恢复安排' : '';
}

function sortedOpen(center) {
  return [...center.tasks.values()]
    .filter((task) => task.status === STATUS.open)
    .sort((a, b) => a.order - b.order || a.createdAt - b.createdAt);
}

/**
 * 刚验收完的这件之后，哪件接着在同一个会话里做：排在它后面（依赖它）、轮得到这个成员、调度没要新会话。
 * 「接着」（continue）一律接；「看情况」（auto）要同一个仓库、都只读或写同一批文件，上下文缓存才用得上。
 */
export function followUpOf(center, taskId, memberId) {
  const finished = center.tasks.get(taskId);
  if (finished === undefined || finished.status !== STATUS.accepted) return null;
  const sameRepo = (task) =>
    normalizeScopePath(task.repoPath) === normalizeScopePath(finished.repoPath);
  // 换了仓库就不接：会话的工作目录还在上一个仓库里。
  const reusable = (task) =>
    sameRepo(task) &&
    (task.sessionPolicy === 'continue' ||
      (task.readOnly && finished.readOnly) ||
      scopesOverlap(task, finished));
  return (
    sortedOpen(center).find(
      (task) =>
        task.dependsOn.includes(taskId) &&
        task.sessionPolicy !== 'new' &&
        blockedReason(center, task, memberId) === '' &&
        !task.failures.some((failure) => failure.memberId === memberId && failure.final) &&
        reusable(task),
    ) ?? null
  );
}

/**
 * 领一件：派活程序替成员领。同一个会话手上有活就不能再领。
 * 入参带 manual:true 的是点名派（用户或主助手按编号点名要它做），暂停只挡自动派，不挡这一种。
 */
export function claim(center, actor, input, now) {
  const denied = checkRole(center, actor, ['dispatcher']);
  if (denied !== '') return fail(denied);
  const record = isRecord(input) ? input : {};
  const memberId = str(record.memberId) || str(actor?.memberId);
  const sessionId = str(record.sessionId);
  if (memberId === '') return fail('领任务要说是谁');
  const manual = record.manual === true;
  if (center.paused && !manual) return fail('自动派给成员关着，先不领');
  // 手动派的按「没暂停」查原因：依赖没做完、写范围撞车这些照旧挡，只是不再盖成「待恢复安排」。
  const gate = manual && center.paused ? { ...center, paused: false } : center;
  // 同一件已经被这个人这个会话领下了（回执丢了重发、管道重放、命令重试）：照成功回并续上租约。
  // 回「手上还有别的活」会让调用方以为没领上，再把活放回队里，那件就永远挂在排队中、谁也看不到是谁领的。
  const again = str(record.taskId) === '' ? undefined : center.tasks.get(str(record.taskId));
  if (
    again !== undefined &&
    again.status === STATUS.claimed &&
    sessionId !== '' &&
    again.claim?.memberId === memberId &&
    again.claim?.sessionId === sessionId
  ) {
    again.claim.leaseUntil = now + LEASE_MS;
    markRealActivity(again.claim, now);
    again.updatedAt = now;
    return done(again, []);
  }
  const holding = [...center.tasks.values()].find(
    (task) =>
      task.status === STATUS.claimed &&
      task.claim?.memberId === memberId &&
      sessionId !== '' &&
      task.claim?.sessionId === sessionId,
  );
  if (holding !== undefined) return fail(`手上还有「${holding.title}」，先交了再领下一件`);
  const avoid = new Set(strings(record.avoidTaskIds));
  const wanted = str(record.taskId);
  const candidates =
    wanted === '' ? sortedOpen(center) : [center.tasks.get(wanted)].filter(Boolean);
  const task = candidates.find(
    (item) =>
      !avoid.has(item.id) &&
      blockedReasonOf(gate, item, memberId, null, manual) === '' &&
      !item.failures.some((failure) => failure.memberId === memberId && failure.final === true),
  );
  if (task === undefined) {
    if (wanted !== '' && candidates[0] !== undefined) {
      return fail(
        `领不了：${blockedReasonOf(gate, candidates[0], memberId, null, manual) || '这个成员在这件上失败过'}`,
      );
    }
    return fail('没有能领的', { empty: true });
  }
  task.status = STATUS.claimed;
  if (task.startedAt === null) task.startedAt = now;
  task.segmentStartedAt = now;
  // 每领一次代际号加一：旧会话迟到的交回、放回、报失败带着旧号，一律不算数。
  task.claimEpoch = (Number.isFinite(task.claimEpoch) ? task.claimEpoch : 0) + 1;
  task.claim = {
    memberId,
    sessionId,
    claimEpoch: task.claimEpoch,
    version: task.version,
    claimedAt: now,
    leaseUntil: now + LEASE_MS,
    lastRealAt: now,
    model: str(record.model),
    worktreePath: str(record.worktreePath),
  };
  task.lastMemberId = memberId;
  task.lastSessionId = sessionId;
  task.updatedAt = now;
  return done(task, [event(task.id, actor, 'claimed', `${memberId} 领走`, now)]);
}

/**
 * 主会话（Claude、Antigravity 这类直接和用户对话的）自己接下一件：标成「进行中」并写明是谁，
 * 别的成员就领不到它，也领不到写范围撞上的活；再调一次就是报一声进展、续上。
 * 用户 2026-12-02：「以后所有AI做任务都要跟着任务中心来，并且要有及时跟进每个任务的状态，免得不同AI执行的时候产生冲突或造成误导。」
 * 暂停只挡成员自动领，不挡主会话自己做。做完用 accept 带 note 打勾，做不下去用 reassign 放回队里。
 */
export function startBySelf(center, actor, input, now) {
  const denied = checkRole(center, actor, ['scheduler']);
  if (denied !== '') return fail(denied);
  touchScheduler(center, actor, now);
  const record = isRecord(input) ? input : {};
  const task = center.tasks.get(str(record.taskId));
  if (task === undefined) return fail(`找不到任务 ${str(record.taskId)}`);
  const who = str(record.who) || str(actor?.memberId) || '主助手';
  const note = str(record.note);
  if (task.status === STATUS.claimed && task.claim?.bySelf === true) {
    if (task.claim.memberId !== who) return fail(`这件是 ${task.claim.memberId} 在做，不是 ${who}`);
    const sessionId = str(record.sessionId);
    // 补派另起了会话：按新一轮领取，版本对齐当前卡，旧会话的迟到交回由代际号挡住。
    if (sessionId !== '' && sessionId !== task.claim.sessionId) {
      task.claimEpoch = (Number.isFinite(task.claimEpoch) ? task.claimEpoch : 0) + 1;
      task.claim = {
        ...task.claim,
        sessionId,
        claimEpoch: task.claimEpoch,
        version: task.version,
        claimedAt: now,
        leaseUntil: now + SELF_LEASE_MS,
        lastRealAt: now,
      };
      task.updatedAt = now;
      if (note !== '') task.progress = { text: note, at: now, by: who };
      const text = note === '' ? `${who} 用新会话接着做` : `${who} 用新会话接着做：${note}`;
      return done(task, [event(task.id, actor, 'claimed', text, now)]);
    }
    // 主会话的会话号经这里补上（派活只听得到会话号、拿不到 startBySelf 的返回时用）。
    if (sessionId !== '') task.claim.sessionId = sessionId;
    task.claim.leaseUntil = now + SELF_LEASE_MS;
    markRealActivity(task.claim, now);
    task.updatedAt = now;
    if (note !== '') task.progress = { text: note, at: now, by: who };
    const progress = note === '' ? [] : [event(task.id, actor, 'progress', `${who}：${note}`, now)];
    return done(task, progress);
  }
  if (![STATUS.open, STATUS.lost, STATUS.stuck, STATUS.replan].includes(task.status)) {
    const holder = task.claim === null ? '' : `（${task.claim.memberId}）`;
    return fail(`这件是「${STATUS_LABELS[task.status]}」${holder}，不能接`);
  }
  if (task.container || !isLeaf(center, task)) return fail('这件有下级，接下级那件');
  const unmet = unmetDependencies(center, task);
  if (unmet.length > 0) return fail(`等前面的 ${unmet.join('、')} 做完并把改动并回去才能接`);
  const clash = [...center.tasks.values()].find(
    (other) => other.id !== task.id && HOLDING.has(other.status) && scopesOverlap(task, other),
  );
  if (clash !== undefined) {
    const holder = clash.claim?.memberId ?? '等验收';
    return fail(`文件被「${clash.title}」（${holder}）占着，先等它或改写范围`);
  }
  task.status = STATUS.claimed;
  if (task.startedAt === null) task.startedAt = now;
  task.segmentStartedAt = now;
  task.claimEpoch = (Number.isFinite(task.claimEpoch) ? task.claimEpoch : 0) + 1;
  task.claim = {
    memberId: who,
    sessionId: str(record.sessionId),
    bySelf: true,
    claimEpoch: task.claimEpoch,
    version: task.version,
    claimedAt: now,
    leaseUntil: now + SELF_LEASE_MS,
    lastRealAt: now,
    model: '',
    worktreePath: '',
  };
  task.lastMemberId = who;
  task.updatedAt = now;
  if (note !== '') task.progress = { text: note, at: now, by: who };
  const text = note === '' ? `${who} 自己接了` : `${who} 自己接了：${note}`;
  return done(task, [event(task.id, actor, 'claimed', text, now)]);
}

/**
 * 找到正在做的那件。辅助蜂群不写编号时按它的会话找：一个会话手上只有一件。
 * 辅助蜂群只能动自己这个会话领的那件。
 */
function claimedBy(center, actor, input) {
  const record = isRecord(input) ? input : {};
  const executor = str(actor?.role) === 'executor';
  const sessionId = str(actor?.sessionId);
  const task =
    str(record.taskId) === '' && executor && sessionId !== ''
      ? [...center.tasks.values()].find(
          (item) => item.status === STATUS.claimed && item.claim?.sessionId === sessionId,
        )
      : center.tasks.get(str(record.taskId));
  if (task === undefined) {
    return {
      error:
        str(record.taskId) === '' ? '你手上没有在做的任务' : `找不到任务 ${str(record.taskId)}`,
    };
  }
  if (task.status !== STATUS.claimed) {
    return { error: `这件现在是「${STATUS_LABELS[task.status]}」，不在做`, task };
  }
  // 进行中却没领的记录（老存档/坏数据）：没人能续租，回结构化错误，等 sweep 统一回收。
  if (task.claim == null) {
    return { error: '这件标着进行中但没有领取记录，放回队里或等回收', task };
  }
  const memberId = str(actor?.memberId);
  if (executor && memberId !== task.claim?.memberId) {
    return { error: `这件是 ${task.claim?.memberId} 领的，不是 ${memberId || '你'}` };
  }
  if (executor && sessionId !== '' && task.claim?.sessionId !== sessionId) {
    return { error: '这件是别的会话在做，不是你这个会话' };
  }
  // 带着代际号来的：号对不上就是旧会话迟到的交回，挡住，别让它覆写新会话刚领下的活。
  const epoch = Number(record.claimEpoch);
  const current = Number.isFinite(task.claim?.claimEpoch) ? task.claim.claimEpoch : 0;
  if (Number.isFinite(epoch) && epoch !== current) {
    return {
      error: `这件已经换人做了（代际号 ${epoch}，现在是第 ${current} 代），迟到的交回不算数`,
      task,
    };
  }
  return { task, record };
}

/**
 * 被判失联的件还能不能补交：只认同一个会话、同一个代际号。
 * 看门狗判失联时把领取记录清掉了，会话号和代际号留在件上（lastSessionId、claimEpoch），
 * 凭这两项认出「还是那一段做出来的改动」。代际号对不上说明这件已经换人做过，
 * 旧会话迟到的交回照旧不算数。
 */
function lateDeliveryOf(center, actor, input) {
  const record = isRecord(input) ? input : {};
  const sessionId = str(actor?.sessionId);
  if (sessionId === '') return null;
  const wanted = str(record.taskId);
  const task =
    wanted !== ''
      ? center.tasks.get(wanted)
      : [...center.tasks.values()].find(
          (item) => item.status === STATUS.lost && item.lastSessionId === sessionId,
        );
  if (task === undefined || task.status !== STATUS.lost) return null;
  if (str(task.lastSessionId) !== sessionId) return null;
  const epoch = Number(record.claimEpoch);
  const current = Number.isFinite(task.claimEpoch) ? task.claimEpoch : 0;
  if (Number.isFinite(epoch) && epoch !== current) return null;
  return { task, record };
}

/** 辅助蜂群再看一遍手上这件的任务卡：上下文压缩过、记不清要改哪里时用。不改任何东西。 */
export function current(center, actor, input) {
  const denied = checkRole(center, actor, ['executor', 'dispatcher']);
  if (denied !== '') return fail(denied);
  const found = claimedBy(center, actor, input);
  if (found.error) return fail(found.error);
  return { ok: true, error: '', task: clone(found.task), events: [], changed: [] };
}

function closeSegment(task, now) {
  if (typeof task.segmentStartedAt === 'number') {
    task.activeMs = (task.activeMs ?? 0) + Math.max(0, now - task.segmentStartedAt);
    task.segmentStartedAt = null;
  }
}

/** 标失联时留下原领取人和是否自做：claim 清掉后验收还认得出是谁做的。 */
function lostClaimOf(claim) {
  if (claim == null) return null;
  return {
    memberId: str(claim.memberId),
    sessionId: str(claim.sessionId),
    bySelf: claim.bySelf === true,
  };
}

/**
 * 派活把进行中的放回队里，不算谁失败：会话不在了（应用重启过、会话被关）、接着做没接上。
 * 退回次数照留，下一个领到的人从任务卡里看得到上次没过的原因。
 */
export function requeue(center, actor, input, now) {
  // 界面「接着派」和派活的放回是同一件事：清掉停住、照常排队；用户身份只认停住的件（见 release）。
  if (str(actor?.role) === 'user') return release(center, actor, input, now);
  const denied = checkRole(center, actor, ['dispatcher']);
  if (denied !== '') return fail(denied);
  const found = claimedBy(center, actor, input);
  if (found.error) return fail(found.error);
  const { task, record } = found;
  closeSegment(task, now);
  task.status = STATUS.open;
  task.lastMemberId = task.claim.memberId;
  task.lastSessionId = task.claim.sessionId;
  // 放回也算一次真动静：写在这一刻，领取记录随后清掉，不留给下一段领的人。
  markRealActivity(task.claim, now);
  task.claim = null;
  // 右栏「停下」放回的带 hold：记 held 停在队里，派活不领，等人点「接着派」；别的放回照常排队。
  task.held = record.hold === true;
  task.updatedAt = now;
  const reason = str(record.reason) || '放回队里重派';
  return done(task, [event(task.id, actor, 'requeued', reason, now)]);
}

/**
 * 接着派：清掉「停下」留在件上的停住记号，重新照常排队等派。
 * 只给界面用户：停下是用户在右栏点的，放行也由用户点；调度和派活不从这里放行。
 */
export function release(center, actor, input, now) {
  const denied = checkRole(center, actor, ['user']);
  if (denied !== '') return fail(denied);
  const record = isRecord(input) ? input : {};
  const task = center.tasks.get(str(record.taskId));
  if (task === undefined) return fail(`找不到任务 ${str(record.taskId)}`);
  if (task.held !== true) return fail('这件没有停下，不用接着派');
  task.held = false;
  markRealActivity(task.claim, now);
  task.updatedAt = now;
  return done(task, [event(task.id, actor, 'released', '接着派：清掉停住，照常排队', now)]);
}

export function renew(center, actor, input, now) {
  const denied = checkRole(center, actor, ['executor', 'dispatcher']);
  if (denied !== '') return fail(denied);
  const found = claimedBy(center, actor, input);
  if (found.error) return fail(found.error);
  // 派活替主会话续租时按自做件的 4 小时算：按成员租期续会把它缩到 30 分钟，半小时后就被标失联。
  found.task.claim.leaseUntil = now + (found.task.claim.bySelf === true ? SELF_LEASE_MS : LEASE_MS);
  // 报进展是真动静：看门狗的 5 分钟从这里重新算。
  markRealActivity(found.task.claim, now);
  const note = str(found.record.note);
  const who = found.task.claim.memberId;
  const changed = note !== '' && found.task.progress?.text !== note;
  if (changed) {
    found.task.progress = { text: note, at: now, by: who };
    found.task.updatedAt = now;
  }
  const events = changed ? [event(found.task.id, actor, 'progress', `${who}：${note}`, now)] : [];
  return done(found.task, events);
}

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
 * 记一次真动静。验收、放回、接着派这几个动作写完就把领取记录清掉了，写不上也留不下：
 * 那件已经不在做，下次领的人从自己领的那一刻重新算。
 */
function markRealActivity(claim, now) {
  if (claim != null) claim.lastRealAt = now;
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
 * 报平安：会话里的计时器每 30 秒叫一次，顺手续租；doing / doingSince / doingTimeoutMs 把「活着但没进展」
 * 和「卡死」分开，pid 给派活核进程还在不在。之前标的疑似卡死在这里清掉，下一段还能再标。
 * 只刷心跳和租期，不刷真动静（lastRealAt）：一直报平安也救不了没有真进展的件；
 * 只有会话明说 activity（工具跑完这种真干过活的时刻）才刷，doing 报空就把长命令的窗口当场收掉。
 */
export function heartbeat(center, actor, input, now) {
  const denied = checkRole(center, actor, ['executor', 'dispatcher', 'scheduler']);
  if (denied !== '') return fail(denied);
  const found = claimedBy(center, actor, input);
  if (found.error) return fail(found.error);
  const { task, record } = found;
  const claim = task.claim;
  // 主脑替主会话自己接的活报平安；成员领的活只有派活能替它续。
  if (str(actor?.role) === 'scheduler' && claim.bySelf !== true) {
    return fail('成员领的活由派活报平安，主助手只给自己接的活报');
  }
  claim.heartbeatAt = now;
  // 主会话自己接的活按自己的租期续：不能按成员的 30 分钟缩，不然它一轮没做完就被判无响应。
  claim.leaseUntil = now + (claim.bySelf === true ? SELF_LEASE_MS : LEASE_MS);
  const pid = record.pid;
  if (typeof pid === 'number' || typeof pid === 'string') claim.pid = pid;
  // 真干过活的时刻由会话自己报（工具跑完）：报平安只说明进程还在，不算进展。
  if (record.activity === true) markRealActivity(claim, now);
  // 模型请求、思考、输出事件是判「有没有动静」的唯一依据：派活收到就报上来，记在这一刻。
  if (record.sessionActivity === true || record.sessionTracked === true) {
    claim.sessionTracked = true;
    markRealActivity(claim, now);
    claim.sessionActivityAt = now;
  }
  const doing = str(record.doing);
  if (doing !== '') {
    const since = Number.isFinite(record.doingSince)
      ? record.doingSince
      : doing === claim.doing && Number.isFinite(claim.doingSince)
        ? claim.doingSince
        : now;
    claim.doing = doing;
    claim.doingSince = since;
    // 时限只跟着声明它的那一步走：换了一步又没带时限就回到默认，别让上一条命令的窗口挂到下一步上；
    // 同一步继续报平安时不动它，别把开着的窗口缩短了。
    if (Number.isFinite(record.doingTimeoutMs) && record.doingTimeoutMs > 0) {
      claim.doingTimeoutMs = record.doingTimeoutMs;
    } else if (doing !== claim.doing) {
      delete claim.doingTimeoutMs;
    }
  } else if (record.doing !== undefined) {
    // 报空就是那一步做完了（工具跑完）：长命令的窗口当场收掉，回到按真动静判。
    delete claim.doing;
    delete claim.doingSince;
    delete claim.doingTimeoutMs;
  }
  if (claim.hung === true || claim.hungNotified === true) {
    claim.hung = false;
    claim.hungNotified = false;
  }
  return done(task, []);
}

/**
 * 补上工作副本的位置：领的时候还没建好，建好后由派活程序填。验收后领取记录清掉，位置还留在 workspace 里，
 * 合并时靠它找到副本；接着上一件做的没有自己的副本，baseCommit 记这一件从哪个提交开始，收改动只算这之后的。
 */
export function attachWorktree(center, actor, input, now) {
  const denied = checkRole(center, actor, ['dispatcher']);
  if (denied !== '') return fail(denied);
  const found = claimedBy(center, actor, input);
  if (found.error) return fail(found.error);
  const path = str(found.record.worktreePath);
  found.task.claim.worktreePath = path;
  // targetBranch：派活时仓库在的分支，并回去只并到这个分支，中途有人切了分支就不并。
  found.task.workspace = {
    path,
    baseCommit: str(found.record.baseCommit),
    targetBranch: str(found.record.targetBranch),
  };
  found.task.updatedAt = now;
  return done(found.task, []);
}

/**
 * 管道操作：登记改码件的工作副本位置，幂等。副本本身由派活在插件层建好后带进来。
 * 只读件、没仓库、没写范围的件不建副本，也不改任务；派活程序起的（dispatcher）和命令行自领的（scheduler）件都能调。
 * 已经登记过就返回原路径，不重复建、不覆盖上一任留下的位置。
 */
export function prepareWorkspace(center, actor, input, now) {
  const denied = checkRole(center, actor, ['dispatcher', 'scheduler']);
  if (denied !== '') return fail(denied);
  const record = isRecord(input) ? input : {};
  const task = center.tasks.get(str(record.taskId));
  if (task === undefined) return fail(`找不到任务 ${str(record.taskId)}`);
  // 只读、没仓库、没写范围：不建副本，也不登记。
  if (task.readOnly || task.repoPath === '' || task.writeScope.length === 0) {
    return { ...done(task, []), built: false, reason: '只读件或没写范围，不建工作副本' };
  }
  // 幂等：登记过就直接回原路径。
  const path = str(task.workspace?.path);
  if (path !== '') {
    return { ...done(task, []), built: true, path, existing: true };
  }
  const next = str(record.worktreePath);
  if (next === '') return { ...done(task, []), built: false, needBuild: true };
  if (task.claim != null) task.claim.worktreePath = next;
  // targetBranch：派活时仓库在的分支，并回去只并到这个分支，中途有人切了分支就不并。
  task.workspace = {
    path: next,
    baseCommit: str(record.baseCommit),
    targetBranch: str(record.targetBranch),
  };
  task.updatedAt = now;
  return { ...done(task, []), built: true, path: next, existing: false };
}

/** 方案并行稿的原稿最多留几份、每份多长：整合的方案在 summary 里，这几份留着让人并排看各自好在哪。 */
const DRAFT_COUNT_LIMIT = 8;
const DRAFT_TEXT_LIMIT = 12_000;

function draftsOf(value) {
  if (!Array.isArray(value)) return [];
  return value
    .filter(isRecord)
    .map((item) => ({
      memberId: str(item.memberId),
      ok: item.ok === true,
      text: str(item.text).slice(0, DRAFT_TEXT_LIMIT),
    }))
    .filter((item) => item.memberId !== '')
    .slice(0, DRAFT_COUNT_LIMIT);
}

/** 核提交号的 git 命令最多等这么久；超时和起不来一样，算核不了。 */
const GIT_CHECK_TIMEOUT_MS = 20_000;

/**
 * 交回里出现的提交号：7 位以上十六进制，前后不粘别的字母数字和路径符号，
 * 免得把 src/a1234567.ts 这种文件名当成提交号。
 */
const COMMIT_IN_TEXT = /(?:^|[^0-9a-z._/-])([0-9a-f]{7,40})(?![0-9a-z._/-])/giu;

/** 从几段文字里挑出提交号，重复的只留一个（大小写算同一个）。 */
function commitsIn(...texts) {
  const found = new Set();
  for (const text of texts) {
    if (typeof text !== 'string' || text === '') continue;
    for (const hit of text.matchAll(COMMIT_IN_TEXT)) {
      const hash = hit[1] === undefined ? '' : hit[1];
      if (hash !== '') found.add(hash.toLowerCase());
    }
  }
  return [...found];
}

/**
 * 在目录里跑一条只读 git 命令：带 windowsHide，别在用户桌面上闪黑框。
 * git 起不来（没装、超时）返回 null，调用方按核不了处理，不当成提交号不存在。
 */
function gitIn(dir, args) {
  const result = spawnSync('git', ['-C', dir, ...args], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: GIT_CHECK_TIMEOUT_MS,
    maxBuffer: 8 * 1024 * 1024,
  });
  if (result.error !== undefined || typeof result.status !== 'number') return null;
  return { ok: result.status === 0, out: String(result.stdout ?? '').trim() };
}

/**
 * 交回核真：提交号得在任务仓库里真实存在，提交改的文件也得在这件的写范围里
 * （12-06 t1180 交回贴了个不存在的 a3f9c21、目录也不存在，任务中心照收成待验收）。
 * 返回 { reason, verified, files }：reason 是退回原因，verified 表示确实核过，files 是提交改动文件及 A/M/D 状态。
 * 核不了时 reason 空、verified 假，照旧放行（仓库位置不是能读的工作副本时）。
 */
function commitCheck(task, hashes, summary) {
  const result = { reason: '', verified: false, files: [] };
  const dir = str(task.workspace?.path) || str(task.repoPath);
  if (dir === '') return result;
  // 顺便问出仓库根到这层目录的前缀：git show 报的是仓库根相对的路径。
  // 问不出来（没克隆、路径瞎写、git 起不来）就是核不了：照旧放行，不自作主张拦。
  const probe = gitIn(dir, ['rev-parse', '--show-prefix']);
  if (probe === null || !probe.ok) return result;
  result.verified = true;
  if (hashes.length === 0) {
    // 要改文件的件在能核的仓库里写着做完，却一个提交号都没贴：没编号无从核改动，退回重交。
    if (!task.readOnly && summary.includes('做完')) {
      result.reason = '交回写了做完，却没写提交号：贴 git log -1 原文重交';
    }
    return result;
  }
  const prefix = probe.out === '' ? '' : `${probe.out.replace(/\/+$/u, '')}/`;
  const outside = [];
  for (const hash of hashes) {
    const typed = gitIn(dir, ['cat-file', '-t', hash]);
    if (typed === null) {
      result.verified = false;
      return result;
    }
    if (!typed.ok || typed.out === '') {
      result.reason = `提交号 ${hash} 在仓库里不存在，贴 git log -1 原文重交`;
      return result;
    }
    // 只读件不改文件，核到存在就够了；要改文件的件还得看改动在不在写范围里。
    if (task.readOnly) continue;
    const shown = gitIn(dir, ['show', '--name-status', '--pretty=format:', hash]);
    if (shown === null) {
      result.verified = false;
      return result;
    }
    if (!shown.ok) {
      result.reason = `提交号 ${hash} 改了哪些文件读不出来，贴 git log -1 原文重交`;
      return result;
    }
    const files = shown.out
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line !== '')
      .map((line) => {
        const [status, ...rest] = line.split('\t');
        const raw = rest[rest.length - 1] ?? '';
        const path = prefix !== '' && raw.startsWith(prefix) ? raw.slice(prefix.length) : raw;
        return { status: str(status).trim(), path };
      })
      .filter((file) => file.path !== '');
    result.files.push(...files);
    outside.push(
      ...outOfScope(
        task,
        files.map((file) => file.path),
      ).map((file) => `${hash} 改了 ${file}`),
    );
  }
  if (outside.length > 0) {
    result.reason = `提交号改的文件在写范围以外：${outside.join('、')}。改回去再交，确实要改就报卡住让调度改范围`;
  }
  return result;
}

/**
 * 交回能不能机器自动通过（纯判定，先不接入）：核真确实核过且通过、
 * 写范围和提交改动文件都不碰 apps/ui/ 和记忆仓库、提交里没有删除的文件，才返回 ok。
 * 记忆仓库路径从 task.memoryRepoPath 注入，不写死在这。
 */
export function machineEligible(task, submission, check) {
  const no = (reason) => ({ ok: false, reason });
  if (!isRecord(check) || check.verified !== true) return no('核不了，不自动通过');
  if (str(check.reason) !== '') return no('核真没过，不自动通过');

  const memoryRepo = normalizeScopePath(str(task?.memoryRepoPath));
  const forbidden = ['apps/ui', ...(memoryRepo === '' ? [] : [memoryRepo])];
  const touches = (path) => {
    const normalized = normalizeScopePath(path);
    return forbidden.some(
      (item) => item !== '' && (within(normalized, item) || within(item, normalized)),
    );
  };
  for (const scope of (task?.writeScope ?? []).map(normalizeScopePath)) {
    if (touches(scope)) return no(`写范围碰了不该碰的地方：${scope}`);
  }
  const files = Array.isArray(check.files) ? check.files : [];
  for (const file of [
    ...files.map((item) => str(item?.path)),
    ...strings(submission?.changedFiles),
  ]) {
    if (touches(file)) return no(`改动文件碰了不该碰的地方：${file}`);
  }
  if (files.some((item) => str(item?.status).toUpperCase() === 'D')) {
    return no('提交里有删除的文件，不自动通过');
  }
  return { ok: true, reason: '' };
}

/**
 * 交：按旧版本交的、改了写范围以外文件的都当场退回，原人原会话接着改。
 * 退回时 ok 为 false、returned 为 true，error 里是给辅助蜂群看的退回原因。
 * 已经被看门狗判失联的件：同一个会话、同一个代际号的补交照样收，转待验收（lateDeliveryOf）。
 */
export function submit(center, actor, input, now) {
  // 只由派活交：改了哪些文件由程序从工作目录收，不信模型自己报的。
  const denied = checkRole(center, actor, ['dispatcher']);
  if (denied !== '') return fail(denied);
  const found = claimedBy(center, actor, input);
  // 判过失联的件不在做，claimedBy 会拒；同一个会话、同一代际号的补交还认，
  // 不然成员做完了也交不上，改动只留在会话记录里（12-06 t1149、t1148）。
  const late = found.error ? lateDeliveryOf(center, actor, input) : null;
  if (found.error && late === null) return fail(found.error);
  const task = late === null ? found.task : late.task;
  const record = late === null ? found.record : late.record;
  // 派活带会话来交，只认领这件那个会话；没带会话的是主助手或命令行自己标的在做，照旧放行。
  // 失联后的补交只认同一个会话领过它的那个会话，否则认不出改动是谁做的。
  const sessionId = str(actor?.sessionId);
  const claimSessionId = late === null ? str(task.claim?.sessionId) : str(task.lastSessionId);
  if (late !== null && sessionId === '') return fail('补交要带做这件那个会话');
  if (sessionId !== '' && claimSessionId !== sessionId) {
    return fail('这件不是这个会话领的');
  }
  closeSegment(task, now);
  const summary = str(record.summary);
  // 核真：提交号得真存在、改的文件得在写范围里；正文里写的提交号一样核（交回或正文里出现的都算）。
  const check = commitCheck(
    task,
    commitsIn(
      str(record.commit),
      summary,
      ...Object.values(record).filter((value) => typeof value === 'string'),
    ),
    summary,
  );
  if (check.reason !== '') {
    task.updatedAt = now;
    return {
      ...done(task, [event(task.id, actor, 'returned_commit', check.reason, now)]),
      ok: false,
      returned: true,
      error: check.reason,
    };
  }
  // 只读件不拿整仓的未提交改动判越界：共享工作区里别的进程写的文件也会出现在 git status 里（t1159）。
  // 只认交回明确报上来的本会话写过的文件；既没报会话清单、又没有提交号能证明是这件单独做的，就当没改文件。
  const reportedFiles = strings(record.changedFiles);
  const hasSessionList = Array.isArray(record.sessionFiles);
  // 两份清单可能一边写反斜杠、一边写正斜杠：按同一套规则归一后再比。
  const sessionFiles = new Set(
    (hasSessionList ? strings(record.sessionFiles) : []).map(normalizeScopePath),
  );
  const changedFiles = [
    ...new Set(
      !task.readOnly
        ? reportedFiles
        : hasSessionList
          ? reportedFiles.filter((file) => sessionFiles.has(normalizeScopePath(file)))
          : str(record.commit) !== ''
            ? reportedFiles
            : [],
    ),
  ];
  // 差异和产物也跟着收窄，避免别人改的文件的差异把只读件卡住。
  const deliveryRecord = task.readOnly
    ? {
        ...record,
        artifacts: (Array.isArray(record.artifacts) ? record.artifacts : []).filter(
          (item) =>
            isRecord(item) &&
            changedFiles.some(
              (file) => normalizeScopePath(file) === normalizeScopePath(str(item.path)),
            ),
        ),
        diffs: Object.fromEntries(
          Object.entries(isRecord(record.diffs) ? record.diffs : {}).filter(([path]) =>
            changedFiles.some((file) => normalizeScopePath(file) === normalizeScopePath(path)),
          ),
        ),
      }
    : record;
  // 失联后没有领取记录了，续租和真动静都没处写；件马上转待验收，也不用再看门狗盯着。
  if (late === null) {
    task.claim.leaseUntil = now + LEASE_MS;
    // 交回是最实在的真动静：看门狗从这里重新算，别拿交回前的那一刻判它失联。
    markRealActivity(task.claim, now);
  }
  // 失联后领取记录已经清掉，看不出当时交的是第几版：不拦，照当前卡收下等人验。
  if (late === null && task.claim.version !== task.version) {
    const reason = `需求改过了（第 ${task.version} 版）：${task.versionNote}。照新版本补做再交`;
    task.claim.version = task.version;
    task.updatedAt = now;
    return {
      ...done(task, [event(task.id, actor, 'returned_stale', reason, now)]),
      ok: false,
      returned: true,
      error: reason,
    };
  }
  const delivery = deliveryOf(task, deliveryRecord, changedFiles);
  const outside = delivery.error
    ? []
    : task.readOnly
      ? changedFiles
      : outOfScope(task, changedFiles);
  if (delivery.error !== undefined || outside.length > 0) {
    const reason =
      delivery.error ??
      (task.readOnly
        ? `这件只读，却改了 ${outside.join('、')}。改回去再交`
        : `改了写范围以外的文件：${outside.join('、')}。改回去再交，确实要改就报卡住让调度改范围`);
    task.updatedAt = now;
    return {
      ...done(task, [event(task.id, actor, 'returned_scope', reason, now)]),
      ok: false,
      returned: true,
      error: reason,
    };
  }
  task.status = STATUS.submitted;
  // 新的一版交回，催验窗口重开。
  task.reviewNudgedAt = null;
  // 走成员交回这条路的，不是主会话自做。
  task.doneBySelf = false;
  const drafts = draftsOf(record.drafts);
  task.submission = {
    // 核真结果一并存下：sweep 挑自动通过时照这份复判，不再重跑 git 核真。
    check,
    at: now,
    version: task.version,
    summary,
    changedFiles,
    // 交回带提交号和分支：验收时照着看改了哪些提交（117 件交回查不出改了什么，就是这两项一直空着）。
    commit: str(record.commit),
    branch: str(record.branch),
    artifacts: delivery.artifacts,
    diffs: delivery.diffs,
    memberId: late === null ? task.claim.memberId : str(task.lastMemberId),
    ...(drafts.length > 0 ? { drafts } : {}),
  };
  task.updatedAt = now;
  const what = summary === '' ? '交了' : `交了：${summary}`;
  return done(task, [
    event(task.id, actor, 'submitted', late === null ? what : `失联后补交：${what}`, now),
  ]);
}

export function stuck(center, actor, input, now) {
  const denied = checkRole(center, actor, ['executor', 'dispatcher']);
  if (denied !== '') return fail(denied);
  const found = claimedBy(center, actor, input);
  if (found.error) return fail(found.error);
  const reason = str(found.record.reason);
  if (reason === '') return fail('报卡住要写卡在哪');
  const { task } = found;
  closeSegment(task, now);
  task.status = STATUS.stuck;
  task.stuckReason = reason;
  task.claim = null;
  task.updatedAt = now;
  return done(task, [event(task.id, actor, 'stuck', `卡住：${reason}`, now)]);
}

/** 上级任务的下级都通过了，上级跟着通过；标了「还有下一轮」的停住，也不再往上冒。 */
function settleFrom(center, parent, actor, now) {
  const changed = [];
  const events = [];
  let current = parent;
  while (current !== undefined && !FINAL.has(current.status)) {
    if (current.moreRounds === true) break;
    const children = childrenOf(center, current.id).filter(
      (child) => child.status !== STATUS.cancelled,
    );
    // 下级不光要通过，改动还得并回去才算结：不然上级先收了，排在它后面的活会从
    // 还没并进改动的旧代码上接着做（M8）。
    if (children.length === 0 || children.some((child) => !settled(center, child))) break;
    current.status = STATUS.accepted;
    closeSegment(current, now);
    current.finishedAt = now;
    current.updatedAt = now;
    changed.push(current);
    events.push(event(current.id, actor, 'accepted', '下级都通过了，跟着通过', now));
    current = current.parentId === '' ? undefined : center.tasks.get(current.parentId);
  }
  return { changed, events };
}

function settleParents(center, task, actor, now) {
  if (task.parentId === '') return { changed: [], events: [] };
  return settleFrom(center, center.tasks.get(task.parentId), actor, now);
}

export function accept(center, actor, input, now) {
  const denied = checkRole(center, actor, ['scheduler']);
  if (denied !== '') return fail(denied);
  const record = isRecord(input) ? input : {};
  // 派活程序双写记的几笔（input 带 fromDispatch）不代表主脑在场。
  if (record.fromDispatch !== true) touchScheduler(center, actor, now);
  const task = center.tasks.get(str(record.taskId));
  if (task === undefined) return fail(`找不到任务 ${str(record.taskId)}`);
  if (task.status === STATUS.accepted && task.merge?.status === 'blocked') {
    // 改动没并回去的，冲突解决后再验收一次就再并一次；试了几次记在 merge 上，
    // 自动再并有上限，人说了「解决完了，再并」就一直认（Z7）。
    const attempts = mergeAttemptsOf(task);
    task.merge = { status: 'pending', error: '', at: now, attempts };
    task.updatedAt = now;
    return done(task, [
      event(task.id, actor, 'merge_retry', `再并一次改动（第 ${attempts + 1} 次）`, now),
    ]);
  }
  if (task.status === STATUS.accepted) {
    return fail(
      task.merge?.status === 'pending' ? '这件正在把改动并回去，等结果' : '这件已经验收通过了',
    );
  }
  // 分组要等下级都结了才能验收：下级还在做就打勾，会把没做完的活一起算完（用户 2026-12-02 提的 t279 误收）。
  if (task.container === true || !isLeaf(center, task)) {
    const children = childrenOf(center, task.id).filter(
      (child) => child.status !== STATUS.cancelled,
    );
    const unfinished = children.filter((child) => child.status !== STATUS.accepted);
    if (unfinished.length > 0) {
      return fail(
        `还有 ${unfinished.length} 件下级没做完：${unfinished.map((child) => child.id).join('、')}`,
      );
    }
    // 下级通过了但改动还没并回去也算没结：不然上级先收了，排在它后面的活会从
    // 还没并进改动的旧代码上接着做（M8），跟 settleFrom 的判法一样。
    const notMerged = children.filter((child) => !settled(center, child));
    if (notMerged.length > 0) {
      return fail(
        `等下级 ${notMerged.map((child) => child.id).join('、')} 把改动并回去才能验收上级`,
      );
    }
  }
  // 主会话自己做完、没经过成员领和交的（包括只用来记事的上级任务），写明在哪做的就能直接打勾；
  // 不然任务中心一直挂着「排队中」，用户看到的和实际做到哪对不上（用户 2026-12-02 要求根治）。
  const selfHeld =
    task.status === STATUS.open || (task.status === STATUS.claimed && task.claim?.bySelf === true);
  const selfNote = str(record.note);
  // 失联件（自做件、或成员做完没正常交回的）不用先 task_start 抢回来：
  // note 里带 7 位以上提交号就直接验收，事件里写明是失联后按提交号收的。
  const lostCommit = task.status === STATUS.lost && commitsIn(selfNote).length > 0;
  const doneBySelf =
    (selfHeld && (task.container || record.fromDispatch === true || hasCommitOrPath(selfNote))) ||
    (lostCommit && task.lastClaim?.bySelf === true);
  const acceptText = lostCommit
    ? `验收通过：失联后按提交号验收：${selfNote}`
    : selfNote === ''
      ? '验收通过'
      : `验收通过：${selfNote}`;
  if (task.status !== STATUS.submitted && !doneBySelf && !lostCommit)
    return fail(
      selfHeld
        ? '自做打勾要在 note 写提交号或文件位置，例：提交 6b6c197 / plugins/x.mjs'
        : task.status === STATUS.lost
          ? '这件是「失联」，还没交，不能验收：note 要带 7 位以上十六进制提交号'
          : `这件是「${STATUS_LABELS[task.status]}」，还没交，不能验收`,
    );
  // 主会话自己打勾也得等依赖满足，不能绕过依赖。
  if (selfHeld || lostCommit) {
    const unmet = unmetDependencies(center, task);
    if (unmet.length > 0) return fail(`等前面的 ${unmet.join('、')} 做完并把改动并回去才能验收`);
  }
  // 交回的是哪一版做的：需求改过（版本推进了）就不能拿旧版的改动当这件做完了。
  if (task.status === STATUS.submitted) {
    const submittedVersion = Number(task.submission?.version);
    if (!Number.isFinite(submittedVersion)) {
      return fail('这件待验收但没有交回记录（不知道是第几版做的、改了什么）：放回队里重新交');
    }
    if (submittedVersion !== task.version) {
      const note = task.versionNote === '' ? '' : `（${task.versionNote}）`;
      return fail(
        `交回的是第 ${submittedVersion} 版做的，这件现在是第 ${task.version} 版${note}：退回照新版补做再交`,
      );
    }
  }
  // 记下这件是主会话自做的：报表单独统计，不拉低成员平均耗时。
  task.doneBySelf = doneBySelf;
  task.status = STATUS.accepted;
  closeSegment(task, now);
  task.finishedAt = now;
  task.review = {
    at: now,
    verdict: 'accepted',
    note: str(record.note),
    // 验收命令的实际输出（机器自动通过时带上），人工验收时为空。
    output: str(record.output),
  };
  markRealActivity(task.claim, now);
  task.claim = null;
  task.lastClaim = null;
  // 在工作副本里改了代码的，通过后由派活并回原来的分支；并完之前排在后面的不开工。
  task.merge =
    !task.readOnly && str(task.workspace?.path) !== ''
      ? { status: 'pending', error: '', at: now }
      : null;
  task.updatedAt = now;
  const parents = settleParents(center, task, actor, now);
  return done(
    task,
    [event(task.id, actor, 'accepted', acceptText, now), ...parents.events],
    [task, ...parents.changed],
  );
}

/** 验收不过：退回原人原会话改，附没过的检查输出；退回满两次就等调度换人或拆细。 */
export function reject(center, actor, input, now) {
  const denied = checkRole(center, actor, ['scheduler']);
  if (denied !== '') return fail(denied);
  touchScheduler(center, actor, now);
  const record = isRecord(input) ? input : {};
  const task = center.tasks.get(str(record.taskId));
  if (task === undefined) return fail(`找不到任务 ${str(record.taskId)}`);
  if (task.status !== STATUS.submitted)
    return fail(`这件是「${STATUS_LABELS[task.status]}」，还没交，不能退回`);
  // 待验收却没领取记录：退不回原人，先放回队里重新派。
  if (task.claim == null) return fail('这件待验收但没有领取记录，退不回原人，先放回队里重新派');
  const reason = str(record.reason);
  if (reason === '') return fail('退回要写哪里没过');
  task.attempt += 1;
  task.review = { at: now, verdict: 'rejected', note: reason, output: str(record.output) };
  task.updatedAt = now;
  if (task.attempt >= MAX_REJECTS) {
    task.status = STATUS.replan;
    task.claim = null;
    return done(task, [
      event(
        task.id,
        actor,
        'replan',
        `第 ${task.attempt} 次没过：${reason}。等调度换人或拆细`,
        now,
      ),
    ]);
  }
  task.status = STATUS.claimed;
  task.segmentStartedAt = now;
  task.claim.leaseUntil = now + LEASE_MS;
  return done(task, [
    event(task.id, actor, 'rejected', `第 ${task.attempt} 次没过，退回原人改：${reason}`, now),
  ]);
}

/**
 * 并回去的结果，由派活记：并成了排在后面的才开工；没并成留在已完成里、标「改动没并回去」，
 * 冲突在工作副本里解决后，主脑再验收一次就再并一次。
 */
export function mergeDone(center, actor, input, now) {
  const record = isRecord(input) ? input : {};
  // 并回去撞死在冲突上时的人手出口：派活记结果，主脑也能标「已手工并回」「放弃自动合并」（Z7）。
  const manual = record.manual === true;
  const abandon = record.abandon === true;
  const denied = checkRole(
    center,
    actor,
    manual || abandon ? ['dispatcher', 'scheduler'] : ['dispatcher'],
  );
  if (denied !== '') return fail(denied);
  const task = center.tasks.get(str(record.taskId));
  if (task === undefined) return fail(`找不到任务 ${str(record.taskId)}`);
  if (task.status !== STATUS.accepted || task.merge == null) {
    return fail('这件没有在等并回去');
  }
  const attempts = mergeAttemptsOf(task);
  // 放弃自动合并：改动交给人手工处理，排在后面的照放行——不然一直卡着等一件永远并不回来的。
  if (abandon) {
    task.merge = {
      status: 'abandoned',
      error: str(record.error) || task.merge.error,
      at: now,
      attempts,
    };
    task.updatedAt = now;
    const parents = settleParents(center, task, actor, now);
    return done(
      task,
      [
        event(task.id, actor, 'merge_abandoned', '放弃自动并回，改动由人手工处理', now),
        ...parents.events,
      ],
      [task, ...parents.changed],
    );
  }
  // 人工标「已手工并回」不挑状态：已经卡在 blocked 的那件也能这样收口；派活报结果只认 pending。
  if (record.ok !== true && task.merge.status !== 'pending') return fail('这件没有在等并回去');
  if (record.ok === true) {
    task.merge = { status: 'merged', error: '', at: now, attempts, manual };
    task.updatedAt = now;
    // 下级并回去了，上级这时候才收得住（M8）。
    const parents = settleParents(center, task, actor, now);
    return done(
      task,
      [
        event(
          task.id,
          actor,
          'merged',
          manual ? '人工标记改动已并回原来的分支' : '改动已并回原来的分支',
          now,
        ),
        ...parents.events,
      ],
      [task, ...parents.changed],
    );
  }
  // 没并成：记下第几次、什么时候自动再并；次数用完就停在已完成里，等人工出口。
  const failed = attempts + 1;
  const wait = MERGE_RETRY_WAIT_MS[Math.min(failed, MERGE_RETRY_WAIT_MS.length) - 1];
  task.merge = {
    status: 'blocked',
    error: str(record.error),
    at: now,
    attempts: failed,
    nextRetryAt: now + wait,
  };
  task.updatedAt = now;
  const next =
    failed >= MAX_MERGE_ATTEMPTS
      ? `自动再并的次数用完了（${failed} 次）：到工作副本里解决后让主助手再验收一次，或叫人手工并回、标放弃自动合并`
      : `${Math.round(wait / 1000)} 秒后自动再并一次；也可以到工作副本里解决后让主助手再验收一次`;
  return done(task, [
    event(
      task.id,
      actor,
      'merge_blocked',
      `改动没并回去：${str(record.error) || '没说原因'}。${next}`,
      now,
    ),
  ]);
}

/** 遇到问题、待重新安排、无响应的放回队里；调度可以点名换给谁，界面用户只放回队里。换人从头算退回次数，点名的人在这件上的失败记录清掉。 */
export function reassign(center, actor, input, now) {
  const denied = checkRole(center, actor, ['scheduler', 'user']);
  if (denied !== '') return fail(denied);
  touchScheduler(center, actor, now);
  const record = isRecord(input) ? input : {};
  const task = center.tasks.get(str(record.taskId));
  if (task === undefined) return fail(`找不到任务 ${str(record.taskId)}`);
  const isUser = str(actor?.role) === 'user';
  // 作废的重开：老入口留着当别名，转给 reopen；界面用户不从这里重开，走 reopen。
  if (task.status === STATUS.cancelled) {
    if (isUser) return fail('界面重开请用「重新打开」');
    return reopen(center, actor, input, now);
  }
  if (isUser) {
    // 界面右栏只把卡住的放回排队；进行中、待验收的不放，也不许点名换人。
    if (![STATUS.stuck, STATUS.replan, STATUS.lost].includes(task.status)) {
      return fail('进行中和待验收的件不能在这里放回排队');
    }
  }
  // 主会话自己接了又做不下去的，也从这里放回队里。
  const selfClaimed = !isUser && task.status === STATUS.claimed && task.claim?.bySelf === true;
  const movable = [STATUS.stuck, STATUS.replan, STATUS.lost, STATUS.open].includes(task.status);
  if (!selfClaimed && !movable) {
    return fail(`这件是「${STATUS_LABELS[task.status]}」，不能换人`);
  }
  // 界面用户忽略点名，只放回队里；调度的 point 照旧。
  const memberId = isUser ? '' : str(record.memberId);
  if (selfClaimed) closeSegment(task, now);
  task.status = STATUS.open;
  task.claim = null;
  // 放回队里（换人或不换）就不再是停下等人接着派：停住记号清掉。
  task.held = false;
  task.pinnedMember = memberId;
  if (memberId !== '' && memberId !== task.lastMemberId) task.attempt = 0;
  // 主脑点名给谁，就是认为他现在能做了（比如重新登录过）：他在这件上的失败不再拦着。
  if (memberId !== '') task.failures = task.failures.filter((item) => item.memberId !== memberId);
  task.updatedAt = now;
  const why = isUser ? '在界面放回排队' : memberId === '' ? '放回队里' : `换给 ${memberId}`;
  return done(task, [event(task.id, actor, 'reassigned', why, now)]);
}

/**
 * 重新打开：界面右栏把取消的件放回排队中，残留一次清干净（Z9）。
 * reassign 处理取消件的老路留着当别名，也转到这里。
 */
export function reopen(center, actor, input, now) {
  const denied = checkRole(center, actor, ['scheduler', 'user']);
  if (denied !== '') return fail(denied);
  touchScheduler(center, actor, now);
  const record = isRecord(input) ? input : {};
  const task = center.tasks.get(str(record.taskId));
  if (task === undefined) return fail(`找不到任务 ${str(record.taskId)}`);
  if (task.status !== STATUS.cancelled) return fail('只有取消的件能重新打开');
  // 上级已经通过或作废的不许重开，免得出现「上级结了、下级还在做」的分裂。
  const parent = task.parentId === '' ? null : (center.tasks.get(task.parentId) ?? null);
  if (parent !== null && FINAL.has(parent.status)) {
    return fail(`上级任务 ${task.parentId} 已经${STATUS_LABELS[parent.status]}，不能重开`);
  }
  task.status = STATUS.open;
  task.claim = null;
  task.submission = null;
  task.review = null;
  task.workspace = null;
  task.merge = null;
  task.progress = null;
  task.failures = [];
  task.cancelReason = '';
  task.stuckReason = '';
  task.doneBySelf = false;
  task.reviewNudgedAt = null;
  task.finishedAt = null;
  task.startedAt = null;
  task.segmentStartedAt = null;
  // 界面用户只放回队里，不点名；调度的点名照旧。
  const reopenedTo = str(actor?.role) === 'user' ? '' : str(record.memberId);
  task.pinnedMember = reopenedTo;
  task.updatedAt = now;
  const why =
    str(actor?.role) === 'user'
      ? '在界面重新打开'
      : reopenedTo === ''
        ? '重开，放回队里'
        : `重开，点名给 ${reopenedTo}`;
  return done(task, [event(task.id, actor, 'reopened', why, now)]);
}

/**
 * 会话出了毛病（起不来、没登录、额度用完、中途崩）：放开这件、记下谁在哪个模型上失败，
 * 派活下回换人换模型；失败满三次等调度重排。没登录、额度用完这两种同一个人再派也没用，记成不再派给他。
 */
export function sessionFailed(center, actor, input, now) {
  const denied = checkRole(center, actor, ['dispatcher']);
  if (denied !== '') return fail(denied);
  const found = claimedBy(center, actor, input);
  if (found.error) return fail(found.error);
  const { task, record } = found;
  closeSegment(task, now);
  const kind = str(record.kind) || 'crashed';
  const failure = {
    at: now,
    memberId: task.claim.memberId,
    model: task.claim.model ?? '',
    kind,
    message: str(record.message),
    final: kind === 'not_logged_in' || kind === 'quota',
  };
  task.failures = [...task.failures, failure];
  task.claim = null;
  task.updatedAt = now;
  if (task.failures.length >= MAX_SESSION_FAILURES) {
    task.status = STATUS.replan;
    return done(task, [
      event(
        task.id,
        actor,
        'replan',
        `会话失败满 ${task.failures.length} 次（${failure.message || kind}），等调度重排`,
        now,
      ),
    ]);
  }
  task.status = STATUS.open;
  return done(task, [
    event(
      task.id,
      actor,
      'session_failed',
      `${failure.memberId} 的会话失败（${failure.message || kind}），换人换模型再派`,
      now,
    ),
  ]);
}

/**
 * 会话进程退出：起进程的派活程序（或调度）知道了就当场记。还在做的标失联、放开文件；
 * 已经交了的不动。会话记录最后几行截到 600 字，跟着事件一起留档。
 */
export function processExited(center, actor, input, now) {
  const denied = checkRole(center, actor, ['dispatcher', 'scheduler']);
  if (denied !== '') return fail(denied);
  const record = isRecord(input) ? input : {};
  const task = center.tasks.get(str(record.taskId));
  if (task === undefined) return fail(`找不到任务 ${str(record.taskId)}`);
  if (task.status !== STATUS.claimed) return { ok: true, error: '', events: [], changed: [] };
  if (str(actor?.role) === 'scheduler') touchScheduler(center, actor, now);
  closeSegment(task, now);
  task.status = STATUS.lost;
  task.lastMemberId = task.claim?.memberId ?? '';
  task.lastSessionId = task.claim?.sessionId ?? '';
  task.lastClaim = lostClaimOf(task.claim);
  task.claim = null;
  task.updatedAt = now;
  const reason = str(record.reason) || '会话进程退出';
  const tail = Array.from(str(record.tail)).slice(0, EXIT_TAIL_LIMIT).join('');
  const text = `会话进程退出：${reason}` + (tail === '' ? '' : `\n会话记录最后几行：\n${tail}`);
  return done(task, [event(task.id, actor, 'process_exited', text, now)]);
}

/** 成员上报的用量按会话记到任务上；没上报的字段保持未上报，不当成 0。 */
export function recordUsage(center, actor, input, now) {
  const denied = checkRole(center, actor, ['dispatcher']);
  if (denied !== '') return fail(denied);
  const record = isRecord(input) ? input : {};
  const sessionId = str(record.sessionId);
  const taskId = str(record.taskId);
  // 会话号空的不能拿去匹配：老存档大量 lastSessionId 是空串，会把这笔用量记到第一件上。
  if (sessionId === '' && taskId === '') {
    return fail('记用量要带任务编号或会话，不然不知道记到哪件上');
  }
  const task =
    taskId !== ''
      ? center.tasks.get(taskId)
      : [...center.tasks.values()].find(
          (item) =>
            sessionId !== '' &&
            (item.claim?.sessionId === sessionId || item.lastSessionId === sessionId),
        );
  if (task === undefined) {
    return fail(taskId !== '' ? `找不到任务 ${taskId}` : `找不到会话 ${sessionId} 对应的任务`);
  }
  const usage = isRecord(task.usage) ? task.usage : {};
  const tokenReported = record.tokenReported === true;
  const costReported = record.costReported === true;
  const used = Number(record.used);
  const size = Number(record.size);
  const cost = Number(record.cost);
  task.usage = {
    input: (usage.input ?? 0) + (tokenReported && Number.isFinite(used) ? used : 0),
    contextSize: Math.max(
      usage.contextSize ?? 0,
      tokenReported && Number.isFinite(size) ? size : 0,
    ),
    cost: (usage.cost ?? 0) + (costReported && Number.isFinite(cost) ? cost : 0),
    currency: str(record.currency) || str(usage.currency),
    tokenReported: usage.tokenReported === true || tokenReported,
    costReported: usage.costReported === true || costReported,
    estimated: usage.estimated === true || record.estimated === true,
  };
  task.updatedAt = now;
  return done(task, []);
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
                `留给主会话：${eligible.reason}`,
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
                  '每五件抽一件，这件留给主会话验收',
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
        if (claim?.bySelf !== true && claim?.sessionTracked === true) {
          const signalAt = Number.isFinite(claim?.sessionActivityAt)
            ? claim.sessionActivityAt
            : realActivityAt(claim);
          const limit = VIDEO_MODEL_HINT.test(`${str(claim?.model)} ${str(task.pinnedMember)}`)
            ? VIDEO_SESSION_IDLE_STUCK_MS
            : SESSION_IDLE_STUCK_MS;
          if (Number.isFinite(signalAt)) keep(signalAt + limit);
        }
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
