import {
  DISPATCH_RULES_STORE_SERVICE,
  type DispatchRulesRecord,
  type DispatchRulesStore,
} from '@feng/contracts';
import type { Store } from './db.js';

export { DISPATCH_RULES_STORE_SERVICE };
export type { DispatchRulesRecord, DispatchRulesStore };

interface DispatchRulesRow {
  readonly slot: number;
  readonly data: string;
  readonly version: number;
}

export function createDispatchRulesStore(store: Store): DispatchRulesStore {
  const db = store.db;
  const selectRow = db.prepare('SELECT slot, data, version FROM dispatch_rules WHERE slot = 1');
  const upsertRow = db.prepare(`
    INSERT INTO dispatch_rules (slot, data, version) VALUES (1, ?, ?)
    ON CONFLICT(slot) DO UPDATE SET data = excluded.data, version = excluded.version
  `);

  return {
    get() {
      const row = selectRow.get() as DispatchRulesRow | undefined;
      if (row === undefined) {
        return null;
      }
      return { version: row.version, data: JSON.parse(row.data) as unknown };
    },
    set(record) {
      const text = JSON.stringify(record.data ?? null);
      upsertRow.run(text, record.version);
    },
  };
}
