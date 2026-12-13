import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  SETTING_DEFINITIONS,
  type SettingsDeclarationsView,
  type SettingsView,
} from '../../packages/contracts/src/index';
import { startBaseServer } from '../../apps/base/src/http';
import { getSettings, patchSettings } from '../../apps/shell/src/settings-client';
import { openStore } from '../../packages/store/src/db';
import { createSettingsService } from '../../packages/store/src/settings';

const TOKEN = 'unit-test-token';
const KEY = 'recovery.dismissedRestoreAt';
const migrationsDir = fileURLToPath(new URL('../../packages/store/migrations/', import.meta.url));
const temporaryDirs: string[] = [];
const temporaryStores: ReturnType<typeof openStore>[] = [];

function startSettingsServer() {
  const dir = mkdtempSync(join(tmpdir(), 'settings-recovery-dismissed-'));
  temporaryDirs.push(dir);
  const store = openStore(join(dir, 'settings.db'), migrationsDir);
  temporaryStores.push(store);
  return startBaseServer(TOKEN, undefined, undefined, {
    settings: createSettingsService(store),
    snapshotDir: join(dir, 'snapshots'),
  });
}

afterEach(() => {
  for (const store of temporaryStores.splice(0)) {
    store.close();
  }
  for (const dir of temporaryDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const declarations = (await import(
  // @ts-expect-error 插件入口是普通 .mjs，没有单独的声明文件。
  '../../plugins/settings/server/index.mjs'
)) as { SETTINGS_DECLARATIONS_VIEW: SettingsDeclarationsView };

describe('备份恢复横幅的知道了时刻', () => {
  it('登记成从 0 起算的数字设置，默认值是 0', () => {
    const definition = SETTING_DEFINITIONS.find((item) => item.key === KEY);
    expect(definition).toBeDefined();
    expect(definition?.kind).toBe('number');
    expect(definition?.defaultValue).toBe(0);
    expect(definition?.min).toBe(0);
    expect(definition?.description).toBe('备份恢复横幅点过『知道了』的那次恢复时刻');
  });

  it('patchSettings 写得进去，getSettings 读得回来', async () => {
    const started = await startSettingsServer();
    try {
      const restoredAt = 1_762_800_000_000;
      const patched = await patchSettings(started.port, TOKEN, { [KEY]: restoredAt });
      expect(patched.applied).toContain(KEY);
      expect(patched.rejected).toEqual([]);
      expect(patched.view.values[KEY]).toBe(restoredAt);

      const readBack: SettingsView = await getSettings(started.port, TOKEN);
      expect(readBack.values[KEY]).toBe(restoredAt);
    } finally {
      started.server.close();
    }
  });

  it('patchSettings 拒收负数，不覆盖已记下的时刻', async () => {
    const started = await startSettingsServer();
    try {
      const first = await patchSettings(started.port, TOKEN, { [KEY]: 123 });
      expect(first.applied).toContain(KEY);

      const second = await patchSettings(started.port, TOKEN, { [KEY]: -1 });
      expect(second.applied).toEqual([]);
      expect(second.rejected).toEqual([
        {
          applied: false,
          code: 'invalid-setting',
          message: KEY + ' 要在 0 到 0 之间',
        },
      ]);

      const readBack: SettingsView = await getSettings(started.port, TOKEN);
      expect(readBack.values[KEY]).toBe(123);
    } finally {
      started.server.close();
    }
  });

  it('设置页通用表单和深链清单都不显示它', () => {
    const view = declarations.SETTINGS_DECLARATIONS_VIEW;
    for (const group of view.groups) {
      const schema = group.schema as { properties?: Record<string, unknown> };
      expect(Object.keys(schema.properties ?? {})).not.toContain(KEY);
    }
    expect(view.index.map((entry) => entry.id)).not.toContain(KEY);
  });
});
