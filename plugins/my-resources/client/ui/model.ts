/**
 * 「我的资源」整页的纯函数：后端回来的清单逐字段兜底解析，状态、周期、离到期几天换成中文，
 * 表单草稿和要发给后端的字段互转。不碰宿主、不碰时钟，单测直接引。
 */

export type Status = 'active' | 'expired' | 'paused';
export type Cycle = '' | 'month' | 'year' | 'week' | 'once' | 'other';
export type DateKind = 'renew' | 'expire';
export type ExpiryKind = 'overdue' | 'soon' | 'later' | 'none' | 'paused' | 'expired';

export interface Benefit {
  readonly what: string;
  readonly quota: string;
  readonly howTo: string;
  readonly aiUsers: readonly string[];
}

export interface Promo {
  readonly what: string;
  readonly start: string;
  readonly end: string;
  readonly untilStopped: boolean;
}

export interface ResourceView {
  readonly id: string;
  readonly name: string;
  readonly plan: string;
  readonly price: string;
  readonly cycle: Cycle;
  readonly date: string;
  readonly dateKind: DateKind;
  readonly status: Status;
  readonly benefits: readonly Benefit[];
  readonly promos: readonly Promo[];
  readonly source: string;
  readonly checkedOn: string;
  readonly updatedAt: number;
  readonly expiry: { readonly kind: ExpiryKind; readonly daysLeft: number | null };
}

export const STATUS_OPTIONS: readonly { readonly id: Status; readonly label: string }[] = [
  { id: 'active', label: '有效' },
  { id: 'paused', label: '暂停' },
  { id: 'expired', label: '已过期' },
];

export const CYCLE_OPTIONS: readonly { readonly id: Cycle; readonly label: string }[] = [
  { id: '', label: '不写' },
  { id: 'month', label: '月付' },
  { id: 'year', label: '年付' },
  { id: 'week', label: '周付' },
  { id: 'once', label: '一次性' },
  { id: 'other', label: '其他' },
];

export const DATE_KIND_OPTIONS: readonly { readonly id: DateKind; readonly label: string }[] = [
  { id: 'renew', label: '续费日' },
  { id: 'expire', label: '到期日' },
];

const STATUSES: readonly string[] = STATUS_OPTIONS.map((item) => item.id);
const CYCLES: readonly string[] = CYCLE_OPTIONS.map((item) => item.id);
const EXPIRY_KINDS: readonly string[] = ['overdue', 'soon', 'later', 'none', 'paused', 'expired'];
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/u;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function dateOf(value: unknown): string {
  return typeof value === 'string' && DATE_PATTERN.test(value) ? value : '';
}

function benefitOf(value: unknown): Benefit | null {
  if (!isRecord(value)) return null;
  const aiUsers = Array.isArray(value['aiUsers'])
    ? value['aiUsers'].filter((item): item is string => typeof item === 'string' && item !== '')
    : [];
  return {
    what: textOf(value['what']),
    quota: textOf(value['quota']),
    howTo: textOf(value['howTo']),
    aiUsers,
  };
}

function promoOf(value: unknown): Promo | null {
  if (!isRecord(value)) return null;
  return {
    what: textOf(value['what']),
    start: dateOf(value['start']),
    end: dateOf(value['end']),
    untilStopped: value['untilStopped'] === true,
  };
}

function listOf<T>(value: unknown, parse: (item: unknown) => T | null): T[] {
  if (!Array.isArray(value)) return [];
  const items: T[] = [];
  for (const item of value) {
    const parsed = parse(item);
    if (parsed !== null) items.push(parsed);
  }
  return items;
}

function expiryOf(value: unknown): ResourceView['expiry'] {
  const record = isRecord(value) ? value : {};
  const kind = record['kind'];
  const daysLeft = record['daysLeft'];
  return {
    kind: typeof kind === 'string' && EXPIRY_KINDS.includes(kind) ? (kind as ExpiryKind) : 'none',
    daysLeft: typeof daysLeft === 'number' && Number.isFinite(daysLeft) ? daysLeft : null,
  };
}

