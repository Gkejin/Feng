import { formatUsageCost, localDayKey } from '../../../../../packages/usage/src/index.mjs';
import { createStore, type StoreApi } from '../../host/kit/store';
import {
  formatCost,
  formatCount,
  percent,
  startActivity,
  type UsageRow,
  useCompactCount,
  useGroupNames,
  useNoUsage,
  useNoUsageMembers,
  useQuotaRows,
  useUsageByMember,
  useUsageRow,
} from '../../host/kit/activity-store';
import {
  memberDisplayName,
  Popover,
  serviceRef,
  useMemberLook,
  useService,
  useStore,
  WORKSPACE,
} from '@host';
import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { QuotaSection, useMinuteNow } from './QuotaSection';
import { memberSeal } from './member-seal';
import { exhaustedCount, usageTriggerLabel } from './quota-view';

interface UsageByGroupItem {
  readonly groupId: string;
  readonly day: string;
  readonly memberId: string;
  readonly used: number;
  readonly size: number;
  readonly cost: number;
  readonly tokenReported: boolean;
  readonly costReported: boolean;
  readonly currency: string;
  readonly estimated: boolean;
}

interface UsageBoardData {
  readonly usageByGroup: readonly UsageByGroupItem[];
}

const TASK_BOARD_USAGE = serviceRef<{ readonly store: StoreApi<UsageBoardData> }>(
  'task-board.usage',
);
const EMPTY_USAGE_STORE = createStore<UsageBoardData>(() => ({ usageByGroup: [] }));

/** 成员显示名跟界面别处同一套：先看成员注册表，再看各群名单；都查不到写「未知成员」，不露内部编号。 */
function useMemberName(): (memberId: string) => string {
  const look = useMemberLook(useService(WORKSPACE));
  return (memberId) => memberDisplayName(look(memberId).label, memberId);
}

export function contextLine(
  row: UsageRow | undefined,
  noUsage: boolean,
): { title: string; hint: string; value: number | null; estimated: boolean } {
  if (noUsage && !row?.reported)
    return { title: '没报对话容量', hint: '', value: null, estimated: false };
  if (!row?.reported)
    return { title: '这个成员还没报过对话容量', hint: '', value: null, estimated: false };
  const value = percent(row);
  if (value === null)
    return { title: '这个成员还没报过对话容量', hint: '', value: null, estimated: false };
  return {
    title: '对话容量 ' + value + '%' + estimatedMark(row.estimated),
    hint: '已用 ' + formatCount(row.used) + ' / 共 ' + formatCount(row.size),
    value,
    estimated: row.estimated,
  };
}

export function UsageCard({ memberId }: { readonly memberId: string }) {
  const nameOf = useMemberName();
  const row = useUsageRow(memberId);
  const noUsage = useNoUsage(memberId);
  const compacts = useCompactCount(memberId);
  const line = contextLine(row, noUsage);
  const cost = formatCost(row);
  const level =
    line.value === null
      ? ''
      : line.value >= 95
        ? 'is-danger'
        : line.value >= 80
          ? 'is-warning'
          : '';
  return (
    <div className="usage-card" data-kind="usage-card" data-member={memberId}>
      <p className="usage-card-title">{nameOf(memberId)}</p>
      <p className="usage-card-value" data-kind="context-value">
        {line.title}
      </p>
      {line.value !== null && (
        <>
          <div className="usage-card-bar" role="presentation" data-level={level || 'normal'}>
            <span
              className={'usage-card-fill' + (level === '' ? '' : ' ' + level)}
              style={{ width: line.value + '%' }}
            />
          </div>
          <p className="usage-card-hint" data-kind="context-hint">
            {line.hint}
          </p>
          {line.value >= 80 && (
            <p className="usage-card-warning">快满了，再聊几轮会自动压缩较早的内容</p>
          )}
        </>
      )}
      {compacts > 0 && (
        <p className="usage-card-hint" data-kind="compact-count">
          {compacts} 次压缩
        </p>
      )}
      {cost !== '' && (
        <p className="usage-card-hint" data-kind="cost">
          {cost}
        </p>
      )}
    </div>
  );
}

type Range = 'today' | '7d' | '30d';

const RANGE_LABEL: Readonly<Record<Range, string>> = {
  today: '今天',
  '7d': '7 天',
  '30d': '30 天',
};

function inRange(day: string, range: Range, now: Date): boolean {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  if (range !== 'today') start.setDate(start.getDate() - (range === '7d' ? 6 : 29));
  return day >= localDayKey(start) && day <= localDayKey(now);
}

type CostBuckets = Readonly<Record<string, number>>;

interface MemberUsage {
  readonly memberId: string;
  readonly used: number;
  readonly size: number;
  readonly costs: CostBuckets;
  readonly tokenReported: boolean;
  readonly costReported: boolean;
  readonly estimated: boolean;
}

interface GroupUsage extends Omit<MemberUsage, 'memberId'> {
  readonly groupId: string;
  readonly name: string;
  readonly members: readonly MemberUsage[];
}

