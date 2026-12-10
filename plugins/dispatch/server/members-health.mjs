/** M9 派活插件：成员叫法、Magpie 探活、额度窗口记账与体检名额（从 server/index.mjs 的 apply 闭包里拆出来的一块）。 */
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BUTLER_GROUP_ID } from '@feng/contracts';
import { FENG_LABEL, FENG_MEMBER_ID } from '../../member-feng/register.mjs';
import { currentAccount, currentAccountDisplay } from '../quota-account.mjs';
import { QUOTA_WINDOWS, createQuotaWindows } from '../quota-windows.mjs';
import { parseQuotaReset } from '../../../packages/contracts/dist/error-guidance.js';
import { MAGPIE_PROBE_CACHE_MS, magpieAddressIn, probeMagpie } from '../magpie-probe.mjs';
import { isRecord, str } from './util.mjs';

/** Magpie 探活失败时记的那一句：只在状态变了时记一次，不每轮刷屏。 */
const MAGPIE_DOWN_NOTICE =
  'Magpie 连不上，风的活先排着：去设置 > 模型服务看看地址，连上后一分钟内自动接着派';

/** 体检报的额度重置时刻到点后多等这么久再放行，免得踩在重置边界上。 */
const QUOTA_RESET_GRACE_MS = 60_000;
/** 单次定时器最长一跳 24 小时；更远的重置时刻分几跳，免得 setTimeout 溢出。 */
const QUOTA_RESET_MAX_TICK_MS = 24 * 60 * 60 * 1000;

/** 重置时刻可能是毫秒数，也可能写在说明文字里；取不到就当没有。 */
function resetAtOf(...values) {
  for (const value of values) {
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value;
    if (typeof value !== 'string') continue;
    const match = value.match(/20\d{2}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?)/u);
    if (match === null) continue;
    const at = Date.parse(match[0]);
    if (Number.isFinite(at)) return at;
  }
  return undefined;
}

/** 两个重置时刻取更早的还没到的那个；已经过了或认不出就不算。 */
function earlierPendingResetAt(a, b, now) {
  const left = Number(a);
  const right = Number(b);
  const leftOk = Number.isFinite(left) && left > now;
  const rightOk = Number.isFinite(right) && right > now;
  if (!leftOk) return rightOk ? right : undefined;
  if (!rightOk) return left;
  return Math.min(left, right);
}

/** Antigravity 同一个命令行里跑着谷歌池和 Claude 池，登记成两个成员（antigravity 与 antigravity-claude）。
 * 谷歌池用 agy 自己的默认模型，可能恰好是 Claude 模型：那样耗尽的是 Claude 池，得记到 antigravity-claude 名下，
 * 不能因为派的是 antigravity 这一位就把整个 Antigravity（含谷歌池）一起挡掉。模型名认不出就照原成员记。 */
function antigravityPoolMemberId(memberId, model) {
  const id = str(memberId);
  if (id !== 'antigravity') return id;
  return str(model).toLowerCase().startsWith('claude') ? 'antigravity-claude' : id;
}

/** 当前实例的额度窗口；状态接口经 quotaView 读到它，插件关掉时清空。 */
let activeQuotaStore = null;

/** 给状态接口看的两档额度：每档带 exhausted，账号行带打码显示名和换号疑点。 */
export function quotaView(now = Date.now()) {
  return activeQuotaStore === null ? {} : activeQuotaStore.view(now);
}

/**
 * 建成员、Magpie、额度、健康这一块：成员叫法、在跑数与名额快照、Magpie 探活、额度窗口记账、体检报出的额度问题。
 * shared 是各块共用的东西（ctx、resources、state、跟着块走的可变数据、还没拆成块的公共动作），
 * 见 plugins/dispatch/README.md「服务端怎么拆块」。块之间互相调用一律在调用时经 shared 取。
 */