/** 一条资源：没编号、没名字的整条不要；别的字段坏了按空值，不让一个坏字段拖垮整页。 */
export function resourceOf(value: unknown): ResourceView | null {
  if (!isRecord(value)) return null;
  const id = textOf(value['id']);
  const name = textOf(value['name']);
  if (id === '' || name === '') return null;
  const status = textOf(value['status']);
  const cycle = textOf(value['cycle']);
  const updatedAt = value['updatedAt'];
  return {
    id,
    name,
    plan: textOf(value['plan']),
    price: textOf(value['price']),
    cycle: CYCLES.includes(cycle) ? (cycle as Cycle) : '',
    date: dateOf(value['date']),
    dateKind: value['dateKind'] === 'expire' ? 'expire' : 'renew',
    status: STATUSES.includes(status) ? (status as Status) : 'active',
    benefits: listOf(value['benefits'], benefitOf),
    promos: listOf(value['promos'], promoOf),
    source: textOf(value['source']),
    checkedOn: dateOf(value['checkedOn']),
    updatedAt: typeof updatedAt === 'number' && Number.isFinite(updatedAt) ? updatedAt : 0,
    expiry: expiryOf(value['expiry']),
  };
}

/** 后端回的清单：不是数组当空；顺序照后端排好的（快到期的在前）。 */
export function resourcesOf(value: unknown): ResourceView[] {
  return listOf(value, resourceOf);
}

export function statusLabel(status: Status): string {
  return STATUS_OPTIONS.find((item) => item.id === status)?.label ?? '有效';
}

export function cycleLabel(cycle: Cycle): string {
  return cycle === '' ? '' : (CYCLE_OPTIONS.find((item) => item.id === cycle)?.label ?? '');
}

export function dateKindLabel(kind: DateKind): string {
  return kind === 'expire' ? '到期日' : '续费日';
}

/** 卡片右上角那句：离日子还有几天。暂停、已过期的不说远近；没写日子回空串，卡片上就不写（走查第 54 条：不用文字复述空）。 */
export function expiryText(resource: ResourceView): string {
  const { kind, daysLeft } = resource.expiry;
  const verb = resource.dateKind === 'expire' ? '到期' : '续费';
  if (kind === 'expired') return '已过期';
  if (kind === 'paused') return '暂停中';
  if (kind === 'none' || daysLeft === null) return '';
  if (kind === 'overdue') return `${verb}日已过 ${String(-daysLeft)} 天`;
  if (daysLeft === 0) return `今天${verb}`;
  return `${String(daysLeft)} 天后${verb}`;
}

/** 套餐、价格、周期连成一句；都没填回空串。 */
export function planLine(resource: ResourceView): string {
  const price = [resource.price, cycleLabel(resource.cycle)].filter((part) => part !== '');
  return [resource.plan, price.join(' / ')].filter((part) => part !== '').join(' · ');
}

/** 活动的起止：「到你说停为止」照写；today 用来标出已结束的。 */
export function promoLine(promo: Promo, today: string): string {
  const span = promo.untilStopped
    ? promo.start === ''
      ? '到你说停为止'
      : `${promo.start} 起，到你说停为止`
    : promo.start === '' && promo.end === ''
      ? ''
      : promo.start === ''
        ? `到 ${promo.end}`
        : promo.end === ''
          ? `${promo.start} 起`
          : `${promo.start} 到 ${promo.end}`;
  const ended = !promo.untilStopped && promo.end !== '' && today !== '' && promo.end < today;
  return [promo.what, span === '' ? '' : `（${span}）`, ended ? '，已结束' : ''].join('');
}

/** 来源和核对日期那一行。 */
export function sourceLine(resource: ResourceView): string {
  return [
    resource.source === '' ? '' : `来源：${resource.source}`,
    resource.checkedOn === '' ? '' : `核对于 ${resource.checkedOn}`,
  ]
    .filter((part) => part !== '')
    .join(' · ');
}

