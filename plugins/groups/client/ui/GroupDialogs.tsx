import { useEffect, useState, type FormEvent } from 'react';
import { Dialog, messageOf, sealText } from '@host';
import { createGroup, setRoles, useLookOf, useUi, useWorkspace } from './session';

/** 群里能用的角色，和群服务的角色表（plugins/groups/state.mjs 的 ROLE_TABLE）一致。 */
const ROLE_TABLE = ['管家', '主助手', '执行成员', '审阅成员', '观察成员'] as const;

function NewGroupDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const members = useWorkspace((store) => store.availableMembers);
  const lookOf = useLookOf();
  const [name, setName] = useState('');
  const [picked, setPicked] = useState<readonly string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (open) {
      setName('');
      setPicked([]);
      setError('');
    }
  }, [open]);

  const blocked =
    name.trim() === '' ? '先给帮手小组起个名字' : picked.length === 0 ? '至少拉一个成员进来' : '';

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (blocked !== '' || busy) {
      return;
    }
    setBusy(true);
    setError('');
    try {
      await createGroup(
        name,
        members.filter((member) => picked.includes(member.id)),
      );
      onClose();
    } catch (failure: unknown) {
      setError(`没能新建帮手小组：${messageOf(failure)}。再点一次「新建小组」试试`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog.Root open={open} onOpenChange={(next) => (next ? undefined : onClose())}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="dialog" aria-describedby={undefined}>
          <Dialog.Title className="dialog-title">新建帮手小组</Dialog.Title>
          <form onSubmit={(event) => void submit(event)}>
            <label className="field">
              <span className="field-label">小组名称</span>
              <input
                className="field-input"
                value={name}
                placeholder="比如：网店上新"
                onChange={(event) => setName(event.target.value)}
              />
            </label>
            <fieldset className="field">
              <legend className="field-label">拉谁进来</legend>
              {members.length === 0 ? (
                <p className="field-hint">成员名单还没读到，过几秒再打开一次</p>
              ) : (
                <ul className="check-list">
                  {members.map((member) => (
                    <li key={member.id}>
                      <label className="check">
                        <input
                          type="checkbox"
                          checked={picked.includes(member.id)}
                          onChange={(event) =>
                            setPicked((current) =>
                              event.target.checked
                                ? [...current, member.id]
                                : current.filter((id) => id !== member.id),
                            )
                          }
                        />
                        <span
                          className="seal"
                          style={{ background: lookOf(member.id).color }}
                          aria-hidden="true"
                        >
                          {sealText(member.label)}
                        </span>
                        {member.label}
                      </label>
                    </li>
                  ))}
                </ul>
              )}
            </fieldset>
            {error !== '' && (
              <p className="field-error" role="alert">
                {error}
              </p>
            )}
            <div className="dialog-actions">
              {blocked !== '' && (
                <p id="new-group-blocked" className="field-hint">
                  {blocked}
                </p>
              )}
              <Dialog.Close asChild>
                <button type="button" className="btn">
                  先不建
                </button>
              </Dialog.Close>
              <button
                type="submit"
                className="btn btn-primary"
                aria-disabled={blocked !== '' || busy}
                aria-describedby={blocked === '' ? undefined : 'new-group-blocked'}
              >
                {busy ? '正在新建…' : '新建小组'}
              </button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function GroupSettingsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const group = useWorkspace(
    (store) => store.groups.find((item) => item.id === store.activeGroupId) ?? null,
  );
  const lookOf = useLookOf();
  const [error, setError] = useState('');

  async function toggleRole(role: string, on: boolean): Promise<void> {
    if (group === null) {
      return;
    }
    const roles = on ? [...group.roles, role] : group.roles.filter((item) => item !== role);
    setError('');
    try {
      await setRoles(group.id, roles);
    } catch (failure: unknown) {
      setError(`没能改「${role}」这个角色：${messageOf(failure)}。再点一次试试`);
    }
  }

  return (
    <Dialog.Root
      open={open && group !== null}
      onOpenChange={(next) => (next ? undefined : onClose())}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="dialog" aria-describedby={undefined}>
          <Dialog.Title className="dialog-title">小组设置 · {group?.name}</Dialog.Title>
          <div className="field">
            <span className="field-label">成员</span>
            <ul className="person-list">
              {group?.members.map((member) => (
                <li key={member.id} className="person">
                  <span
                    className="seal"
                    style={{ background: lookOf(member.id).color }}
                    aria-hidden="true"
                  >
                    {sealText(member.label)}
                  </span>
                  <span className="person-name">{member.label}</span>
                  <em title="在输入框里打 @ 点它，消息里会写成这样">@{member.id}</em>
                </li>
              ))}
            </ul>
          </div>
          <fieldset className="field">
            <legend className="field-label">这个帮手小组用到的角色</legend>
            <ul className="check-list">
              {ROLE_TABLE.map((role) => (
                <li key={role}>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={group?.roles.includes(role) ?? false}
                      onChange={(event) => void toggleRole(role, event.target.checked)}
                    />
                    {role}
                  </label>
                </li>
              ))}
            </ul>
            <p className="field-hint">改了马上生效，不用保存。</p>
          </fieldset>
          {error !== '' && (
            <p className="field-error" role="alert">
              {error}
            </p>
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

/** 新建群和群设置两个对话框：开关由界面临时状态管，哪儿都能叫出来。 */
export function GroupDialogs() {
  const dialog = useUi((store) => store.dialog);
  const openDialog = useUi((store) => store.openDialog);
  const close = (): void => openDialog(null);
  return (
    <>
      <NewGroupDialog open={dialog === 'new'} onClose={close} />
      <GroupSettingsDialog open={dialog === 'settings'} onClose={close} />
    </>
  );
}
