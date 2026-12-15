/**
 * 「我的资源」的纯函数：一条资源长什么样、怎么校验、离续费或到期还有几天、清单怎么排、哪些该提醒。
 * 插件后端（server/index.mjs）和给 AI 的只读工具（mcp/server.mjs）都从这里取，同一套口径只写一处。
 * 不碰文件、不碰时钟：「今天」由调用方按本机时间算好传进来（todayKey）。
 */

/** 状态：有效、已过期、暂停。 */
export const STATUSES = Object.freeze(['active', 'expired', 'paused']);
/** 周期：月付、年付、周付、一次性、其他；不填是空串。 */
export const CYCLES = Object.freeze(['month', 'year', 'week', 'once', 'other']);
/** 那个日子是续费日还是到期日。 */
export const DATE_KINDS = Object.freeze(['renew', 'expire']);

/** 离续费或到期还剩几天以内算「快到期」，也是发系统通知的提前量。 */
export const REMIND_DAYS = 3;

/** 离日子的远近：过了、快到、还早、没填日子；暂停、已过期的另算，排在后面。 */
export const EXPIRY_KINDS = Object.freeze([
  'overdue',
  'soon',
  'later',
  'none',
  'paused',
  'expired',
]);

export const LIMITS = Object.freeze({
  name: 80,
  plan: 80,
  price: 40,
  text: 200,
  source: 300,
  aiName: 40,
  aiUsers: 10,
  benefits: 30,
  promos: 20,
  resources: 500,
});

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/u;
const DAY_MS = 24 * 60 * 60 * 1000;

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function clip(value, max) {
  const chars = [...value];
  return chars.length > max ? chars.slice(0, max).join('') : value;
}

/** 一行字：去首尾空白、压掉换行、截到上限；不是字符串当空串。 */
export function lineOf(value, max) {
  return typeof value === 'string' ? clip(value.replace(/\s+/gu, ' ').trim(), max) : '';
}

function pad(value) {
  return String(value).padStart(2, '0');
}

/** 「YYYY-MM-DD」且真有这一天就原样返回，否则空串。 */
export function dateOf(value) {
  if (typeof value !== 'string') return '';
  const text = value.trim();
  const match = DATE_PATTERN.exec(text);
  if (match === null) return '';
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const at = new Date(Date.UTC(year, month - 1, day));
  if (at.getUTCFullYear() !== year || at.getUTCMonth() !== month - 1 || at.getUTCDate() !== day) {
    return '';
  }
  return text;
}

