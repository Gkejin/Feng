import { Icon, Popover } from '@host';
import { useId } from 'react';
import {
  percent,
  UsageScope,
  useConversationNoUsage,
  useConversationUsage,
  type UsageRow,
} from '../../host/kit/activity-store';
import { UsageCard } from '../status/UsageCard';
import { setContextPinned, useContextPinned } from './context-pin';
import { useShownConversation } from './shown-conversation';
import './side-panel.css';

/** 按钮上那个比例：这段对话里各成员报的用量取最满的那个；谁都没报过比例回 null。 */
export function fullestPercent(rows: Readonly<Record<string, UsageRow>>): number | null {
  let fullest: number | null = null;
  for (const row of Object.values(rows)) {
    const value = percent(row);
    if (value !== null && (fullest === null || value > fullest)) fullest = value;
  }
  return fullest;
}

/** 比例到多少换颜色：和用量卡同一个口径，八成提醒、九成五告急。 */
export function capacityLevel(value: number | null): 'normal' | 'warning' | 'danger' {
  if (value === null || value < 80) return 'normal';
  return value >= 95 ? 'danger' : 'warning';
}

/**
 * 对话头上的「对话容量」按钮：平时只显示用量比例，点开看这段对话里每个成员的明细（和状态栏「用量」同一张卡）；
 * 明细里能勾「常驻显示」，右栏就一直摆着这一块（ContextSection）。这段对话还没有成员报过用量时整个不出。
 */
export function ContextButton() {
  const conversationId = useShownConversation();
  const usage = useConversationUsage(conversationId);
  const noUsage = useConversationNoUsage(conversationId);
  const pinned = useContextPinned();
  const pinId = useId();
  const members = [...new Set([...Object.keys(usage), ...noUsage])];
  if (members.length === 0) return null;
  const value = fullestPercent(usage);
  const level = capacityLevel(value);
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button
          type="button"
          className="ctl context-btn"
          data-kind="context-button"
          data-level={level}
          aria-label={value === null ? '对话容量' : `对话容量 ${String(value)}%`}
          title="对话容量"
        >
          <Icon name="gauge" small />
          {value !== null && <span className="context-btn-value">{value}%</span>}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          className="popover context-popover"
          side="bottom"
          align="end"
          sideOffset={6}
          collisionPadding={16}
          aria-label="对话容量"
        >
          <UsageScope.Provider value={conversationId}>
            <div className="side-cards">
              {members.map((memberId) => (
                <UsageCard key={memberId} memberId={memberId} />
              ))}
            </div>
          </UsageScope.Provider>
          <label className="context-pin" htmlFor={pinId}>
            <input
              id={pinId}
              type="checkbox"
              checked={pinned}
              onChange={(event) => setContextPinned(event.target.checked)}
            />
            常驻显示在右栏
          </label>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
