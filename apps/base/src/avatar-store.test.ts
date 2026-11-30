import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { openStore } from '@feng/store';
import { createAvatarStore } from './avatar-store';

const migrationsDir = fileURLToPath(new URL('../../../packages/store/migrations', import.meta.url));
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('头像读取接口', () => {
  it('没上传时返回默认图标名', () => {
    const dir = mkdtempSync(join(tmpdir(), 'avatar-http-'));
    dirs.push(dir);
    const store = openStore(join(dir, 'settings.db'), migrationsDir);
    const avatars = createAvatarStore(store, join(dir, 'plugin-data'));
    expect(avatars.get('guardian', 'butler')).toMatchObject({
      kind: 'guardian',
      id: 'butler',
      source: 'default',
      icon: 'Crown',
    });
    store.close();
  });

  it('上传后返回引用，文件不在时退回默认图标', () => {
    const dir = mkdtempSync(join(tmpdir(), 'avatar-http-'));
    dirs.push(dir);
    const store = openStore(join(dir, 'settings.db'), migrationsDir);
    store.db
      .prepare(
        'INSERT INTO avatar_refs(kind, owner_id, name, reference, mime_type, bytes, updated_at) VALUES(?,?,?,?,?,?,?)',
      )
      .run('group', 'team-a', '小组', 'missing.png', 'image/png', 12, 1);
    const avatars = createAvatarStore(store, join(dir, 'plugin-data'));
    const view = avatars.get('group', 'team-a');
    expect(view['source']).toBe('default');
    expect(view['icon']).toBe('UsersRound');
    expect(view['avatar']).toMatchObject({ reference: 'missing.png', bytes: 12 });
    store.close();
  });

  it('头像事件会把引用写进 avatar_refs 表', () => {
    const dir = mkdtempSync(join(tmpdir(), 'avatar-http-'));
    dirs.push(dir);
    const store = openStore(join(dir, 'settings.db'), migrationsDir);
    const avatars = createAvatarStore(store, join(dir, 'plugin-data'));
    avatars.upsert({
      kind: 'official',
      id: 'codex',
      name: '官方成员头像',
      reference: 'official-codex.png.b64',
      mimeType: 'image/png',
      bytes: 16,
      updatedAt: 7,
    });
    expect(
      store.db
        .prepare('SELECT reference, mime_type FROM avatar_refs WHERE kind = ? AND owner_id = ?')
        .get('official', 'codex'),
    ).toEqual({ reference: 'official-codex.png.b64', mime_type: 'image/png' });
    store.close();
  });
});
