/**
 * 「新会话默认成员」的控件：一排成员，头像加名字，点一个就存（走查 16）。
 * 名单读成员注册表（群服务转来的 availableMembers），拿掉这台电脑上确定没装的；
 * 存的那位用不了时显示成风、改回风，并在这一行说一次原因（同一次打开设置只说一次）。
 * 读名单的四种样子：正在读（控件不让点）、读不到（群插件没开）、名单很长（换行排，名字长了截断、悬停看全名）、正常。
 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import {
  createStore,
  EMPTY_WORKSPACE_STORE,
  MemberAvatar,
  useMemberLook,
  useMissingMembers,
  useStore,
  WORKSPACE,
  type WorkspaceService,
} from '@host';
import { useOptionalRuntime } from '../../host/react';
import type { ReadonlyStore } from '../../host/kit/store';
import { DEFAULT_SESSION_MEMBER } from '@feng/contracts';
import {
  defaultMemberChoices,
  defaultMemberView,
  fallbackText,
  stepChoice,
  type MemberChoice,
} from './default-member';
import './default-member.css';

interface ServiceTable {
  readonly services: Readonly<Record<string, unknown>>;
}
/** 单独画表单（单测）时没有运行时：当成群服务没接上，照「读不到」那一态画，不抛错。 */
const NO_RUNTIME: ReadonlyStore<ServiceTable> = createStore<ServiceTable>(() => ({ services: {} }));

export function DefaultMemberPicker({
  id,
  labelId,
  descriptionId,
  value,
  disabled,
  onChange,
}: {
  readonly id: string;
  readonly labelId: string;
  readonly descriptionId: string | undefined;
  readonly value: unknown;
  readonly disabled: boolean;
  readonly onChange: (memberId: string) => void;
}) {
  const runtime = useOptionalRuntime();
  const service = useStore(
    runtime?.store ?? NO_RUNTIME,
    (state) => state.services[WORKSPACE.id],
  ) as WorkspaceService | undefined;
  const store = service?.store ?? EMPTY_WORKSPACE_STORE;
  const ready = useStore(store, (data) => data.ready);
  const available = useStore(store, (data) => data.availableMembers);
  const missing = useMissingMembers();
  const look = useMemberLook(service);
  const choices = useMemo(() => defaultMemberChoices(available, missing), [available, missing]);
  // 群服务给了第一份状态、注册表也报来名单才算读到；名单空着时不急着说谁用不了。
  const listed = ready && available.length > 0;
  const view = defaultMemberView(value, choices, listed);
  const [notice, setNotice] = useState('');
  const fixed = useRef(false);

  // 存的那位用不了：改回风，说一次原因。只改一次，免得名单来回变时反复写设置。
  useEffect(() => {
    if (view.kind !== 'fallback' || fixed.current) return;
    fixed.current = true;
    setNotice(fallbackText(look(view.savedId).label));
    onChange(DEFAULT_SESSION_MEMBER);
  }, [view, look, onChange]);

  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const shown = view.kind === 'loading' ? '' : view.shown;
  const choose = (memberId: string): void => {
    if (memberId === shown) return;
    setNotice('');
    onChange(memberId);
  };
  const onKey = (event: KeyboardEvent<HTMLDivElement>): void => {
    const step =
      event.key === 'ArrowRight' || event.key === 'ArrowDown'
        ? 1
        : event.key === 'ArrowLeft' || event.key === 'ArrowUp'
          ? -1
          : 0;
    if (step === 0) return;
    event.preventDefault();
    const next = stepChoice(choices, shown, step);
    choose(next);
    buttons.current.get(next)?.focus();
  };

  if (service === undefined) {
    return (
      <p className="settings-default-member-state" role="status" id={id}>
        读不到成员名单：对话插件没开，去插件中心打开后再选
      </p>
    );
  }
  if (view.kind === 'loading') {
    return (
      <p className="settings-default-member-state" role="status" aria-busy="true" id={id}>
        正在读成员名单…
      </p>
    );
  }
  return (
    <div className="settings-default-member">
      <div
        id={id}
        role="radiogroup"
        aria-labelledby={labelId}
        aria-describedby={descriptionId}
        className="settings-default-member-list"
        data-testid="settings-default-member"
        onKeyDown={onKey}
      >
        {choices.map((choice: MemberChoice) => {
          const selected = choice.id === shown;
          const member = look(choice.id);
          return (
            <button
              key={choice.id}
              ref={(node) => {
                if (node === null) buttons.current.delete(choice.id);
                else buttons.current.set(choice.id, node);
              }}
              type="button"
              role="radio"
              aria-checked={selected}
              // 一排单选只留选中的那个在 Tab 顺序里，其余用方向键挪。
              tabIndex={selected ? 0 : -1}
              disabled={disabled}
              title={choice.label}
              className={'settings-default-member-option' + (selected ? ' is-selected' : '')}
              data-testid={'settings-default-member-' + choice.id}
              onClick={() => choose(choice.id)}
            >
              <MemberAvatar
                memberId={choice.id}
                label={choice.label}
                color={member.color}
                className="seal settings-default-member-avatar"
              />
              <span className="settings-default-member-name">{choice.label}</span>
            </button>
          );
        })}
      </div>
      {notice === '' ? null : (
        <p className="settings-default-member-notice" role="status">
          {notice}
        </p>
      )}
    </div>
  );
}
