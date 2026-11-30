import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { createDispatchRulesStore, openStore } from '../../packages/store/src/index';

const migrationsDir = fileURLToPath(new URL('../../packages/store/migrations', import.meta.url));
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('dispatch-rules 存档', () => {
  it('整份 JSON 只存一行，关库重开还在', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dispatch-rules-'));
    dirs.push(dir);
    const first = openStore(join(dir, 'rules.db'), migrationsDir);
    const data = { defaultMemberOrder: ['marvis', 'feng'], taskTags: [{ id: 'sys-env' }] };
    try {
      const store = createDispatchRulesStore(first);
      expect(store.get()).toBeNull();
      store.set({ version: 1, data });
    } finally {
      first.close();
    }

    const second = openStore(join(dir, 'rules.db'), migrationsDir);
    try {
      const store = createDispatchRulesStore(second);
      expect(store.get()).toEqual({ version: 1, data });
      const rows = second.db.prepare('SELECT COUNT(*) AS count FROM dispatch_rules').get() as {
        count: number;
      };
      expect(rows.count).toBe(1);
    } finally {
      second.close();
    }
  });
});
