import { existsSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { Store } from '@feng/store';
import { log } from './log';

const DEFAULT_ICONS: Readonly<Record<string, string>> = Object.freeze({
  guardian: 'Crown',
  official: 'TerminalSquare',
  'custom-member': 'Bot',
  group: 'UsersRound',
});

function normalizeKind(kind: unknown): string {
  return typeof kind === 'string' && kind in DEFAULT_ICONS ? kind : 'guardian';
}

function normalizeId(id: unknown): string {
  return typeof id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(id) ? id : '';
}

/** 头像文件只能落在 dataDir/groups 里：绝对路径、盘符和向上跨目录的引用都不许碰。 */
function resolveAvatarPath(dataDir: string, reference: string): string | null {
  if (reference === '' || isAbsolute(reference) || /^[A-Za-z]:/.test(reference)) {
    return null;
  }
  const groupsDir = resolve(dataDir, 'groups');
  const path = resolve(join(groupsDir, reference));
  const rel = relative(groupsDir, path);
  if (rel === '' || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) {
    return null;
  }
  return path;
}

function defaultView(kind: string, id: string): Record<string, unknown> {
  return {
    kind,
    id,
    source: 'default',
    icon: DEFAULT_ICONS[kind],
  };
}

/** 头像读取接口：库里只存引用，文件落在应用数据目录；没记录就返回默认图标名。 */
export function createAvatarStore(store: Store, dataDir: string) {
  return {
    get(kind: unknown, id: unknown): Record<string, unknown> {
      const normalizedKind = normalizeKind(kind);
      const normalizedId = normalizeId(id);
      let row: Record<string, unknown> | undefined;
      try {
        row = store.db
          .prepare(
            'SELECT name, reference, mime_type, bytes, updated_at FROM avatar_refs WHERE kind = ? AND owner_id = ?',
          )
          .get(normalizedKind, normalizedId);
      } catch (error) {
        log.error('头像存储', '读取头像引用失败，回退默认头像：' + String(error));
        return defaultView(normalizedKind, normalizedId);
      }
      if (row === undefined || typeof row['reference'] !== 'string') {
        return defaultView(normalizedKind, normalizedId);
      }
      const reference = row['reference'];
      const path = resolveAvatarPath(dataDir, reference);
      if (path === null) {
        return defaultView(normalizedKind, normalizedId);
      }
      const uploaded = existsSync(path);
      return {
        kind: normalizedKind,
        id: normalizedId,
        source: uploaded ? 'uploaded' : 'default',
        icon: uploaded ? undefined : DEFAULT_ICONS[normalizedKind],
        avatar: {
          name: row['name'],
          reference,
          mimeType: row['mime_type'],
          bytes: row['bytes'],
          updatedAt: row['updated_at'],
        },
      };
    },
    upsert(avatar: Record<string, unknown>): void {
      const kind = normalizeKind(avatar['kind']);
      const ownerId = normalizeId(avatar['id']);
      const reference = avatar['reference'];
      if (ownerId === '' || typeof reference !== 'string' || reference === '') {
        return;
      }
      if (resolveAvatarPath(dataDir, reference) === null) {
        log.warn('头像存储', '头像引用不在 groups 目录内，拒绝写入');
        return;
      }
      try {
        store.db
          .prepare(
            'INSERT INTO avatar_refs(kind, owner_id, name, reference, mime_type, bytes, updated_at) ' +
              'VALUES(?,?,?,?,?,?,?) ON CONFLICT(kind, owner_id) DO UPDATE SET ' +
              'name = excluded.name, reference = excluded.reference, mime_type = excluded.mime_type, ' +
              'bytes = excluded.bytes, updated_at = excluded.updated_at',
          )
          .run(
            kind,
            ownerId,
            typeof avatar['name'] === 'string' ? avatar['name'] : '头像',
            reference,
            typeof avatar['mimeType'] === 'string' ? avatar['mimeType'] : 'image/png',
            typeof avatar['bytes'] === 'number' ? avatar['bytes'] : 0,
            typeof avatar['updatedAt'] === 'number' ? avatar['updatedAt'] : Date.now(),
          );
      } catch (error) {
        log.error('头像存储', '写入头像引用失败：' + String(error));
      }
    },
  };
}
