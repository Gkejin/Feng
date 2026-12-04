import type { ReactNode } from 'react';
import { sealText, type MemberLook, type MemberOption } from '@host';
import type { CenterTaskItem, TaskItem } from './session';
import { PlainRow, SectionHead, TaskRow, type RowKit } from './CenterRows';
import { oldRunningText } from './CenterSections';
import { doerName, doerOf, padLatin, runningMeta } from './center-view';
import { idleReason, laneRoom, laneRoomSpoken, type MemberCapacity } from './capacity';

/** 群里正在回话的一位成员：不是任务中心里的件，也算在做事。 */
export interface LiveReply {
  readonly sessionId: string;
  readonly memberId: string;
  readonly title: string;
  readonly groupName: string;
}

interface Lane {
  readonly name: string;
  readonly color: string;
  readonly rows: ReactNode[];
}

/**
 * 进行中：一个成员一组，组头是印章、名字和「在做 N」，知道名额时接「空 M」「已满」或卡着的原因。
 * 没活的成员收成组尾一行，额度用完、在休息、内存不够的分开写；进行中为 0 而排队有活时，用一行说破为什么没开动。
 */
export function RunningSection({
  tasks,
  oldTasks,
  live,
  members,
  capacity,
  pausedIds,
  lookOf,
  kit,
  why,
  onJump,
}: {
  readonly tasks: readonly CenterTaskItem[];
  readonly oldTasks: readonly TaskItem[];
  readonly live: readonly LiveReply[];
  readonly members: readonly MemberOption[];
  readonly capacity: readonly MemberCapacity[];
  readonly pausedIds: ReadonlySet<string>;
  readonly lookOf: (memberId: string) => MemberLook;
  readonly kit: RowKit;
  readonly why: string;
  readonly onJump: (sessionId: string) => void;
}) {
  const labelOf = (memberId: string): string => lookOf(memberId).label;
  const nameOf = (memberId: string): string => doerName(memberId, labelOf);
  const lanes = new Map<string, Lane>();
  const laneOf = (memberId: string): Lane => {
    const name = nameOf(memberId);
    const found = lanes.get(name);
    if (found !== undefined) return found;
    const person = name !== '主助手' && name !== '未知成员';
    const lane: Lane = { name, color: person ? lookOf(memberId).color : '', rows: [] };
    lanes.set(name, lane);
    return lane;
  };
  tasks.forEach((task, index) => {
    laneOf(doerOf(task)).rows.push(
      <TaskRow
        key={task.id}
        task={task}
        section="running"
        index={index}
        meta={runningMeta(task, kit.now)}
        kit={kit}
      />,
    );
  });
  for (const task of oldTasks) {
    laneOf(task.memberId === '' ? (task.memberIds[0] ?? '') : task.memberId).rows.push(
      <PlainRow
        key={`old-${task.id}`}
        title={task.title}
        meta={oldRunningText(task, kit.now)}
        onClick={() => onJump(task.sessionIds[0] ?? '')}
      />,
    );
  }
  for (const reply of live) {
    laneOf(reply.memberId).rows.push(
      <PlainRow
        key={`live-${reply.sessionId}-${reply.memberId}`}
        title={reply.title}
        meta={reply.groupName === '' ? '在回话' : `在回话 · ${reply.groupName}`}
        onClick={() => onJump(reply.sessionId)}
      />,
    );
  }

  // 组按成员名单的先后排，名单外的（主助手、报了别的名字的）排在后面，顺序不随活多活少跳。
  const rank = (lane: Lane): number => {
    const at = members.findIndex((member) => nameOf(member.id) === lane.name);
    return at < 0 ? members.length : at;
  };
  const ordered = [...lanes.values()].sort((a, b) => rank(a) - rank(b));
  const busy = new Set(ordered.map((lane) => lane.name));
  const idle = members.filter((member) => !busy.has(nameOf(member.id)));
  const listOf = (items: readonly MemberOption[]): string =>
    items.map((member) => nameOf(member.id)).join('、');
  const off = idle.filter((member) => member.onDuty === false);
  const paused = idle.filter((member) => member.onDuty !== false && pausedIds.has(member.id));
  const free = idle.filter((member) => member.onDuty !== false && !pausedIds.has(member.id));
  const capOf = (memberId: string): MemberCapacity | undefined =>
    capacity.find((item) => item.id === memberId);
  const capOfLane = (lane: Lane): MemberCapacity | undefined =>
    capacity.find((item) => nameOf(item.id) === lane.name);
  // 没活又派不出去的（额度用完、在休息、内存不够）不算空着，按原因各写一截。
  const held = new Map<string, MemberOption[]>();
  const open: MemberOption[] = [];
  for (const member of free) {
    const reason = idleReason(capOf(member.id));
    if (reason === '') open.push(member);
    else held.set(reason, [...(held.get(reason) ?? []), member]);
  }
  const idleText = [
    open.length > 0 ? `空着：${listOf(open)}` : '',
    ...[...held].map(([reason, items]) => `${reason}：${listOf(items)}`),
    paused.length > 0 ? `暂停着：${listOf(paused)}` : '',
    off.length > 0 ? `没开：${listOf(off)}` : '',
  ]
    .filter((part) => part !== '')
    .join(' · ');
  const total = tasks.length + oldTasks.length + live.length;

  return (
    <section className="tc-section" aria-label="进行中">
      <SectionHead title="进行中" count={total} />
      {why !== '' && <p className="tc-why">{why}</p>}
      {total === 0 && why === '' && <p className="tc-empty">没有成员在做事</p>}
      {ordered.map((lane) => {
        const room = laneRoom(capOfLane(lane), lane.rows.length);
        const spoken = laneRoomSpoken(capOfLane(lane), lane.rows.length);
        return (
          <div
            key={lane.name}
            className="tc-lane"
            role="group"
            aria-label={`${padLatin(lane.name, 'after')}在做 ${String(lane.rows.length)} 件${spoken === '' ? '' : `，${spoken}`}`}
          >
            <h4 className="tc-lane-head">
              <span
                className={lane.color === '' ? 'seal is-all' : 'seal'}
                style={lane.color === '' ? undefined : { background: lane.color }}
                aria-hidden="true"
              >
                {sealText(lane.name)}
              </span>
              <span className="tc-lane-name">{lane.name}</span>
              <span className="tc-count">
                在做 {lane.rows.length}
                {room === '' ? '' : ` · ${room}`}
              </span>
            </h4>
            <ul className="tc-list">{lane.rows}</ul>
          </div>
        );
      })}
      {idleText !== '' && <p className="tc-idle">{idleText}</p>}
    </section>
  );
}
