import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { openStore } from '../../packages/store/src/db';

const migrationsDir = fileURLToPath(new URL('../../packages/store/migrations', import.meta.url));
const dirs: string[] = [];

afterEach(() => {
  // 测试自己建的临时库，跑完当场删。
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDb(): string {
  const dir = mkdtempSync(join(tmpdir(), 'store-db-pragmas-'));
  dirs.push(dir);
  return join(dir, 'center.db');
}

describe('开库 PRAGMA', () => {
  it('synchronous 显式 FULL，journal_mode 为 WAL', () => {
    const store = openStore(tempDb(), migrationsDir);
    try {
      const pragma = (name: string): unknown => {
        const row = store.db.prepare(`PRAGMA ${name}`).get() as Record<string, unknown> | undefined;
        return row === undefined ? undefined : Object.values(row)[0];
      };
      expect(Number(pragma('synchronous'))).toBe(2);
      expect(String(pragma('journal_mode')).toLowerCase()).toBe('wal');
    } finally {
      store.close();
    }
  });
});
