import {
  SETTINGS_VERSION,
  SETTING_DEFINITIONS,
  defaultSettingValues,
  isKnownSetting,
  validateSettingValue,
  type SettingProblem,
  type SettingsView,
} from '@feng/contracts';
import type { Store } from './db';

export interface SettingResult {
  readonly applied: boolean;
  readonly code?: string;
  readonly message?: string;
}

export interface SetManyResult {
  readonly applied: string[];
  readonly rejected: readonly SettingResult[];
}

export interface SkippedSetting {
  readonly key: string;
  readonly code?: string;
  readonly message?: string;
}

export interface RestoreResult {
  readonly applied: readonly string[];
  readonly skipped: readonly SkippedSetting[];
}

export interface StartupReport {
  readonly message: string;
  readonly items: readonly SettingProblem[];
}

export interface SettingsService {
  readonly store: Store;
  all(): SettingsView;
  get(key: string): unknown;
  set(key: string, value: unknown, source?: 'local' | 'session'): SettingResult;
  setMany(values: Readonly<Record<string, unknown>>): SetManyResult;
  clearSession(): void;
  snapshotBestValid(): string;
  restoreFromSnapshot(payload: string): RestoreResult;
  reset(key: string): SettingResult;
  resetGroup(group: string): readonly string[];
  resetAll(): void;
  startupReport(): StartupReport | null;
}

export interface SettingsServiceOptions {
  readonly defaultVersion?: string;
}

interface LocalRow {
  readonly value: string;
  readonly version: string;
}

interface SnapshotRow {
  readonly createdAt: number;
  readonly payload: string;
}

/**
 * 值和默认值版本都没变就不改这一行：存一遍原样的值不碰库文件。数据这一层整个进 Git（走查 104），
 * 原样再存一次也改库的话，每点一次「立即上传」都多一个空改动的提交，永远到不了「已是最新」。
 */
const UPSERT_SQL =
  'INSERT INTO settings(key, value, default_value_at_version, updated_at) VALUES(?,?,?,?) ' +
  'ON CONFLICT(key) DO UPDATE SET value = excluded.value, ' +
  'default_value_at_version = excluded.default_value_at_version, updated_at = excluded.updated_at ' +
  'WHERE settings.value IS NOT excluded.value ' +
  'OR settings.default_value_at_version IS NOT excluded.default_value_at_version';

