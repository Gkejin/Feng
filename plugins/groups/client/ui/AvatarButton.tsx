/** 会话成员对话框里的「换头像」：选一张图交后端，换上后这次打开期间在对话框里画出来。 */
import { useRef, useState, type ReactNode } from 'react';
import { useStore } from '@host';
import {
  avatarImages,
  avatarKey,
  canHaveAvatar,
  uploadAvatar,
  type AvatarKind,
} from './avatar-upload';

const ACCEPT = 'image/png,image/jpeg,image/gif,image/webp,image/svg+xml';

/** 换过就画换上的图，没换过画原来的印章。 */
export function AvatarFace({
  kind,
  id,
  fallback,
}: {
  readonly kind: AvatarKind;
  readonly id: string;
  readonly fallback: ReactNode;
}) {
  const image = useStore(avatarImages, (state) => state.images[avatarKey(kind, id)]);
  return image === undefined ? (
    <>{fallback}</>
  ) : (
    <img className="avatar-image" src={image} alt="" />
  );
}

export function AvatarButton({
  kind,
  id,
  name,
}: {
  readonly kind: AvatarKind;
  readonly id: string;
  /** 换谁的头像：读屏和出错那句里用。 */
  readonly name: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (!canHaveAvatar(id)) return null;
  return (
    <>
      <input
        ref={input}
        className="visually-hidden"
        type="file"
        accept={ACCEPT}
        tabIndex={-1}
        aria-hidden="true"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file === undefined) return;
          setBusy(true);
          setError('');
          uploadAvatar({ kind, id, name: file.name, file })
            .catch((reason: unknown) => {
              setError(reason instanceof Error ? reason.message : String(reason));
            })
            .finally(() => setBusy(false));
        }}
      />
      <button
        type="button"
        className="link-btn"
        aria-label={`给${name}换头像`}
        aria-disabled={busy}
        onClick={() => {
          if (!busy) input.current?.click();
        }}
      >
        {busy ? '正在换…' : '换头像'}
      </button>
      {error !== '' && (
        <p className="field-error avatar-error" role="alert">
          没能给{name}换头像：{error}
        </p>
      )}
    </>
  );
}