interface MutableUsage {
  used: number;
  size: number;
  costs: Record<string, number>;
  tokenReported: boolean;
  costReported: boolean;
  estimated: boolean;
}

function emptyUsage(): MutableUsage {
  return {
    used: 0,
    size: 0,
    costs: {},
    tokenReported: false,
    costReported: false,
    estimated: false,
  };
}

function aggregate(rows: readonly UsageByGroupItem[]): readonly GroupUsage[] {
  const groups = new Map<string, { usage: MutableUsage; members: Map<string, MutableUsage> }>();
  for (const row of rows) {
    let group = groups.get(row.groupId);
    if (group === undefined) {
      group = { usage: emptyUsage(), members: new Map() };
      groups.set(row.groupId, group);
    }
    let member = group.members.get(row.memberId);
    if (member === undefined) {
      member = emptyUsage();
      group.members.set(row.memberId, member);
    }
    for (const target of [group.usage, member]) {
      if (row.tokenReported) {
        target.used += row.used;
        target.size = Math.max(target.size, row.size);
      }
      if (row.costReported) {
        const currency = row.currency === '' ? '没报币种' : row.currency;
        target.costs[currency] = (target.costs[currency] ?? 0) + row.cost;
      }
      target.tokenReported ||= row.tokenReported;
      target.costReported ||= row.costReported;
      target.estimated ||= row.estimated;
    }
  }
  return [...groups].map(([groupId, group]) => ({
    groupId,
    name: groupId,
    ...group.usage,
    members: [...group.members].map(([memberId, member]) => ({ memberId, ...member })),
  }));
}

function estimatedMark(estimated: boolean): string {
  return estimated ? '（估算）' : '';
}

function formatCosts(costs: CostBuckets): string {
  const parts = Object.entries(costs)
    .filter(([, amount]) => Number.isFinite(amount) && amount >= 0)
    .map(([currency, amount]) =>
      currency === '没报币种'
        ? formatUsageCost(amount, '').replace(/^花费 /, '')
        : formatUsageCost(amount, currency).replace(/^花费 /, ''),
    );
  if (parts.length === 0) return NO_COST;
  return parts.length === 1 ? '花费 ' + parts[0] : '多币种：' + parts.join(' + ');
}

const NO_COST = '没报花费';

/** 花费那一截：没报花费时不再接「（估算）」，免得出现「没报花费（估算）」。 */
function costText(costs: CostBuckets, estimated: boolean): string {
  const text = formatCosts(costs);
  return text === NO_COST ? text : text + estimatedMark(estimated);
}

/** 有 token 时按占用比；整页只有花费时按花费比，避免条全空。 */
function usageMetric(group: GroupUsage): { value: number; byCost: boolean } {
  const byCost = !group.tokenReported;
  return {
    value: byCost
      ? Object.values(group.costs).reduce((sum, amount) => sum + amount, 0)
      : group.used,
    byCost,
  };
}

