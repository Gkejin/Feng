/**
 * 输入框底栏、下方一行的选择浮层（权限档、模式、工作区）：和 @、/ 菜单同一套浮层样式（picker 那一套类名），
 * 同一套键位（↑↓ 选择、回车选定、Esc 关掉）。点按钮打开，焦点进浮层、Tab 出不去（Radix 的模态浮层），
 * 关掉焦点回到按钮。当前那一项打勾（aria-checked），挑到的那行只换暖灰底，不用蓝色。
 */
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Icon, Popover } from '@host';
import { settleActive, stepRow } from './picker-nav';

export interface ChoiceRow {
  readonly key: string;
  readonly icon: ReactNode;
  readonly name: ReactNode;
  /** 悬停说明（title），读屏经 aria-describedby 念。 */
  readonly title?: string;
  readonly checked?: boolean;
  readonly off?: boolean;
}

export function ChoiceMenu({
  idPrefix,
  label,
  open,
  onOpenChange,
  trigger,
  rows,
  onPick,
  extra,
  body,
  empty,
}: {
  readonly idPrefix: string;
  /** 浮层和列表的读屏名字。 */
  readonly label: string;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** 打开浮层的那个按钮，必须是一个 <button>。 */
  readonly trigger: ReactNode;
  readonly rows: readonly ChoiceRow[];
  readonly onPick: (row: ChoiceRow) => void;
  /** 列表下面另放的东西：「跟默认档」、出错的那一句。 */
  readonly extra?: ReactNode;
  /** 给了就替掉整张列表（目标模式要填的那几项、工作区清单）；底下的键位也不再写。 */
  readonly body?: ReactNode;
  /** 一行都没有时那句话。 */
  readonly empty?: string;
}) {
  const list = useRef<HTMLUListElement>(null);
  const [active, setActive] = useState(-1);
  const settled = settleActive(rows, active < 0 ? rows.findIndex((row) => row.checked) : active);
  const rowId = (index: number): string => `${idPrefix}-${String(index)}`;
  // 从填表那一屏点「返回」回到列表：焦点回列表，不掉到页面上。
  const showingList = body === undefined;
  useEffect(() => {
    if (open && showingList) list.current?.focus();
  }, [open, showingList]);

  function onKeyDown(event: KeyboardEvent<HTMLUListElement>): void {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      setActive(stepRow(rows, settled, event.key === 'ArrowDown' ? 1 : -1));
      return;
    }
    if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      const order = event.key === 'Home' ? rows : [...rows].reverse();
      const at = order.findIndex((row) => row.off !== true);
      setActive(at < 0 ? -1 : event.key === 'Home' ? at : rows.length - 1 - at);
      return;
    }
    if ((event.key === 'Enter' || event.key === ' ') && !event.nativeEvent.isComposing) {
      const row = rows[settled];
      if (row === undefined || row.off === true) return;
      event.preventDefault();
      onPick(row);
    }
  }

  return (
    <Popover.Root
      modal
      open={open}
      onOpenChange={(next) => {
        if (next) setActive(-1);
        onOpenChange(next);
      }}
    >
      <Popover.Trigger asChild>{trigger}</Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          className={`popover picker choice-menu ${idPrefix}-menu`}
          side="top"
          align="start"
          sideOffset={8}
          collisionPadding={16}
          aria-label={label}
          onOpenAutoFocus={(event) => {
            // 焦点给列表，上下键马上能用；换成填表那一屏时让表里第一个框接。
            if (body !== undefined) return;
            event.preventDefault();
            list.current?.focus();
          }}
        >
          {body ??
            (rows.length > 0 ? (
              <ul
                ref={list}
                className="picker-list"
                role="menu"
                aria-label={label}
                tabIndex={0}
                aria-activedescendant={settled >= 0 ? rowId(settled) : undefined}
                onKeyDown={onKeyDown}
              >
                {rows.map((row, index) => (
                  <li
                    key={row.key}
                    id={rowId(index)}
                    role="menuitemradio"
                    aria-checked={row.checked === true}
                    aria-disabled={row.off === true ? true : undefined}
                    title={row.title}
                    className={
                      'picker-row choice-row' +
                      (row.checked === true ? ' is-checked' : '') +
                      (row.off === true ? ' is-off-duty' : '') +
                      (index === settled ? ' is-active' : '')
                    }
                    onMouseEnter={() => {
                      if (row.off !== true) setActive(index);
                    }}
                    onClick={() => {
                      if (row.off !== true) onPick(row);
                    }}
                  >
                    <span className="picker-icon" aria-hidden="true">
                      {row.icon}
                    </span>
                    <span className="picker-name choice-name">{row.name}</span>
                    <span className="choice-check" aria-hidden="true">
                      {row.checked === true && <Icon name="check" small />}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              empty !== undefined && <p className="picker-empty">{empty}</p>
            ))}
          {extra}
          {body === undefined && rows.length > 0 && (
            <div className="picker-foot">
              <span className="picker-keys">
                <kbd>↑</kbd>
                <kbd>↓</kbd> 选择 · <kbd>回车</kbd> 选定 · <kbd>Esc</kbd> 关掉
              </span>
            </div>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