/** 表单草稿：AI 名字在表单里是一格文字，用逗号或顿号隔开。 */
export interface BenefitDraft {
  readonly what: string;
  readonly quota: string;
  readonly howTo: string;
  readonly aiUsers: string;
}

export interface ResourceDraft {
  readonly name: string;
  readonly plan: string;
  readonly price: string;
  readonly cycle: Cycle;
  readonly date: string;
  readonly dateKind: DateKind;
  readonly status: Status;
  readonly benefits: readonly BenefitDraft[];
  readonly promos: readonly Promo[];
  readonly source: string;
  readonly checkedOn: string;
}

export const EMPTY_BENEFIT: BenefitDraft = Object.freeze({
  what: '',
  quota: '',
  howTo: '',
  aiUsers: '',
});

export const EMPTY_PROMO: Promo = Object.freeze({
  what: '',
  start: '',
  end: '',
  untilStopped: false,
});

export function emptyDraft(): ResourceDraft {
  return {
    name: '',
    plan: '',
    price: '',
    cycle: '',
    date: '',
    dateKind: 'renew',
    status: 'active',
    benefits: [],
    promos: [],
    source: '',
    checkedOn: '',
  };
}

export function draftOf(resource: ResourceView): ResourceDraft {
  return {
    name: resource.name,
    plan: resource.plan,
    price: resource.price,
    cycle: resource.cycle,
    date: resource.date,
    dateKind: resource.dateKind,
    status: resource.status,
    benefits: resource.benefits.map((benefit) => ({
      what: benefit.what,
      quota: benefit.quota,
      howTo: benefit.howTo,
      aiUsers: benefit.aiUsers.join('、'),
    })),
    promos: resource.promos.map((promo) => ({ ...promo })),
    source: resource.source,
    checkedOn: resource.checkedOn,
  };
}

function aiNamesOf(text: string): string[] {
  const names: string[] = [];
  for (const part of text.split(/[,，、]/u)) {
    const name = part.trim();
    if (name !== '' && !names.includes(name)) names.push(name);
  }
  return names;
}

/** 草稿换成发给后端的字段：全空的权益、活动行不发；校验交给后端，回来的中文错误原样显示。 */
export function payloadOf(draft: ResourceDraft): Record<string, unknown> {
  return {
    name: draft.name.trim(),
    plan: draft.plan.trim(),
    price: draft.price.trim(),
    cycle: draft.cycle,
    date: draft.date.trim(),
    dateKind: draft.dateKind,
    status: draft.status,
    benefits: draft.benefits
      .map((benefit) => ({
        what: benefit.what.trim(),
        quota: benefit.quota.trim(),
        howTo: benefit.howTo.trim(),
        aiUsers: aiNamesOf(benefit.aiUsers),
      }))
      .filter(
        (benefit) =>
          benefit.what !== '' ||
          benefit.quota !== '' ||
          benefit.howTo !== '' ||
          benefit.aiUsers.length > 0,
      ),
    promos: draft.promos
      .map((promo) => ({
        what: promo.what.trim(),
        start: promo.start.trim(),
        end: promo.untilStopped ? '' : promo.end.trim(),
        untilStopped: promo.untilStopped,
      }))
      .filter((promo) => promo.what !== '' || promo.start !== '' || promo.end !== ''),
    source: draft.source.trim(),
    checkedOn: draft.checkedOn.trim(),
  };
}

/** 页顶那句小结：一共几条、几条快到期或日子已过。 */
export function summaryLine(resources: readonly ResourceView[]): string {
  if (resources.length === 0) return '';
  const urgent = resources.filter(
    (item) => item.expiry.kind === 'soon' || item.expiry.kind === 'overdue',
  ).length;
  return urgent === 0
    ? `共 ${String(resources.length)} 条`
    : `共 ${String(resources.length)} 条，${String(urgent)} 条快到期或日子已过`;
}
