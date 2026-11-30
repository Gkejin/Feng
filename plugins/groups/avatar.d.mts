export const AVATAR_KINDS: readonly string[];
export const DEFAULT_AVATAR_ICONS: Readonly<Record<string, string>>;
export const AVATAR_MIME_TYPES: Readonly<Record<string, string>>;
export const MAX_AVATAR_BYTES: number;

export interface AvatarRecord {
  kind: string;
  id: string;
  name: string;
  reference: string;
  mimeType: string;
  bytes: number;
  updatedAt: number;
}

export interface AvatarState {
  avatars: Map<string, AvatarRecord>;
}

export type AvatarView =
  | { kind: string; id: string; source: 'uploaded'; avatar: AvatarRecord }
  | { kind: string; id: string; source: 'default'; icon: string };

export function createAvatarState(): AvatarState;
export function normalizeAvatarKind(kind: unknown): string;
export function setAvatar(state: AvatarState, input: unknown): AvatarRecord;
export function getAvatar(state: AvatarState, kind: unknown, id: unknown): AvatarView;
export function validateAvatarUpload(
  input: unknown,
):
  | { ok: true; kind: string; id: string; mime: string; extension: string }
  | { ok: false; error: string };
