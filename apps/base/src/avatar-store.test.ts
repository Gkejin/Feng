import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openStore } from '@feng/store';
import { createAvatarStore } from './avatar-store';
import { log } from './log';

const migrationsDir = fileURLToPath(new URL('../../../packages/store/migrations', import.meta.url));
const dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});

function tempStore() {
  const dir = mkdtempSync(join(tmpdir(), 'avatar-http-'));
  dirs.push(dir);
  const store = openStore(join(dir, 'settings.db'), migrationsDir);
  return { dir, store, dataDir: join(dir, 'plugin-data') };
}

function insertAvatar(store: ReturnType<typeof openStore>, reference: string): void {
  store.db
    .prepare(
      'INSERT INTO avatar_refs(kind, owner_id, name, reference, mime_type, bytes, updated_at) VALUES(?,?,?,?,?,?,?)',
    )
    .run('group', 'team-a', '小组', reference, 'image/png', 12, 1);
}

describe('头像读取接口', () => {
  it('没上传时返回默认图标名', () => {
    const { store, dataDir } = tempStore();
    const avatars = createAvatarStore(store, dataDir);
    expect(avatars.get('guardian', 'butler')).toMatchObject({
      kind: 'guardian',
      id: 'butler',
      source: 'default',
      icon: 'Crown',
    });
    store.close();
  });

  it('上传后返回引用，文件不在时退回默认图标', () => {
    const { store, dataDir } = tempStore();
    insertAvatar(store, 'missing.png');
    const avatars = createAvatarStore(store, dataDir);
    const view = avatars.get('group', 'team-a');
    expect(view['source']).toBe('default');
    expect(view['icon']).toBe('UsersRound');
    expect(view['avatar']).toMatchObject({ reference: 'missing.png', bytes: 12 });
    store.close();
  });

  it('头像事件会把引用写进 avatar_refs 表', () => {
    const { store, dataDir } = tempStore();
    const avatars = createAvatarStore(store, dataDir);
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

  it('引用带 .. 时读写都拒绝，不探测 groups 目录外的文件', () => {
    const { dir, store, dataDir } = tempStore();
    const outside = join(dir, 'secret.png');
    writeFileSync(outside, 'outside');
    insertAvatar(store, '..\\..\\secret.png');
    const avatars = createAvatarStore(store, dataDir);
    expect(avatars.get('group', 'team-a')).toEqual({
      kind: 'group',
      id: 'team-a',
      source: 'default',
      icon: 'UsersRound',
    });
    avatars.upsert({
      kind: 'custom-member',
      id: 'attacker',
      reference: '..\\..\\secret.png',
    });
    expect(
      store.db
        .prepare('SELECT reference FROM avatar_refs WHERE kind = ? AND owner_id = ?')
        .get('custom-member', 'attacker'),
    ).toBeUndefined();
    expect(existsSync(outside)).toBe(true);
    store.close();
  });

  it('绝对路径和盘符引用读写都拒绝', () => {
    const { store, dataDir } = tempStore();
    const avatars = createAvatarStore(store, dataDir);
    const refs = [join(tmpdir(), 'secret.png'), 'C:\\secret.png'];
    for (const reference of refs) {
      avatars.upsert({ kind: 'official', id: 'bad', reference });
      insertAvatar(store, reference);
      expect(avatars.get('group', 'team-a')).toEqual({
        kind: 'group',
        id: 'team-a',
        source: 'default',
        icon: 'UsersRound',
      });
      store.db
        .prepare('DELETE FROM avatar_refs WHERE kind = ? AND owner_id = ?')
        .run('group', 'team-a');
    }
    expect(
      store.db
        .prepare('SELECT reference FROM avatar_refs WHERE kind = ? AND owner_id = ?')
        .get('official', 'bad'),
    ).toBeUndefined();
    store.close();
  });

  it('引用指向 groups 内文件时返回上传态', () => {
    const { store, dataDir } = tempStore();
    const groupsDir = join(dataDir, 'groups');
    const uploaded = join(groupsDir, 'team.png');
    mkdirSync(groupsDir, { recursive: true });
    writeFileSync(uploaded, 'png');
    insertAvatar(store, 'team.png');
    const avatars = createAvatarStore(store, dataDir);
    const view = avatars.get('group', 'team-a');
    expect(view['source']).toBe('uploaded');
    expect(view['icon']).toBeUndefined();
    expect(view['avatar']).toMatchObject({ reference: 'team.png', bytes: 12 });
    store.close();
  });

  it('库读取抛错时记日志并回退默认头像，不抛出', () => {
    const { store, dataDir } = tempStore();
    store.db.prepare('DROP TABLE avatar_refs').run();
    const errorSpy = vi.spyOn(log, 'error').mockImplementation(() => undefined);
    const avatars = createAvatarStore(store, dataDir);
    let view: Record<string, unknown> | undefined;
    expect(() => {
      view = avatars.get('group', 'team-a');
    }).not.toThrow();
    expect(view).toEqual({
      kind: 'group',
      id: 'team-a',
      source: 'default',
      icon: 'UsersRound',
    });
    expect(errorSpy).toHaveBeenCalled();
    errorSpy.mockRestore();
    store.close();
  });

  it('库写入抛错时记日志，不抛出也不落库', () => {
    const { store, dataDir } = tempStore();
    store.db.prepare('DROP TABLE avatar_refs').run();
    const errorSpy = vi.spyOn(log, 'error').mockImplementation(() => undefined);
    const avatars = createAvatarStore(store, dataDir);
    expect(() =>
      avatars.upsert({ kind: 'official', id: 'codex', reference: 'codex.png' }),
    ).not.toThrow();
    expect(errorSpy).toHaveBeenCalled();
    errorSpy.mockRestore();
    store.close();
  });
});