export function createSettingsService(
  store: Store,
  options: SettingsServiceOptions = {},
): SettingsService {
  const defaultVersion = options.defaultVersion ?? SETTINGS_VERSION;
  const session = new Map<string, unknown>();
  const defaults = defaultSettingValues();
  const problems: SettingProblem[] = [];

  function localRows(): Map<string, LocalRow> {
    const rows = store.db
      .prepare('SELECT key, value, default_value_at_version FROM settings')
      .all();
    const found = new Map<string, LocalRow>();
    for (const row of rows) {
      const record = row as Record<string, unknown>;
      const key = record['key'];
      const value = record['value'];
      const version = record['default_value_at_version'];
      if (typeof key === 'string' && typeof value === 'string') {
        found.set(key, {
          value,
          version: typeof version === 'string' ? version : '',
        });
      }
    }
    return found;
  }

  function parseValue(raw: string): unknown {
    try {
      return JSON.parse(raw) as unknown;
    } catch {
      return undefined;
    }
  }

  function writeLocal(key: string, value: unknown): void {
    store.db
      .prepare(UPSERT_SQL)
      .run(key, JSON.stringify(value) ?? 'null', defaultVersion, Date.now());
  }

  function deleteLocal(key: string): void {
    store.db.prepare('DELETE FROM settings WHERE key = ?').run(key);
  }

  function snapshotRows(): SnapshotRow[] {
    const rows = store.db
      .prepare(
        'SELECT created_at, payload FROM settings_snapshot ORDER BY created_at DESC, id DESC',
      )
      .all();
    return rows.map((row) => {
      const record = row as Record<string, unknown>;
      return {
        createdAt: typeof record['created_at'] === 'number' ? record['created_at'] : 0,
        payload: typeof record['payload'] === 'string' ? record['payload'] : '',
      };
    });
  }

  function fallbackFor(key: string): unknown {
    for (const row of snapshotRows()) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(row.payload) as unknown;
      } catch {
        continue;
      }
      if (typeof parsed !== 'object' || parsed === null) {
        continue;
      }
      const value = (parsed as Record<string, unknown>)[key];
      if (value !== undefined && validateSettingValue(key, value).ok) {
        return value;
      }
    }
    return defaults[key];
  }

  function snapshotCurrentRaw(): void {
    const values: Record<string, unknown> = {};
    for (const [key, row] of localRows()) {
      values[key] = parseValue(row.value);
    }
    store.db
      .prepare('INSERT INTO settings_snapshot(created_at, payload) VALUES(?,?)')
      .run(Date.now(), JSON.stringify(values));
  }

  for (const [key, row] of localRows()) {
    if (!isKnownSetting(key)) {
      deleteLocal(key);
      continue;
    }
    const value = parseValue(row.value);
    const verdict = validateSettingValue(key, value);
    if (!verdict.ok) {
      // 回退前先原样留一份证据：坏值与现值都能从最近快照里读回来。
      if (problems.length === 0) {
        snapshotCurrentRaw();
      }
      const valueAfterFallback = fallbackFor(key);
      problems.push({
        key,
        message: verdict.message,
        badValue: value,
        value: valueAfterFallback,
      });
      writeLocal(key, valueAfterFallback);
    }
  }

  function all(): SettingsView {
    const local = localRows();
    const values: Record<string, unknown> = {};
    const origins: Record<string, 'default' | 'local' | 'session'> = {};
    const changedDefaults: string[] = [];
    for (const definition of SETTING_DEFINITIONS) {
      const key = definition.key;
      if (session.has(key)) {
        values[key] = session.get(key);
        origins[key] = 'session';
        continue;
      }
      const row = local.get(key);
      if (row === undefined) {
        values[key] = defaults[key];
        origins[key] = 'default';
        continue;
      }
      values[key] = parseValue(row.value);
      origins[key] = 'local';
      if (row.version !== defaultVersion) {
        changedDefaults.push(key);
      }
    }
    return { values, origins, changedDefaults, problems };
  }

  function set(key: string, value: unknown, source: 'local' | 'session' = 'local'): SettingResult {
    const verdict = validateSettingValue(key, value);
    if (!verdict.ok) {
      return { applied: false, code: 'invalid-setting', message: verdict.message };
    }
    if (
      source === 'session' &&
      SETTING_DEFINITIONS.some((item) => item.key === key && item.cannotOverride)
    ) {
      return {
        applied: false,
        code: 'setting-cannot-override',
        message: `${key} 不能被会话级设置覆盖`,
      };
    }
    if (source === 'session') {
      session.set(key, value);
    } else {
      writeLocal(key, value);
    }
    return { applied: true };
  }

  return {
    store,
    all,
    get: (key: string) => all().values[key],
    set,
    setMany(values) {
      const applied: string[] = [];
      const rejected: SettingResult[] = [];
      store.db.exec('BEGIN IMMEDIATE');
      try {
        for (const [key, value] of Object.entries(values)) {
          const result = set(key, value);
          if (result.applied) {
            applied.push(key);
          } else {
            rejected.push(result);
          }
        }
        store.db.exec('COMMIT');
      } catch (error: unknown) {
        store.db.exec('ROLLBACK');
        throw error;
      }
      return { applied, rejected };
    },
    clearSession: () => {
      session.clear();
    },
    snapshotBestValid() {
      const payload = JSON.stringify(all().values);
      store.db
        .prepare('INSERT INTO settings_snapshot(created_at, payload) VALUES(?,?)')
        .run(Date.now(), payload);
      return payload;
    },
    restoreFromSnapshot(payload) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(payload) as unknown;
      } catch {
        throw new Error('快照不是合法 JSON');
      }
      if (typeof parsed !== 'object' || parsed === null) {
        throw new Error('快照内容不是设置对象');
      }
      const record = parsed as Record<string, unknown>;
      const applied: string[] = [];
      const skipped: SkippedSetting[] = [];
      store.db.exec('BEGIN IMMEDIATE');
      try {
        for (const definition of SETTING_DEFINITIONS) {
          const value = record[definition.key];
          if (value !== undefined) {
            const result = set(definition.key, value);
            if (result.applied) {
              applied.push(definition.key);
            } else {
              skipped.push({
                key: definition.key,
                ...(result.code !== undefined ? { code: result.code } : {}),
                ...(result.message !== undefined ? { message: result.message } : {}),
              });
            }
          }
        }
        store.db.exec('COMMIT');
      } catch (error: unknown) {
        store.db.exec('ROLLBACK');
        throw error;
      }
      return { applied, skipped };
    },
    reset(key) {
      session.delete(key);
      if (!isKnownSetting(key)) {
        return { applied: false, code: 'invalid-setting', message: `不认识的设置项：${key}` };
      }
      deleteLocal(key);
      return { applied: true };
    },
    resetGroup(group) {
      const keys = SETTING_DEFINITIONS.filter((definition) => definition.group === group).map(
        (definition) => definition.key,
      );
      for (const key of keys) {
        session.delete(key);
      }
      if (keys.length === 0) {
        return [];
      }
      store.db.exec('BEGIN IMMEDIATE');
      try {
        for (const key of keys) {
          deleteLocal(key);
        }
        store.db.exec('COMMIT');
      } catch (error: unknown) {
        store.db.exec('ROLLBACK');
        throw error;
      }
      return keys;
    },
    resetAll() {
      session.clear();
      store.db.exec('BEGIN IMMEDIATE');
      try {
        store.db.exec('DELETE FROM settings');
        store.db.exec('COMMIT');
      } catch (error: unknown) {
        store.db.exec('ROLLBACK');
        throw error;
      }
    },
    startupReport() {
      if (problems.length === 0) {
        return null;
      }
      return {
        message: `有 ${problems.length} 项设置没保存，已退回上次能用的值`,
        items: problems,
      };
    },
  };
}