export function createMembersHealth(shared) {
  // 成员额度窗口按账号落在这个插件的数据目录；重启后照原样读回。
  const quotaStore = createQuotaWindows(shared.pluginDataDir);
  activeQuotaStore = quotaStore;
  /** 体检报出额度有问题的成员：这些成员先不派活，等体检说好了再派。 */
  const quotaBlockedMembers = new Set();
  /** 同一份体检行里记下的重置时刻：名额快照告诉任务中心什么时候能再派。 */
  const quotaReportResetAt = new Map();

  /** 体检额度重置的补派定时器：一支就够，挂到最早那个还没到的重置时刻。 */
  let quotaResetTimer = null;

  /** 撤掉旧的补派定时器：新报告来了或插件卸载时收。 */
  function clearQuotaResetTimer() {
    if (quotaResetTimer === null) return;
    globalThis.clearTimeout(quotaResetTimer);
    quotaResetTimer = null;
  }

  /** 已经过了重置时刻（加余量）的成员：从挡人名单和时刻表里拿掉，交回给调用方去补派。 */
  function releaseExpiredQuota(now) {
    const released = [];
    for (const [memberId, resetAt] of quotaReportResetAt) {
      if (Number.isFinite(resetAt) && now >= resetAt + QUOTA_RESET_GRACE_MS)
        released.push(memberId);
    }
    for (const memberId of released) {
      quotaReportResetAt.delete(memberId);
      quotaBlockedMembers.delete(memberId);
    }
    return released;
  }

  /** 按最早的重置时刻挂补派定时器；超过一天的分几跳，免得 setTimeout 溢出。 */
  function scheduleQuotaResetTimer(now = Date.now()) {
    clearQuotaResetTimer();
    let earliest = Infinity;
    for (const resetAt of quotaReportResetAt.values()) {
      if (Number.isFinite(resetAt)) earliest = Math.min(earliest, resetAt);
    }
    if (!Number.isFinite(earliest)) return;
    const delay = Math.max(
      0,
      Math.min(earliest + QUOTA_RESET_GRACE_MS - now, QUOTA_RESET_MAX_TICK_MS),
    );
    const timer = globalThis.setTimeout(() => {
      quotaResetTimer = null;
      const released = releaseExpiredQuota(Date.now());
      for (const memberId of released) void shared.drainDeferred(memberId);
      // 还有更晚的重置时刻就接着挂下一支；一次都没放行就不用重发状态。
      scheduleQuotaResetTimer();
      if (released.length > 0) shared.emitState();
    }, delay);
    // 不该把进程或插件卸载吊住。
    timer.unref?.();
    quotaResetTimer = timer;
  }

  /** 从成员事件里挑出额度事件：本身带着 window/resetAt，或套在 quota/update 里都认。 */
  function quotaEventFields(payload) {
    const record = isRecord(payload) ? payload : {};
    const sources = [record, record['quota'], record['update'], record['payload']];
    for (const candidate of sources) {
      if (!isRecord(candidate)) continue;
      const window = str(candidate['window']);
      const resetAt = candidate['resetAt'];
      if (!QUOTA_WINDOWS.includes(window)) continue;
      if (typeof resetAt !== 'number' || !Number.isFinite(resetAt)) continue;
      return {
        memberId: str(record['memberId'], str(candidate['memberId'])),
        window,
        resetAt,
        source: str(candidate['source']) || 'auto_error',
        usedPercent:
          typeof candidate['usedPercent'] === 'number' && Number.isFinite(candidate['usedPercent'])
            ? candidate['usedPercent']
            : undefined,
      };
    }
    return null;
  }

  /** 把当前账号那档并进 state.memberQuota.members[id].windows，给设置/界面读。 */
  function syncMemberQuotaWindows() {
    const quota = shared.state.memberQuota;
    if (!isRecord(quota) || !isRecord(quota['members'])) return;
    for (const [memberId, raw] of Object.entries(quota['members'])) {
      if (!isRecord(raw)) continue;
      const digest = currentAccount(memberId, process.env);
      const account = digest ?? 'unknown';
      const rows = quotaStore.data[memberId];
      const row = rows !== undefined && isRecord(rows[account]) ? rows[account] : rows?.['unknown'];
      if (!isRecord(row)) continue;
      const windows = {};
      for (const window of QUOTA_WINDOWS) {
        const entry = row[window];
        if (!isRecord(entry) || typeof entry['resetAt'] !== 'number') continue;
        windows[window] = {
          resetAt: entry['resetAt'],
          source: str(entry['source']) || 'auto_error',
          observedAt: typeof entry['observedAt'] === 'number' ? entry['observedAt'] : Date.now(),
          account,
        };
      }
      if (Object.keys(windows).length === 0) continue;
      raw['windows'] = windows;
    }
  }

  /** 收到成员的额度事件或失败原文：按账号落盘，再并进名额状态。 */
  function rememberQuotaEvent(fields, extra = {}) {
    const memberId = str(fields['memberId']);
    if (memberId === '') return;
    const now = Date.now();
    const digest = currentAccount(memberId, process.env);
    quotaStore.merge({
      ...fields,
      memberId,
      account: digest ?? 'unknown',
      display: currentAccountDisplay(memberId, process.env),
      now,
      ...extra,
    });
    quotaStore.save();
    syncMemberQuotaWindows();
  }

  /** 一条额度失败：原文能认出重置时刻就记下那一档耗尽时刻，认不出只记耗尽。
   * 记在哪个成员编号下先过一遍池子判定：Antigravity 的 Claude 池耗尽记到 antigravity-claude，不牵连谷歌池。 */
  function recordQuotaFailure(failure, title) {
    const memberId = antigravityPoolMemberId(str(failure?.['memberId']), str(failure?.['model']));
    if (memberId === '') return;
    const now = Date.now();
    const raw = [title, str(failure?.['message']), str(failure?.['body'])]
      .filter((item) => item !== '')
      .join('\n');
    const found = parseQuotaReset(raw, now);
    if (found === null) return;
    const windows = QUOTA_WINDOWS.includes(found.window) ? [found.window] : QUOTA_WINDOWS;
    const digest = currentAccount(memberId, process.env);
    for (const window of windows) {
      quotaStore.merge({
        memberId,
        account: digest ?? 'unknown',
        display: currentAccountDisplay(memberId, process.env),
        window,
        resetAt: found.resetAt,
        source: 'auto_error',
        now,
        exhaustedAt: now,
      });
    }
    quotaStore.save();
    syncMemberQuotaWindows();
  }

  /** 风的家：和风自己一样，设了 FENG_HOME 就用它，否则是仓库里的 apps/风/。 */
  function fengHomeDir() {
    return process.env['FENG_HOME'] ?? fileURLToPath(new URL('../../../apps/风/', import.meta.url));
  }

  /**
   * 风走 Magpie 时设置里「模型.地址」那一段：最多 30 秒读一次盘，派活一秒好几件也只读一次。
   * 读不到（风没接 Magpie、插件拿不到文件）给空串，调用方据此不探。
   */
  let magpieAddressAt = -MAGPIE_PROBE_CACHE_MS;
  /** 这一次读盘的结果（Promise）：读盘是异步的，同段窗口里几件活一起来只读一次、都拿同一份。 */
  let magpieAddressRead = null;
  async function magpieAddress() {
    const now = Date.now();
    if (magpieAddressRead !== null && now - magpieAddressAt < MAGPIE_PROBE_CACHE_MS) {
      return await magpieAddressRead;
    }
    magpieAddressAt = now;
    magpieAddressRead = readMagpieAddress();
    return await magpieAddressRead;
  }

  /** 读风设置里的「模型.地址」：文件不在、没接 Magpie、拿不到文件都给空串，不往外抛。 */
  async function readMagpieAddress() {
    try {
      const fs =
        typeof shared.ctx.fs === 'function'
          ? shared.ctx.fs({ readonlyAllow: [fengHomeDir()] })
          : null;
      if (fs === null || typeof fs.readText !== 'function') return '';
      return magpieAddressIn(await fs.readText(join(fengHomeDir(), '设置.json')));
    } catch {
      return '';
    }
  }

  /** 地址结尾的斜杠不算区别。 */
  function withoutSlash(value) {
    return String(value ?? '')
      .trim()
      .replace(/\/+$/u, '');
  }

  /**
   * 这个成员的模型是不是走本机 Magpie：只有风这个成员默认走（它的设置里「模型.地址」就是 Magpie），
   * 别的成员各走自己的命令行。风改用自己接入的模型服务时请求不经过 Magpie，不用探。
   * 返回要探的地址，空串表示不探。读设置是异步的，调用方要 await。
   */
  async function magpieAddressFor(memberId, config) {
    if (memberId !== FENG_MEMBER_ID) return '';
    const address = await magpieAddress();
    if (address === '') return '';
    const role = config?.groupId === BUTLER_GROUP_ID ? 'butler' : 'feng';
    const launch = shared.fengModelLaunch(role);
    if (launch !== null && withoutSlash(launch.baseUrl) !== withoutSlash(address)) return '';
    return address;
  }

  /** Magpie 上一次探活是连不上还是连得上：只记状态变了那一次，免得每 30 秒刷一条通知。 */
  let magpieWasDown = false;

  /**
   * Magpie 这会儿连不上没有：探一次（结果缓存 30 秒），连不上时状态变了才记一条通知。
   * 只在真要探的成员上调用，别的成员连拿地址这一步都不走，派活快慢不受影响。
   */
  async function magpieDown(address) {
    const probe =
      typeof shared.resources?.magpieProbe === 'function'
        ? shared.resources.magpieProbe
        : probeMagpie;
    let up;
    try {
      up = (await probe(address)) === true;
    } catch {
      up = false;
    }
    if (up) {
      magpieWasDown = false;
      return false;
    }
    if (!magpieWasDown) {
      magpieWasDown = true;
      shared.notices.emitNotice('duty_blocked', MAGPIE_DOWN_NOTICE);
    }
    return true;
  }

  /** Magpie 连不上挡下的件：队里还有这类件时每 60 秒借 drainDeferred 再探一次，连上就按原顺序补派。 */
  const MAGPIE_RETRY_MS = 60_000;
  /** 只挂一支 Magpie 补派定时器，到点收掉再按队里剩下的件重新挂。 */
  let magpieRetryTimer = null;

  function clearMagpieRetryTimer() {
    if (magpieRetryTimer === null) return;
    globalThis.clearTimeout(magpieRetryTimer);
    magpieRetryTimer = null;
  }

  /** 还因 Magpie 连不上排着的件属于哪些成员。 */
  function magpieBlockedMembers() {
    const members = new Set();
    for (const item of shared.state.deferredDispatches.values()) {
      if (!isRecord(item)) continue;
      const config = item['config'];
      if (!isRecord(config) || config['magpieBlocked'] !== true) continue;
      const memberId = str(config['memberId']);
      if (memberId !== '') members.add(memberId);
    }
    return members;
  }

  /** 队里有 Magpie 挡的件才挂 60 秒定时器；到点补派后仍挡着就接着挂，没这类件就停。 */
  function scheduleMagpieRetry() {
    clearMagpieRetryTimer();
    const members = magpieBlockedMembers();
    if (members.size === 0) return;
    const timer = globalThis.setTimeout(() => {
      magpieRetryTimer = null;
      void (async () => {
        for (const memberId of members) await shared.drainDeferred(memberId);
        scheduleMagpieRetry();
        shared.emitState();
      })();
    }, MAGPIE_RETRY_MS);
    timer.unref?.();
    magpieRetryTimer = timer;
  }
  const CLI_HEALTH_LABELS = {
    codex: 'Codex 命令行（codex）',
    antigravity: 'Antigravity 命令行（agy）',
    'antigravity-claude': 'Antigravity 命令行（Claude 池，agy）',
  };
  /** 成员显示名：注册表登记的名字优先；风、Marvis 没登记时也叫得出名字。 */
  function memberLabel(memberId) {
    const label = shared.registry()?.get?.(memberId)?.label;
    if (typeof label === 'string' && label !== '') return label;
    if (memberId === FENG_MEMBER_ID) return FENG_LABEL;
    return memberId === 'marvis' ? 'Marvis' : String(memberId ?? '');
  }
  /** 体检和在不在岗提示里用的成员名：把命令行和同名桌面软件分开，不改注册表原 label。 */
  function memberHealthLabel(memberId) {
    if (typeof memberId === 'string' && Object.hasOwn(CLI_HEALTH_LABELS, memberId)) {
      return CLI_HEALTH_LABELS[memberId];
    }
    const label = memberLabel(memberId);
    if (memberId === FENG_MEMBER_ID || memberId === 'marvis' || memberId === 'claude') {
      return label;
    }
    if (label === '' || label.includes('命令行')) return label;
    return shared.registry()?.get?.(memberId) !== undefined ? `${label}的命令行` : label;
  }

  function hasRunningSessionFor(memberId) {
    return shared.state.runningSessions.some(
      (session) =>
        session.memberId === memberId && session.status !== 'closed' && session.status !== 'idle',
    );
  }

  function quotaBlocked(memberId) {
    if (!quotaBlockedMembers.has(memberId)) return false;
    // 体检带着重置时刻的，过点（加余量）就不再挡；没带时刻的照旧等下一份体检报告。
    const resetAt = quotaReportResetAt.get(memberId);
    if (resetAt !== undefined && Date.now() >= resetAt + QUOTA_RESET_GRACE_MS) return false;
    return true;
  }

  function applyHealthReport(payload) {
    const report = isRecord(payload?.['report']) ? payload['report'] : {};
    const rows = Array.isArray(report['rows']) ? report['rows'] : [];
    const blocked = new Set();
    const resetAtByMember = new Map();
    for (const row of rows) {
      if (!isRecord(row) || typeof row['id'] !== 'string') continue;
      const checks = Array.isArray(row['checks']) ? row['checks'] : [];
      const quotaCheck = checks.find(
        (check) => isRecord(check) && check['name'] === 'quota' && check['status'] === '有问题',
      );
      if (quotaCheck === undefined) continue;
      blocked.add(row['id']);
      const resetAt = resetAtOf(
        quotaCheck['resetAt'],
        row['resetAt'],
        quotaCheck['detail'],
        row['line'],
      );
      if (resetAt !== undefined) {
        resetAtByMember.set(
          row['id'],
          earlierPendingResetAt(resetAtByMember.get(row['id']), resetAt, 0),
        );
      }
    }
    // 新报告来了先撤旧定时器：挡人名单和重置时刻都按这一份重算。
    clearQuotaResetTimer();
    quotaBlockedMembers.clear();
    quotaReportResetAt.clear();
    for (const memberId of blocked) quotaBlockedMembers.add(memberId);
    for (const [memberId, resetAt] of resetAtByMember) quotaReportResetAt.set(memberId, resetAt);
    // 报告里就带着过期时刻的当场放行；剩下的按最早重置时刻挂一支补派定时器。
    releaseExpiredQuota(Date.now());
    scheduleQuotaResetTimer();
    for (const memberId of new Set(
      [...blocked, ...shared.state.deferredDispatches.values()].map((item) =>
        typeof item === 'string' ? item : item.config.memberId,
      ),
    )) {
      if (!quotaBlocked(memberId)) void shared.drainDeferred(memberId);
    }
    shared.emitState();
  }

  /** 在跑数按成员数：已关闭或空闲的会话不算占名额。 */
  function runningCountsByMember() {
    const counts = {};
    for (const session of shared.state.runningSessions) {
      if (!isRecord(session)) {
        continue;
      }
      const status = str(session['status']);
      if (status === 'closed' || status === 'idle') {
        continue;
      }
      const memberId = str(session['memberId'], 'fake-member');
      counts[memberId] = (counts[memberId] ?? 0) + 1;
    }
    return counts;
  }

  /** 额度用完的成员最早还没到的重置时刻：额度窗口和体检额度行里取，都没有就是 undefined。 */
  function quotaResetAtOf(memberId, now) {
    let earliest = quotaReportResetAt.get(memberId);
    const windows = shared.state.memberQuota?.members?.[memberId]?.windows;
    if (isRecord(windows)) {
      for (const window of Object.values(windows)) {
        if (isRecord(window)) earliest = earlierPendingResetAt(earliest, window['resetAt'], now);
      }
    }
    return earlierPendingResetAt(earliest, undefined, now);
  }

  /**
   * 任务中心右栏用的逐成员名额快照（只读）：上限、在跑数、空着原因，额度用完时带最早的重置时刻，
   * 现算不落盘、不对外写。成员来源：配置里的成员、在岗表、在跑的、额度有问题的。
   */
  function memberCapacity() {
    const running = runningCountsByMember();
    const now = Date.now();
    const members = new Set([
      ...Object.keys(shared.state.memberQuota?.members ?? {}),
      ...Object.keys(shared.state.memberQuota?.duty ?? {}),
      ...Object.keys(running),
      ...quotaBlockedMembers,
    ]);
    return [...members].map((id) => {
      const reason = memberIdleReason(id);
      const resetAt = reason === 'quota' ? quotaResetAtOf(id, now) : undefined;
      return {
        id,
        limit: shared.limitOf(id),
        running: running[id] ?? 0,
        reason,
        ...(resetAt === undefined ? {} : { resetAt }),
      };
    });
  }

  /** 空着原因：额度问题优先，再休息、不在岗、内存不够；都没有给空串。 */
  function memberIdleReason(memberId) {
    if (quotaBlocked(memberId)) return 'quota';
    if (shared.restingUntil(memberId) !== null) return 'rest';
    if (shared.state.memberQuota?.duty?.[memberId] === false) return 'offDuty';
    if (
      shared.state.dispatchFailures.some(
        (failure) =>
          failure.memberId === memberId &&
          Array.isArray(failure.reasons) &&
          failure.reasons.includes('memory_low'),
      )
    ) {
      return 'memory';
    }
    return '';
  }

  /** 插件卸载：额度窗口不带着走，重开时照数据目录重新读盘；补派定时器也一并收掉。 */
  function dispose() {
    clearQuotaResetTimer();
    clearMagpieRetryTimer();
    activeQuotaStore = null;
  }

  /** 只收体检额度重置和 Magpie 连不上的补派定时器，给卸载流程单独接一处。 */
  function disposeQuotaReset() {
    clearQuotaResetTimer();
    clearMagpieRetryTimer();
  }

  return {
    // 额度：成员事件里的额度窗口、失败原文记账、并进名额状态；
    // quotaResetAtOf 给派活排队原因带「什么时候能再派」。
    quotaEventFields,
    quotaResetAtOf,
    rememberQuotaEvent,
    recordQuotaFailure,
    syncMemberQuotaWindows,
    // Magpie：风走本机 Magpie 时才探活。
    magpieAddressFor,
    magpieDown,
    scheduleMagpieRetry,
    // 成员：叫法、体检命令行名、在跑数、名额快照与空着原因。
    memberLabel,
    memberHealthLabel,
    hasRunningSessionFor,
    runningCountsByMember,
    memberCapacity,
    memberIdleReason,
    // 健康：体检报出的额度问题成员和体检回帧。
    quotaBlocked,
    applyHealthReport,
    dispose,
    disposeQuotaReset,
  };
}
