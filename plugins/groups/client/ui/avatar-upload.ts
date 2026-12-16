/**
 * 换头像（走查第 32 条）：会话成员对话框里给每个成员换一张图（后端还认小组头像，界面不再给入口）。后端早就有（plugins/groups/avatar.mjs 存引用、
 * 服务端 avatarUpload 落盘），这里只是界面入口：选图、缩成小图、交后端，再问一次基座确认存上了。
 * 命令通道单条 64 KB 封顶，原图常常超，所以先在界面里缩成 128 像素见方的 PNG（还超就换 JPEG）。
 * 后端只回引用、不回图片字节，换上的图这次打开期间在界面里记着画；重启后要等能读图的接口。
 */
import { asDict, createStore, getAvatar, groupsCommand, REGISTRY_MEMBERS, text } from '@host';

/** 和后端 AVATAR_KINDS 一一对应：风自己、在册的官方成员、自加的成员、小组。 */
export type AvatarKind = 'guardian' | 'official' | 'custom-member' | 'group';

/** 后端头像编号只收字母、数字、下划线和横线，最长 64 个（validateAvatarUpload 同一条）。 */
const AVATAR_ID = /^[A-Za-z0-9_-]{1,64}$/u;
/** 缩成多大的见方小图。 */
export const AVATAR_EDGE = 128;
/** 交后端的 base64 最多这么长：命令通道 64 KB 封顶，留出别的字段的位置。 */
export const AVATAR_BASE64_LIMIT = 48 * 1024;
const CONFIRM_TRIES = 10;
const CONFIRM_GAP_MS = 300;

/** 成员该记成哪一种头像：风自己、在册名单里的官方成员、别的都是自加的。 */
export function avatarKindOf(memberId: string): AvatarKind {
  if (memberId === 'feng') return 'guardian';
  return REGISTRY_MEMBERS.some((member) => member.id === memberId) ? 'official' : 'custom-member';
}

/** 这个编号后端收不收：收不了的不给换头像的入口。 */
export function canHaveAvatar(id: string): boolean {
  return AVATAR_ID.test(id);
}

/** 数据网址拆成类型和 base64 正文。 */
export function splitDataUrl(url: string): { readonly mimeType: string; readonly base64: string } {
  const match = /^data:([^;,]+);base64,(.*)$/u.exec(url);
  return match === null
    ? { mimeType: '', base64: '' }
    : { mimeType: match[1] ?? '', base64: match[2] ?? '' };
}

/** 基座回的头像视图：是不是换过，换的时刻。 */
export function uploadedAt(view: unknown): number | null {
  const record = asDict(view);
  if (text(record['source']) !== 'uploaded') return null;
  const at = asDict(record['avatar'])['updatedAt'];
  return typeof at === 'number' && Number.isFinite(at) ? at : 0;
}

/** 这次打开期间换上的图：种类加编号 → 数据网址。 */
export const avatarImages = createStore<{ readonly images: Readonly<Record<string, string>> }>(
  () => ({ images: {} }),
);

export function avatarKey(kind: AvatarKind, id: string): string {
  return `${kind}:${id}`;
}

function loadImage(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      URL.revokeObjectURL(url);
      resolve(image);
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('这张图读不出来，换一张 PNG、JPEG、GIF、WebP 或 SVG 试试'));
    };
    image.src = url;
  });
}

/** 居中裁成见方、缩到 AVATAR_EDGE，先出 PNG，太大换 JPEG。 */
async function shrink(file: File): Promise<string> {
  const image = await loadImage(file);
  const side = Math.min(image.naturalWidth, image.naturalHeight);
  if (side <= 0) throw new Error('这张图是空的，换一张试试');
  const canvas = document.createElement('canvas');
  canvas.width = AVATAR_EDGE;
  canvas.height = AVATAR_EDGE;
  const context = canvas.getContext('2d');
  if (context === null) throw new Error('这台电脑画不了图，换头像暂时用不了');
  context.drawImage(
    image,
    (image.naturalWidth - side) / 2,
    (image.naturalHeight - side) / 2,
    side,
    side,
    0,
    0,
    AVATAR_EDGE,
    AVATAR_EDGE,
  );
  const png = canvas.toDataURL('image/png');
  if (splitDataUrl(png).base64.length <= AVATAR_BASE64_LIMIT) return png;
  const jpeg = canvas.toDataURL('image/jpeg', 0.85);
  if (splitDataUrl(jpeg).base64.length <= AVATAR_BASE64_LIMIT) return jpeg;
  throw new Error('缩小以后还是太大，换一张简单些的图试试');
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 换一张头像：缩图、交后端、确认存上了；存上了把图记进 avatarImages，没存上抛出原因。
 * 后端换好只发一条不转给界面的事件，所以再问基座：来源变成「换过」、时刻不早于这次才算数。
 */
export async function uploadAvatar(input: {
  readonly kind: AvatarKind;
  readonly id: string;
  readonly name: string;
  readonly file: File;
}): Promise<void> {
  if (!canHaveAvatar(input.id)) throw new Error('这个编号存不了头像');
  const url = await shrink(input.file);
  const { mimeType, base64 } = splitDataUrl(url);
  const startedAt = Date.now();
  await groupsCommand({
    op: 'avatarUpload',
    kind: input.kind,
    id: input.id,
    name: input.name,
    mimeType,
    bytes: base64,
  });
  for (let tries = 0; tries < CONFIRM_TRIES; tries += 1) {
    const at = uploadedAt(await getAvatar({ kind: input.kind, id: input.id }).catch(() => null));
    if (at !== null && (at === 0 || at >= startedAt - 1000)) {
      avatarImages.setState((state) => ({
        images: { ...state.images, [avatarKey(input.kind, input.id)]: url },
      }));
      return;
    }
    await wait(CONFIRM_GAP_MS);
  }
  throw new Error('头像没存上，再换一次试试');
}
