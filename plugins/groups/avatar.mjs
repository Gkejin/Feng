/** M8 头像纯逻辑：应用数据目录下的引用表，没上传时返回默认图标名。 */
export const AVATAR_KINDS = Object.freeze(['guardian', 'official', 'custom-member', 'group']);
export const DEFAULT_AVATAR_ICONS = Object.freeze({
  guardian: 'Crown',
  official: 'TerminalSquare',
  'custom-member': 'Bot',
  group: 'UsersRound',
});
export const AVATAR_MIME_TYPES = Object.freeze({
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
});
export const MAX_AVATAR_BYTES = 2 * 1024 * 1024;

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value, fallback = '') {
  return typeof value === 'string' && value.trim() !== '' ? value : fallback;
}

export function normalizeAvatarKind(kind) {
  const value = str(kind, 'guardian');
  return AVATAR_KINDS.includes(value) ? value : 'guardian';
}

export function createAvatarState() {
  return { avatars: new Map() };
}

/** 只记引用；图片字节由服务端写到应用数据目录，不在这里碰用户目录。 */
export function setAvatar(state, input) {
  const record = isRecord(input) ? input : {};
  const kind = normalizeAvatarKind(record['kind']);
  const id = str(record['id'], 'unknown');
  const key = `${kind}:${id}`;
  const avatar = {
    kind,
    id,
    name: str(record['name'], '头像'),
    reference: str(record['reference']),
    mimeType: str(record['mimeType'], 'image/png'),
    bytes: typeof record['bytes'] === 'number' && record['bytes'] > 0 ? record['bytes'] : 0,
    updatedAt: typeof record['updatedAt'] === 'number' ? record['updatedAt'] : Date.now(),
  };
  state.avatars.set(key, avatar);
  return avatar;
}

/** 没上传过就返回图标名，由前端决定画什么；后端不返回默认图片字节。 */
export function getAvatar(state, kind, id) {
  const normalizedKind = normalizeAvatarKind(kind);
  const avatar = state.avatars.get(`${normalizedKind}:${str(id, 'unknown')}`);
  if (avatar !== undefined) {
    return { kind: normalizedKind, id: str(id, 'unknown'), source: 'uploaded', avatar };
  }
  return {
    kind: normalizedKind,
    id: str(id, 'unknown'),
    source: 'default',
    icon: DEFAULT_AVATAR_ICONS[normalizedKind],
  };
}

export function validateAvatarUpload(input) {
  const record = isRecord(input) ? input : {};
  if (!(record['bytes'] instanceof Uint8Array) || record['bytes'].byteLength === 0) {
    return { ok: false, error: '头像内容不能为空' };
  }
  if (record['bytes'].byteLength > MAX_AVATAR_BYTES) {
    return { ok: false, error: `头像不能超过 ${MAX_AVATAR_BYTES} 字节` };
  }
  const mime = str(record['mimeType'], 'image/png');
  if (!(mime in AVATAR_MIME_TYPES)) {
    return { ok: false, error: '头像只支持 PNG/JPEG/GIF/WebP/SVG' };
  }
  const kind = normalizeAvatarKind(record['kind']);
  const id = str(record['id']);
  if (id === '') {
    return { ok: false, error: '头像对象编号不能为空' };
  }
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) {
    return { ok: false, error: '头像对象编号只能用字母、数字、下划线和横线' };
  }
  return { ok: true, kind, id, mime, extension: AVATAR_MIME_TYPES[mime] };
}
