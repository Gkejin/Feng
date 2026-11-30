import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Store } from '@feng/store';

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

/** 头像读取接口：库里只存引用，文件落在应用数据目录；没记录就返回默认图标名。 */
export function createAvatarStore(store: Store, dataDir: string) {
  return {
    get(kind: unknown, id: unknown): Record<string, unknown> {
      const normalizedKind = normalizeKind(kind);
      const normalizedId = normalizeId(id);
      const row = store.db
        .prepare(
          'SELECT name, reference, mime_type, bytes, updated_at FROM avatar_refs WHERE kind = ? AND owner_id = ?',
        )
        .get(normalizedKind, normalizedId) as Record<string, unknown> | undefined;
      if (row === undefined || typeof row['reference'] !== 'string') {
        return {
          kind: normalizedKind,
          id: normalizedId,
          source: 'default',
          icon: DEFAULT_ICONS[normalizedKind],
        };
      }
      const reference = row['reference'];
      const path = join(dataDir, 'groups', reference);
      return {
        kind: normalizedKind,
        id: normalizedId,
        source: existsSync(path) ? 'uploaded' : 'default',
        icon: existsSync(path) ? undefined : DEFAULT_ICONS[normalizedKind],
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
    },
  };
}
