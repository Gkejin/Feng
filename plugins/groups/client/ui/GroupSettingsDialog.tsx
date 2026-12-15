/**
 * 小组设置对话框：改小组名、换头像、移出成员、删除小组（参考包「群设置」）。
 * 后端三条命令不回结果：办成看推来的状态（名字变了、人没了、小组没了），被拒看 ui 里的 groupError，原因原样显示。
 */
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { BUTLER_GROUP_ID } from '@feng/contracts';
import { Dialog, MemberAvatar, sealText } from '@host';
import { AvatarButton, AvatarFace } from './AvatarButton';
import { avatarKindOf } from './avatar-upload';
import { leaveDeletedGroup, manageGroup, useLookOf, useUi, useWorkspace } from './session';
import { failureReason } from './send-failure';

/** 小组名最多几个字，和后端 GROUP_NAME_LIMIT 一样。 */
const NAME_LIMIT = 40;

type Kind = 'rename' | 'remove' | 'delete';

/** 正在办的一件：seq 是发出时 groupError 的编号，之后来的更大编号才算这一件被拒。 */
interface Pending {
  readonly kind: Kind;
  readonly seq: number;
  readonly name?: string;
  readonly memberId?: string | undefined;
}

interface Failure {
  readonly kind: Kind;
  readonly memberId?: string | undefined;
  readonly text: string;
}

const FAILED: Record<Kind, string> = {
  rename: '没能改名',
  remove: '没能移出',
  delete: '没能删除',
};