function UsageBoard({
  groups,
  rows,
  fallback,
}: {
  groups: Readonly<Record<string, string>>;
  rows: readonly UsageByGroupItem[];
  fallback: readonly ReactNode[];
}) {
  const [range, setRange] = useState<Range>('7d');
  const [expanded, setExpanded] = useState('');
  const nameOf = useMemberName();
  const look = useMemberLook(useService(WORKSPACE));
  const now = useMemo(() => new Date(), []);
  const grouped = useMemo(
    () =>
      aggregate(rows.filter((row) => inRange(row.day, range, now)))
        .map((group) => ({ ...group, name: groups[group.groupId] ?? '未命名小组' }))
        .sort((left, right) => usageMetric(right).value - usageMetric(left).value),
    [groups, rows, range, now],
  );
  const metrics = grouped.map(usageMetric);
  const byCost = metrics.length > 0 && metrics.every((metric) => metric.byCost);
  const max = Math.max(0, ...metrics.map((metric) => metric.value));
  return (
    <>
      <div className="usage-tabs" role="tablist" aria-label="用量时间范围">
        {(Object.keys(RANGE_LABEL) as Range[]).map((key) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={range === key}
            className="usage-tab"
            onClick={() => setRange(key)}
          >
            {RANGE_LABEL[key]}
          </button>
        ))}
      </div>
      {grouped.length === 0 ? (
        rows.length === 0 && fallback.length > 0 ? (
          <div className="usage-legacy">{fallback}</div>
        ) : (
          <p className="usage-empty">这段时间还没有用量记录</p>
        )
      ) : (
        <div className="usage-groups">
          {grouped.map((group, index) => (
            <div className="usage-group" key={group.groupId} data-kind="usage-group">
              <button
                type="button"
                className="usage-group-head"
                aria-expanded={expanded === group.groupId}
                onClick={() => setExpanded(expanded === group.groupId ? '' : group.groupId)}
              >
                <span className="usage-group-name">{group.name}</span>
                <span className="usage-group-total">
                  {group.tokenReported
                    ? '占用 ' + formatCount(group.used) + estimatedMark(group.estimated)
                    : '没报用量'}
                </span>
              </button>
              <div className="usage-group-bar" role="presentation">
                <span
                  style={{
                    width: (max === 0 ? 0 : ((metrics[index]?.value ?? 0) / max) * 100) + '%',
                  }}
                />
              </div>
              <p className="usage-group-cost">{costText(group.costs, group.estimated)}</p>
              {expanded === group.groupId && (
                <div className="usage-members">
                  {group.members.map((member) => {
                    const seal = memberSeal(look, member.memberId, nameOf(member.memberId));
                    return (
                      <div className="usage-member" key={member.memberId} data-kind="usage-member">
                        <span
                          className="inbox-seal usage-member-seal"
                          data-kind="usage-member-seal"
                          style={{ background: seal.background }}
                          aria-hidden="true"
                        >
                          {seal.text}
                        </span>
                        <span className="usage-member-name" title={nameOf(member.memberId)}>
                          {nameOf(member.memberId)}
                        </span>
                        <span className="usage-member-value">
                          {member.tokenReported
                            ? formatCount(member.used) + estimatedMark(member.estimated)
                            : '没报用量'}
                          {' · '}
                          {costText(member.costs, member.estimated)}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
      <p className="usage-footnote">
        按成员每轮上报的占用累加，只用来比各帮手小组轻重，不等于订阅额度用了多少
        {byCost ? '；只有花费时按花费比' : ''}；估算的数标「估算」
      </p>
    </>
  );
}

/**
 * 别处要打开「用量」浮层（设置里点「订阅额度」）：记一个待开的请求，
 * 由正显示在状态栏上的那个「用量」按钮接走一次；窄屏收在「更多」里时，「更多」先展开再接。
 */
const usageOpen = createStore<{ readonly requestedAt: number }>(() => ({ requestedAt: 0 }));
/** 请求只管几秒：当时没有看得见的「用量」按钮接，过后也不再突然弹出来。 */
const USAGE_OPEN_TTL_MS = 3000;

export function requestOpenUsage(now: number = Date.now()): void {
  usageOpen.setState({ requestedAt: now });
}

/** 接走待开的请求：有、且没过期就回 true 并清掉，只接一次。 */
export function takeUsageOpen(now: number = Date.now()): boolean {
  const at = usageOpen.getState().requestedAt;
  if (at === 0) return false;
  usageOpen.setState({ requestedAt: 0 });
  return now - at <= USAGE_OPEN_TTL_MS;
}

export function useUsageOpenPending(): boolean {
  return useStore(usageOpen, (state) => state.requestedAt !== 0);
}

/** 顶栏状态段里的「用量」按钮：浮层给当前对话全部成员的占用，成员没报的写明。 */
export function UsageStatus() {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const pending = useUsageOpenPending();
  useEffect(() => {
    // 宽屏时状态栏上一份、「更多」里一份：只让看得见的那个按钮接，藏着的那份不开。
    if (!pending || (trigger.current?.getClientRects().length ?? 0) === 0) return;
    if (takeUsageOpen()) setOpen(true);
  }, [pending]);
  const usage = useUsageByMember();
  const noUsage = useNoUsageMembers();
  const all = [...new Set([...Object.keys(usage), ...noUsage])];
  void startActivity;
  return (
    <UsagePopover
      open={open}
      setOpen={setOpen}
      trigger={trigger}
      fallback={all.map((memberId) => (
        <UsageCard key={memberId} memberId={memberId} />
      ))}
    />
  );
}

function UsagePopover({
  open,
  setOpen,
  trigger,
  fallback,
}: {
  open: boolean;
  setOpen: (open: boolean) => void;
  trigger: RefObject<HTMLButtonElement | null>;
  fallback: readonly ReactNode[];
}) {
  const groups = useGroupNames();
  const service = useService(TASK_BOARD_USAGE);
  const data = useStore(service?.store ?? EMPTY_USAGE_STORE);
  // 有号额度用完：按钮字后面一颗危险色圆点，读屏念出几个号用完；快用完只在浮层里提醒。
  const exhausted = exhaustedCount(useQuotaRows(), useMinuteNow());
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          ref={trigger}
          type="button"
          className="link-btn usage-trigger"
          aria-label={usageTriggerLabel(exhausted)}
          data-kind="usage-trigger"
        >
          用量
          {exhausted > 0 && (
            <span className="usage-trigger-dot" data-kind="usage-trigger-dot" aria-hidden="true" />
          )}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          className="popover usage-popover"
          side="top"
          sideOffset={4}
          align="end"
          data-kind="usage-popover"
        >
          <QuotaSection />
          <p className="popover-head usage-section-head">对话占用</p>
          <UsageBoard groups={groups} rows={data.usageByGroup} fallback={fallback} />
          <Popover.Arrow className="popover-arrow" />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
