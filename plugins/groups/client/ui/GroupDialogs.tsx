/**
 * 会话成员对话框（命令面板「会话成员」、对话页头的成员按钮）：没有小组这一层之后，
 * 原来「小组设置」里还有用的只剩成员名单和换头像，挪到这里，对着中栏正看着的会话。
 * 改小组名、小组头像、移出成员、删小组随小组一起没了：删会话走左栏归档。
 */
import { Dialog, MemberAvatar, shownSessionId } from '@host';
import { AvatarButton, AvatarFace } from './AvatarButton';
import { avatarKindOf } from './avatar-upload';
import { useLookOf, useUi, useWorkspace } from './session';
import { executorOf } from './sidebar-model';

/** 正看着的会话里能接话的成员：会话自己的名单，老数据没有就退到它原来所在小组的名单。 */
function useShownMembers(): { readonly title: string; readonly members: readonly string[] } {
  const data = useWorkspace();
  const id = shownSessionId(data);
  const session = data.sessions.find((item) => item.id === id);
  if (session === undefined) return { title: '', members: [] };
  const own = session.members ?? [];
  if (own.length > 0) return { title: session.title, members: own };
  const roster = data.groups.find((group) => group.id === session.groupId)?.members ?? [];
  if (roster.length > 0) return { title: session.title, members: roster.map((m) => m.id) };
  const who = executorOf(session, data.groups);
  return { title: session.title, members: who === '' ? [] : [who] };
}

function SessionMembersDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const lookOf = useLookOf();
  const { title, members } = useShownMembers();
  return (
    <Dialog.Root open={open} onOpenChange={(next) => (next ? undefined : onClose())}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="dialog" aria-describedby={undefined}>
          <Dialog.Title className="dialog-title">
            {title === '' ? '会话成员' : `会话成员 · ${title}`}
          </Dialog.Title>
          {members.length === 0 ? (
            <p className="field-hint">新对话发出第一句后，接话的成员列在这里</p>
          ) : (
            <ul className="person-list" aria-label="会话成员">
              {members.map((memberId) => {
                const look = lookOf(memberId);
                return (
                  <li key={memberId} className="session-member">
                    <div className="person">
                      <AvatarFace
                        kind={avatarKindOf(memberId)}
                        id={memberId}
                        fallback={
                          <MemberAvatar memberId={memberId} label={look.label} color={look.color} />
                        }
                      />
                      <span className="person-name">{look.label}</span>
                      <AvatarButton kind={avatarKindOf(memberId)} id={memberId} name={look.label} />
                    </div>
                  </li>
                );
              })}
            </ul>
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

/** 群插件叫得出来的对话框：开关由界面临时状态管，哪儿都能叫出来。 */
export function GroupDialogs() {
  const dialog = useUi((store) => store.dialog);
  const openDialog = useUi((store) => store.openDialog);
  return <SessionMembersDialog open={dialog === 'members'} onClose={() => openDialog(null)} />;
}