/** 小组设置：打开时对着当前小组，改名、移出成员、删小组（管家小组不给删）都在这里。 */
export function GroupSettingsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const activeGroupId = useWorkspace((store) => store.activeGroupId);
  const groups = useWorkspace((store) => store.groups);
  const sessions = useWorkspace((store) => store.sessions);
  const groupError = useUi((store) => store.groupError);
  const lookOf = useLookOf();
  // 打开时记下是哪个小组：删掉后当前小组会变，对话框不能跟着跳到别的小组。
  const [groupId, setGroupId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [pending, setPending] = useState<Pending | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [confirming, setConfirming] = useState(false);
  const keepRef = useRef<HTMLButtonElement>(null);
  const deleteRef = useRef<HTMLButtonElement>(null);
  const wasConfirming = useRef(false);

  if (open && groupId === null) {
    setGroupId(activeGroupId);
    setName(groups.find((item) => item.id === activeGroupId)?.name ?? '');
  } else if (!open && groupId !== null) {
    setGroupId(null);
    setPending(null);
    setFailure(null);
    setConfirming(false);
  }

  const group = groupId === null ? null : (groups.find((item) => item.id === groupId) ?? null);
  const sessionCount = sessions.filter((item) => item.groupId === groupId).length;
  const busy = pending !== null;

  // 办成：名字已是新的、人已不在、小组已没了。
  useEffect(() => {
    if (!open || groupId === null || groupId === '') return;
    if (group === null) {
      if (pending?.kind === 'delete') leaveDeletedGroup();
      onClose();
      return;
    }
    if (pending?.kind === 'rename' && group.name === pending.name) setPending(null);
    if (pending?.kind === 'remove' && !group.members.some((item) => item.id === pending.memberId)) {
      setPending(null);
    }
  }, [open, groupId, group, pending, onClose]);

  // 被拒：发出之后来的 groupError 才算这一件的，原因原样留着。
  useEffect(() => {
    if (pending === null || groupError === null || groupError.seq <= pending.seq) return;
    setFailure({ kind: pending.kind, memberId: pending.memberId, text: groupError.text });
    setPending(null);
  }, [groupError, pending]);

  // 确认行出来焦点去「先不删」；收起时回到「删除小组」。
  useEffect(() => {
    if (confirming) keepRef.current?.focus();
    else if (wasConfirming.current) deleteRef.current?.focus();
    wasConfirming.current = confirming;
  }, [confirming]);

  async function run(next: Omit<Pending, 'seq'>, send: () => Promise<void>): Promise<void> {
    setFailure(null);
    setPending({ ...next, seq: groupError?.seq ?? 0 });
    try {
      await send();
    } catch (error: unknown) {
      setFailure({ kind: next.kind, memberId: next.memberId, text: failureReason(error).text });
      setPending(null);
    }
  }

  const trimmed = name.trim();
  const blocked =
    trimmed === '' ? '先给帮手小组起个名字' : trimmed === group?.name ? '名字没改' : '';

  function rename(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (group === null || blocked !== '' || busy) return;
    void run({ kind: 'rename', name: trimmed }, () =>
      manageGroup({ op: 'updateGroup', groupId: group.id, name: trimmed }),
    );
  }

  function remove(memberId: string): void {
    if (group === null || busy) return;
    void run({ kind: 'remove', memberId }, () =>
      manageGroup({ op: 'removeMember', groupId: group.id, memberId }),
    );
  }

  function deleteGroup(): void {
    if (group === null || busy) return;
    void run({ kind: 'delete' }, () => manageGroup({ op: 'deleteGroup', groupId: group.id }));
  }

  const failed = (kind: Kind, memberId?: string) =>
    failure !== null && failure.kind === kind && failure.memberId === memberId ? (
      <p className="field-error" role="alert">
        {FAILED[kind]}：{failure.text}
      </p>
    ) : null;

  const deleting = pending?.kind === 'delete';

  return (
    <Dialog.Root
      open={open && group !== null}
      onOpenChange={(next) => (next ? undefined : onClose())}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content
          className="dialog"
          aria-describedby={undefined}
          onEscapeKeyDown={(event) => {
            // Esc 先收确认行，再按一次才关对话框。
            if (!confirming) return;
            event.preventDefault();
            if (!deleting) setConfirming(false);
          }}
        >
          <Dialog.Title className="dialog-title">小组设置 · {group?.name}</Dialog.Title>
          <form className="field group-settings-name" onSubmit={rename}>
            <label className="field-label" htmlFor="group-settings-name">
              小组名称
            </label>
            <div className="group-settings-name-row">
              <input
                id="group-settings-name"
                className="field-input"
                value={name}
                maxLength={NAME_LIMIT}
                onChange={(event) => setName(event.target.value)}
              />
              <button
                type="submit"
                className="btn"
                aria-disabled={blocked !== '' || busy}
                aria-describedby={blocked === '' ? undefined : 'group-settings-name-blocked'}
              >
                {pending?.kind === 'rename' ? '正在保存…' : '保存名称'}
              </button>
            </div>
            {blocked !== '' && (
              <p id="group-settings-name-blocked" className="field-hint">
                {blocked}
              </p>
            )}
            {failed('rename')}
          </form>
          {group !== null && (
            <div className="field group-settings-avatar">
              <span className="field-label">小组头像</span>
              <div className="person">
                <AvatarFace
                  kind="group"
                  id={group.id}
                  fallback={
                    <span className="seal is-all" aria-hidden="true">
                      {sealText(group.name)}
                    </span>
                  }
                />
                <AvatarButton kind="group" id={group.id} name={group.name} />
              </div>
            </div>
          )}
          <div className="field">
            <span className="field-label">小组成员</span>
            {group !== null && group.members.length === 0 ? (
              <p className="field-hint">小组里还没有成员</p>
            ) : (
              <ul className="person-list">
                {group?.members.map((member) => (
                  <li key={member.id} className="group-settings-member">
                    <div className="person">
                      <AvatarFace
                        kind={avatarKindOf(member.id)}
                        id={member.id}
                        fallback={
                          <MemberAvatar
                            memberId={member.id}
                            label={member.label}
                            color={lookOf(member.id).color}
                          />
                        }
                      />
                      <span className="person-name">{member.label}</span>
                      <em title="在输入框里打 @ 点它，消息里会写成这样">@{member.label}</em>
                      <AvatarButton
                        kind={avatarKindOf(member.id)}
                        id={member.id}
                        name={member.label}
                      />
                      <button
                        type="button"
                        className="link-btn"
                        aria-label={`把${member.label}移出小组`}
                        aria-disabled={busy}
                        onClick={() => remove(member.id)}
                      >
                        {pending?.kind === 'remove' && pending.memberId === member.id
                          ? '正在移出…'
                          : '移出'}
                      </button>
                    </div>
                    {failed('remove', member.id)}
                  </li>
                ))}
              </ul>
            )}
          </div>
          {group !== null && group.id !== BUTLER_GROUP_ID && (
            <section className="group-danger" aria-labelledby="group-danger-title">
              <h3 id="group-danger-title" className="group-danger-title">
                危险操作
              </h3>
              {confirming ? (
                <>
                  <p className="group-danger-text">
                    确定删除「{group.name}」？
                    {sessionCount > 0 ? `小组里的 ${sessionCount} 个对话一起删除，` : ''}
                    删了找不回。
                  </p>
                  <div className="group-danger-actions">
                    <button
                      ref={keepRef}
                      type="button"
                      className="btn"
                      aria-disabled={deleting}
                      onClick={() => {
                        if (deleting) return;
                        setFailure(null);
                        setConfirming(false);
                      }}
                    >
                      先不删
                    </button>
                    <button
                      type="button"
                      className="btn btn-danger"
                      aria-disabled={busy}
                      onClick={deleteGroup}
                    >
                      {deleting ? '正在删除…' : '确定删除'}
                    </button>
                  </div>
                  {failed('delete')}
                </>
              ) : (
                <div className="group-danger-row">
                  <div>
                    <p className="group-danger-name">删除这个小组</p>
                    <p className="field-hint">小组里的对话一起删除，删了找不回。</p>
                  </div>
                  <button
                    ref={deleteRef}
                    type="button"
                    className="btn group-danger-button"
                    aria-disabled={busy}
                    onClick={() => {
                      if (busy) return;
                      setFailure(null);
                      setConfirming(true);
                    }}
                  >
                    删除小组
                  </button>
                </div>
              )}
            </section>
          )}
          <div className="dialog-actions">
            <Dialog.Close asChild>
              <button type="button" className="btn">
                关上
              </button>
            </Dialog.Close>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
