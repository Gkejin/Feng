/**
 * 成员名额：派活配置.json 里每个成员的并发上限、休息时段和在不在岗。外壳读好交给派活插件，派活照它挡活：
 * 上限满了排队，休息时段里不派新活，不在岗的不派；已经跑着的会话一概不动。
 * 外壳和派活插件都用这里的算法，设置页上「下次休息」和派活真正停手的时刻对得上。
 */

/** 一条休息规则：从「首次」那一刻起，每隔 everyMinutes 分钟休 restMinutes 分钟。 */
export interface MemberRestRule {
  /** 第一次休息从哪一刻起，本机时间，写成 YYYY-MM-DD HH:MM。 */
  readonly first: string;
  readonly everyMinutes: number;
  readonly restMinutes: number;
}

export interface MemberQuota {
  /** 同时最多几个会话；配置里没写对就是 null，派活照默认上限。 */
  readonly limit: number | null;
  readonly rest: MemberRestRule | null;
}

export interface DispatchQuota {
  readonly members: Readonly<Record<string, MemberQuota>>;
  /** 在不在岗：false 的不派；没写的算在岗。 */
  readonly duty: Readonly<Record<string, boolean>>;
  /** 这一份的指纹：派活插件在状态里报回来，外壳对不上就再交一次。 */
  readonly stamp: string;
}

export interface RestStatus {
  readonly resting: boolean;
  /** 正在休息时休到哪一刻（毫秒），没在休息是 null。 */
  readonly until: number | null;
  /** 下一次休息从哪一刻起（毫秒）。 */
  readonly nextStart: number;
}

const MINUTE_MS = 60_000;

/** 本机时间 YYYY-MM-DD HH:MM（中间可以是空格或 T）换成毫秒；写错或日子不存在给 null。 */
export function parseLocalMinute(value: string): number | null {
  const match = /^(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{2})$/u.exec(String(value).trim());
  if (match === null) return null;
  const [year, month, day, hour, minute] = match.slice(1).map(Number) as [
    number,
    number,
    number,
    number,
    number,
  ];
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) return null;
  const date = new Date(year, month - 1, day, hour, minute);
  return date.getMonth() === month - 1 && date.getDate() === day ? date.getTime() : null;
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

/** 休息规则写得对不对：首次能认、两个分钟数是正整数、休息短于间隔。 */
export function isValidRestRule(rule: MemberRestRule): boolean {
  return (
    parseLocalMinute(rule.first) !== null &&
    isPositiveInteger(rule.everyMinutes) &&
    isPositiveInteger(rule.restMinutes) &&
    rule.restMinutes < rule.everyMinutes
  );
}

/**
 * 这一刻在不在休息。还没到首次：没在休息，下一次就是首次；过了首次：落在哪一轮的前 restMinutes 分钟里就在休息。
 * 规则没写对给 null，当它没设休息。算法与旧派活名额脚本的 restStatus 一致。
 */
export function restStatusAt(rule: MemberRestRule, now: number): RestStatus | null {
  if (!isValidRestRule(rule)) return null;
  const first = parseLocalMinute(rule.first)!;
  const every = rule.everyMinutes * MINUTE_MS;
  const rest = rule.restMinutes * MINUTE_MS;
  if (now < first) return { resting: false, until: null, nextStart: first };
  const cycleStart = first + Math.floor((now - first) / every) * every;
  if (now < cycleStart + rest) {
    return { resting: true, until: cycleStart + rest, nextStart: cycleStart + every };
  }
  return { resting: false, until: null, nextStart: cycleStart + every };
}

/** 指纹：成员按编号排好、在岗按编号排好再拼成一串；内容一样指纹就一样，键的先后不影响。 */
export function dispatchQuotaStamp(
  members: Readonly<Record<string, MemberQuota>>,
  duty: Readonly<Record<string, boolean>>,
): string {
  const memberPart = Object.keys(members)
    .sort()
    .map((id) => {
      const entry = members[id]!;
      const rest =
        entry.rest === null
          ? '-'
          : `${entry.rest.first}/${entry.rest.everyMinutes}/${entry.rest.restMinutes}`;
      return `${id}:${entry.limit ?? '-'}:${rest}`;
    })
    .join(';');
  const dutyPart = Object.keys(duty)
    .sort()
    .map((id) => `${id}=${duty[id] === false ? 0 : 1}`)
    .join(';');
  return `${memberPart}|${dutyPart}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function restRuleOf(value: unknown): MemberRestRule | null {
  if (!isRecord(value)) return null;
  const rule = {
    first: typeof value['first'] === 'string' ? value['first'] : '',
    everyMinutes: value['everyMinutes'] as number,
    restMinutes: value['restMinutes'] as number,
  };
  return isValidRestRule(rule) ? rule : null;
}

/**
 * 收到的名额先过一遍：不是对象给 null，派活就当没收到、照默认上限派。
 * 单个成员写坏的那一项按没写处理（上限 null、不休息），不连累别的成员；指纹按过完的内容重算。
 */
export function parseDispatchQuota(value: unknown): DispatchQuota | null {
  if (!isRecord(value) || !isRecord(value['members'])) return null;
  const members: Record<string, MemberQuota> = {};
  for (const [id, raw] of Object.entries(value['members'])) {
    if (id === '' || !isRecord(raw)) continue;
    members[id] = {
      limit: isPositiveInteger(raw['limit']) ? raw['limit'] : null,
      rest: restRuleOf(raw['rest']),
    };
  }
  const duty: Record<string, boolean> = {};
  if (isRecord(value['duty'])) {
    for (const [id, onDuty] of Object.entries(value['duty'])) {
      if (id !== '' && typeof onDuty === 'boolean') duty[id] = onDuty;
    }
  }
  return { members, duty, stamp: dispatchQuotaStamp(members, duty) };
}