/** 本机时间的「今天」，写成 YYYY-MM-DD。 */
export function todayKey(now = Date.now()) {
  const at = new Date(now);
  return `${String(at.getFullYear())}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
}

function dayNumber(key) {
  const match = DATE_PATTERN.exec(key);
  if (match === null) return Number.NaN;
  return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) / DAY_MS;
}

/** 从 from 到 to 差几天（to 在后为正）；有一个不是合法日子就回 null。 */
export function daysBetween(from, to) {
  if (dateOf(from) === '' || dateOf(to) === '') return null;
  return Math.round(dayNumber(to) - dayNumber(from));
}

function aiUsersOf(value) {
  const list = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split(/[,，、]/u)
      : [];
  const names = [];
  for (const item of list) {
    const name = lineOf(item, LIMITS.aiName);
    if (name !== '' && !names.includes(name)) names.push(name);
    if (names.length >= LIMITS.aiUsers) break;
  }
  return names;
}

/** 一条权益：是什么、额度、怎么用、哪些 AI 能用；四样都空就当没有。 */
export function benefitOf(value) {
  if (!isRecord(value)) return null;
  const benefit = {
    what: lineOf(value['what'], LIMITS.text),
    quota: lineOf(value['quota'], LIMITS.text),
    howTo: lineOf(value['howTo'], LIMITS.text),
    aiUsers: aiUsersOf(value['aiUsers']),
  };
  return benefit.what === '' &&
    benefit.quota === '' &&
    benefit.howTo === '' &&
    benefit.aiUsers.length === 0
    ? null
    : benefit;
}

/** 一个临时活动：写了什么、起止日子；「到你说停为止」时不要结束日。 */
export function promoOf(value) {
  if (!isRecord(value)) return null;
  const untilStopped = value['untilStopped'] === true;
  const promo = {
    what: lineOf(value['what'], LIMITS.text),
    start: dateOf(value['start']),
    end: untilStopped ? '' : dateOf(value['end']),
    untilStopped,
  };
  return promo.what === '' && promo.start === '' && promo.end === '' ? null : promo;
}

function listOf(value, parse, max) {
  if (!Array.isArray(value)) return [];
  const items = [];
  for (const item of value) {
    const parsed = parse(item);
    if (parsed !== null) items.push(parsed);
    if (items.length >= max) break;
  }
  return items;
}

function finiteTime(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

/**
 * 用户能填的那些字段，逐字段兜底：类型不对按空值，坏一段只丢这一段。
 * 读盘、读命令、给 AI 都过它，三条路交回的形状一样。
 */
export function fieldsOf(value) {
  const record = isRecord(value) ? value : {};
  return {
    name: lineOf(record['name'], LIMITS.name),
    plan: lineOf(record['plan'], LIMITS.plan),
    price: lineOf(record['price'], LIMITS.price),
    cycle: CYCLES.includes(record['cycle']) ? record['cycle'] : '',
    date: dateOf(record['date']),
    dateKind: DATE_KINDS.includes(record['dateKind']) ? record['dateKind'] : 'renew',
    status: STATUSES.includes(record['status']) ? record['status'] : 'active',
    benefits: listOf(record['benefits'], benefitOf, LIMITS.benefits),
    promos: listOf(record['promos'], promoOf, LIMITS.promos),
    source: lineOf(record['source'], LIMITS.source),
    checkedOn: dateOf(record['checkedOn']),
  };
}

/** 磁盘上读回的一条：没名字的丢掉；id 不合格返回 id 为空，由存储补一个。 */
export function resourceOf(value) {
  if (!isRecord(value)) return null;
  const fields = fieldsOf(value);
  if (fields.name === '') return null;
  const id =
    typeof value['id'] === 'string' && /^[A-Za-z0-9_-]{1,64}$/u.test(value['id'])
      ? value['id']
      : '';
  const createdAt = finiteTime(value['createdAt']);
  return {
    id,
    ...fields,
    createdAt,
    updatedAt: finiteTime(value['updatedAt']) || createdAt,
  };
}

/**
 * 新增、编辑时的严格检查：名字必填，日子要么不填、要么是真有的一天，
 * 活动的结束不能早于开始。回 { ok, fields } 或 { ok:false, error }，error 是给人看的中文。
 */
export function checkInput(value) {
  const record = isRecord(value) ? value : {};
  const fields = fieldsOf(record);
  if (fields.name === '') return { ok: false, error: '先写上名称' };
  const rawDate = typeof record['date'] === 'string' ? record['date'].trim() : '';
  if (rawDate !== '' && fields.date === '') {
    return { ok: false, error: '续费或到期日要写成 2026-01-31 这样的日子' };
  }
  const rawChecked = typeof record['checkedOn'] === 'string' ? record['checkedOn'].trim() : '';
  if (rawChecked !== '' && fields.checkedOn === '') {
    return { ok: false, error: '核对日期要写成 2026-01-31 这样的日子' };
  }
  const rawPromos = Array.isArray(record['promos']) ? record['promos'] : [];
  for (const raw of rawPromos) {
    if (!isRecord(raw)) continue;
    for (const key of ['start', 'end']) {
      if (key === 'end' && raw['untilStopped'] === true) continue;
      const text = typeof raw[key] === 'string' ? raw[key].trim() : '';
      if (text !== '' && dateOf(text) === '') {
        return { ok: false, error: '临时活动的起止日要写成 2026-01-31 这样的日子' };
      }
    }
  }
  for (const promo of fields.promos) {
    if (promo.what === '') return { ok: false, error: '临时活动要写上是什么活动' };
    const span = promo.start === '' || promo.end === '' ? 0 : daysBetween(promo.start, promo.end);
    if (span !== null && span < 0) {
      return { ok: false, error: `「${promo.what}」的结束日早于开始日` };
    }
  }
  return { ok: true, fields };
}

/** 离续费或到期日还有几天、算哪一档。暂停、已过期的不看日子远近，另成一档。 */
export function expiryOf(resource, today) {
  const date = isRecord(resource) ? dateOf(resource['date']) : '';
  const daysLeft = date === '' ? null : daysBetween(today, date);
  const status = isRecord(resource) ? resource['status'] : '';
  if (status === 'expired') return { kind: 'expired', daysLeft };
  if (status === 'paused') return { kind: 'paused', daysLeft };
  if (daysLeft === null) return { kind: 'none', daysLeft: null };
  if (daysLeft < 0) return { kind: 'overdue', daysLeft };
  if (daysLeft <= REMIND_DAYS) return { kind: 'soon', daysLeft };
  return { kind: 'later', daysLeft };
}

/** 一个临时活动现在怎样：还没开始、进行中、快结束、已结束；「到你说停为止」的一直算进行中。 */
export function promoStateOf(promo, today) {
  if (!isRecord(promo)) return { kind: 'ongoing', daysLeft: null };
  const start = dateOf(promo['start']);
  if (start !== '' && (daysBetween(today, start) ?? 0) > 0) {
    return { kind: 'upcoming', daysLeft: null };
  }
  if (promo['untilStopped'] === true) return { kind: 'ongoing', daysLeft: null };
  const end = dateOf(promo['end']);
  if (end === '') return { kind: 'ongoing', daysLeft: null };
  const daysLeft = daysBetween(today, end) ?? 0;
  if (daysLeft < 0) return { kind: 'ended', daysLeft };
  if (daysLeft <= REMIND_DAYS) return { kind: 'ending', daysLeft };
  return { kind: 'ongoing', daysLeft };
}

function nameOrder(a, b) {
  return a.name.localeCompare(b.name, 'zh-Hans-CN') || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/**
 * 清单的先后：过了日子还标着有效的最前（要去改日子或续费），再是快到期、还早的（越近越前），
 * 然后没填日子的、暂停的、已过期的。同一档里按名字。返回新数组，每条带上 expiry。
 */
export function sortResources(resources, today) {
  const rank = (kind) => EXPIRY_KINDS.indexOf(kind);
  return resources
    .map((resource) => ({ ...resource, expiry: expiryOf(resource, today) }))
    .sort((a, b) => {
      const byKind = rank(a.expiry.kind) - rank(b.expiry.kind);
      if (byKind !== 0) return byKind;
      const left = a.expiry.daysLeft ?? Number.POSITIVE_INFINITY;
      const right = b.expiry.daysLeft ?? Number.POSITIVE_INFINITY;
      if (left !== right && a.expiry.kind !== 'expired' && a.expiry.kind !== 'paused') {
        return left - right;
      }
      return nameOrder(a, b);
    });
}

const DATE_KIND_TEXT = Object.freeze({ renew: '续费', expire: '到期' });

function whenText(daysLeft) {
  return daysLeft === 0 ? '今天' : `${String(daysLeft)} 天后`;
}

function endText(daysLeft) {
  return daysLeft === 0 ? '今天结束' : `${String(daysLeft)} 天后结束`;
}

/**
 * 该发的提醒：有效的资源离续费或到期还剩 0 到 3 天，或者有效资源的临时活动 0 到 3 天内结束。
 * 每条带一个 key（资源、哪一类、日子），发过的 key 记在 sent 里就不再发；日子改了 key 跟着变，会再提醒一次。
 */
export function dueReminders(resources, today, sent = new Set()) {
  const due = [];
  for (const resource of resources) {
    if (!isRecord(resource) || resource['status'] !== 'active') continue;
    const name = lineOf(resource['name'], LIMITS.name);
    const id = typeof resource['id'] === 'string' ? resource['id'] : '';
    if (name === '' || id === '') continue;
    const expiry = expiryOf(resource, today);
    if (expiry.kind === 'soon' && expiry.daysLeft !== null) {
      const kind = DATE_KINDS.includes(resource['dateKind']) ? resource['dateKind'] : 'renew';
      const key = `${id}|${kind}|${String(resource['date'])}`;
      if (!sent.has(key)) {
        const plan = lineOf(resource['plan'], LIMITS.plan);
        due.push({
          key,
          title: `「${name}」${whenText(expiry.daysLeft)}${DATE_KIND_TEXT[kind]}`,
          body: [`${DATE_KIND_TEXT[kind]}日 ${String(resource['date'])}`, plan]
            .filter((part) => part !== '')
            .join('，'),
        });
      }
    }
    const promos = Array.isArray(resource['promos']) ? resource['promos'] : [];
    for (const promo of promos) {
      const state = promoStateOf(promo, today);
      if (state.kind !== 'ending' || state.daysLeft === null) continue;
      const what = lineOf(promo['what'], LIMITS.text);
      const key = `${id}|promo|${String(promo['end'])}|${what}`;
      if (sent.has(key)) continue;
      due.push({
        key,
        title: `「${name}」的活动「${what}」${endText(state.daysLeft)}`,
        body: `${what}，到 ${String(promo['end'])} 为止`,
      });
    }
  }
  return due;
}

/** 给 AI 看的筛选：关键词（名称、套餐、权益、活动都搜）、哪个 AI 能用、要不要带上已过期的。 */
export function queryResources(resources, filter = {}) {
  const record = isRecord(filter) ? filter : {};
  const keyword = lineOf(record['keyword'], 80).toLowerCase();
  const ai = lineOf(record['ai'], LIMITS.aiName).toLowerCase();
  const withExpired = record['includeExpired'] === true;
  return resources.filter((resource) => {
    if (!withExpired && resource.status === 'expired') return false;
    if (ai !== '') {
      const users = resource.benefits.flatMap((benefit) => benefit.aiUsers);
      if (!users.some((name) => name.toLowerCase().includes(ai))) return false;
    }
    if (keyword === '') return true;
    const haystack = [
      resource.name,
      resource.plan,
      resource.source,
      ...resource.benefits.flatMap((benefit) => [
        benefit.what,
        benefit.quota,
        benefit.howTo,
        ...benefit.aiUsers,
      ]),
      ...resource.promos.map((promo) => promo.what),
    ]
      .join('\n')
      .toLowerCase();
    return haystack.includes(keyword);
  });
}
