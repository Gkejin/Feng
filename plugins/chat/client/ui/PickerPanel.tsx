/**
 * 斜杠菜单和 @ 菜单同一套浮层：顶上分类页签，中间每行图标、名称、一句说明，底下键位。
 * 只管画；挑到哪、换到哪一类、挑中了做什么由各自的钩子管（SlashPicker、MentionList），键位逻辑在 picker-nav。
 */
import { useEffect, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Popover } from '@host';
import { navKey, settleActive } from './picker-nav';

export interface PanelRow {
  readonly key: string;
  readonly icon: ReactNode;
  readonly name: ReactNode;
  readonly hint?: string;
  readonly off?: boolean;
  /** 行上另加的类名：成员行沿用 mention-item，模板行沿用 slash-item。 */
  readonly className?: string;
}

export interface PanelTab {
  readonly id: string;
  readonly label: string;
  /** 列表的读屏名字。 */
  readonly listLabel: string;
  readonly listClass?: string;
  readonly rows: readonly PanelRow[];
  /** 这一类一行都没有时那句话。 */
  readonly empty: string;
  /** 键位右边另放的一个小动作（比如「管理模板」）。 */
  readonly extra?: ReactNode;
}

export interface PickerState {
  readonly tab: number;
  readonly active: number;
  /** 输入框的按键先给它；它处理了返回 true。 */
  readonly onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => boolean;
  readonly setTab: (tab: number) => void;
  readonly setActive: (active: number) => void;
}

/**
 * 挑到哪、在哪一类：关键字或开关一变就回到头一类头一行。
 * pick 收挑中的是哪类哪行；close 是 Esc。
 */
export function usePickerState({
  open,
  resetKey,
  tabs,
  pick,
  close,
}: {
  readonly open: boolean;
  readonly resetKey: string;
  readonly tabs: readonly PanelTab[];
  readonly pick: (tab: PanelTab, row: PanelRow) => void;
  readonly close: () => void;
}): PickerState {
  const [tab, setTab] = useState(0);
  const [active, setActive] = useState(0);
  useEffect(() => {
    setActive(0);
  }, [resetKey, tab]);
  // 每次弹出都从头一类起。
  useEffect(() => {
    if (!open) setTab(0);
  }, [open]);
  const current = tabs[Math.min(tab, tabs.length - 1)];
  const rows = current?.rows ?? [];
  const settled = settleActive(rows, active);

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): boolean {
    if (!open || current === undefined) return false;
    const action = navKey(
      event.key,
      { rows, active: settled, tabCount: tabs.length, tab: Math.min(tab, tabs.length - 1) },
      { shift: event.shiftKey, ctrl: event.ctrlKey, composing: event.nativeEvent.isComposing },
    );
    if (action === null) return false;
    event.preventDefault();
    if (action.kind === 'close') close();
    else if (action.kind === 'tab') setTab(action.tab);
    else if (action.kind === 'move') setActive(action.active);
    else {
      const row = rows[action.active];
      if (row !== undefined) pick(current, row);
    }
    return true;
  }

  return {
    tab: Math.min(tab, Math.max(tabs.length - 1, 0)),
    active: settled,
    onKeyDown,
    setTab,
    setActive,
  };
}

/** 一行的编号：交给输入框的 aria-activedescendant。 */
export function rowDomId(prefix: string, tab: PanelTab, index: number): string {
  return `${prefix}-${tab.id}-${String(index)}`;
}

/** 事件落在挂这个浮层的输入区里（框、框下的按钮）。 */
function insideComposer(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest('.composer-box') !== null;
}

export function PickerPanel({
  idPrefix,
  className,
  label,
  tabs,
  state,
  onPick,
}: {
  readonly idPrefix: string;
  readonly className: string;
  readonly label: string;
  readonly tabs: readonly PanelTab[];
  readonly state: PickerState;
  readonly onPick: (tab: PanelTab, row: PanelRow) => void;
}) {
  const current = tabs[state.tab];
  if (current === undefined) return null;
  const pickable = current.rows.some((row) => row.off !== true);
  return (
    <Popover.Portal>
      <Popover.Content
        className={`popover picker ${className}`}
        side="top"
        align="start"
        sideOffset={8}
        collisionPadding={16}
        aria-label={label}
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => event.preventDefault()}
        // 浮层挂在输入框上：在输入框里点一下挪光标、切回窗口时输入框重新拿到焦点，都不算点到外面。
        // 菜单开不开只看框里的字和光标（SlashPicker、MentionList），Esc 和点别处照常关。
        onInteractOutside={(event) => {
          if (insideComposer(event.target)) event.preventDefault();
        }}
      >
        {tabs.length > 1 && (
          <div className="picker-tabs" role="tablist" aria-label={label}>
            {tabs.map((tab, index) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                tabIndex={-1}
                aria-selected={index === state.tab}
                className={index === state.tab ? 'picker-tab is-active' : 'picker-tab'}
                // 按下就换：不让输入框先丢焦点。
                onMouseDown={(event) => {
                  event.preventDefault();
                  state.setTab(index);
                }}
              >
                {tab.label}
              </button>
            ))}
          </div>
        )}
        {current.rows.length > 0 ? (
          <ul
            className={
              'picker-list' + (current.listClass === undefined ? '' : ` ${current.listClass}`)
            }
            role="listbox"
            aria-label={current.listLabel}
          >
            {current.rows.map((row, index) => (
              <li
                key={row.key}
                id={rowDomId(idPrefix, current, index)}
                role="option"
                aria-selected={index === state.active}
                aria-disabled={row.off === true ? true : undefined}
                className={
                  'picker-row' +
                  (row.className === undefined ? '' : ` ${row.className}`) +
                  (row.off === true ? ' is-off-duty' : '') +
                  (index === state.active ? ' is-active' : '')
                }
                onMouseEnter={() => {
                  if (row.off !== true) state.setActive(index);
                }}
                onMouseDown={(event) => {
                  // 按下就放进框里：不让输入框先丢焦点。
                  event.preventDefault();
                  if (row.off !== true) onPick(current, row);
                }}
              >
                <span className="picker-icon" aria-hidden="true">
                  {row.icon}
                </span>
                <span className="picker-name">{row.name}</span>
                {row.hint !== undefined && row.hint !== '' && (
                  <span className="picker-hint">{row.hint}</span>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="picker-empty">{current.empty}</p>
        )}
        <div className="picker-foot">
          {/* 一行都挑不了时回车会直接把框里的字发出去，不再提回车 */}
          <span className="picker-keys">
            <kbd>↑</kbd>
            <kbd>↓</kbd> 选择
            {tabs.length > 1 && (
              <>
                {' · '}
                <kbd>←</kbd>
                <kbd>→</kbd> 换类
              </>
            )}
            {pickable && (
              <>
                {' · '}
                <kbd>回车</kbd> 放进框里
              </>
            )}
            {' · '}
            <kbd>Esc</kbd> 关掉
          </span>
          {current.extra}
        </div>
      </Popover.Content>
    </Popover.Portal>
  );
}
