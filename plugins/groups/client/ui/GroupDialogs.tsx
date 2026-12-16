import { useEffect, useState, type FormEvent } from 'react';
import { Dialog, MemberAvatar, useMissingMembers, withoutMissing } from '@host';
import { GroupSettingsDialog } from './GroupSettingsDialog';
import { createGroup, useLookOf, useUi, useWorkspace } from './session';
import { failureReason } from './send-failure';

function NewGroupDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  // 这台电脑上没装的成员不列进可选项（走查 27）。
  const missing = useMissingMembers();
  const members = withoutMissing(
    useWorkspace((store) => store.availableMembers),
    missing,
  );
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
      setError(`没能新建帮手小组：${failureReason(failure).text}。再点一次「新建小组」试试`);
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
                        <MemberAvatar
                          memberId={member.id}
                          label={member.label}
                          color={lookOf(member.id).color}
                        />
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
