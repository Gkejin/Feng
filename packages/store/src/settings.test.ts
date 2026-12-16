import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { openStore, type Store } from './db';
import { createSettingsService, type SettingsService } from './settings';

const migrationsDir = fileURLToPath(new URL('../migrations', import.meta.url));
const temporaryDirs: string[] = [];
const temporaryStores: Store[] = [];

function makeService(): { store: Store; settings: SettingsService } {
  const dir = mkdtempSync(join(tmpdir(), 'settings-test-'));
  temporaryDirs.push(dir);
  const store = openStore(join(dir, 'settings.db'), migrationsDir);
  temporaryStores.push(store);
  return { store, settings: createSettingsService(store) };
}

afterEach(() => {
  for (const store of temporaryStores.splice(0)) {
    store.close();
  }
  for (const dir of temporaryDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('设置服务三层来源', () => {
  it('出厂默认 < 本机设置 < 会话级覆盖', () => {
    const { settings } = makeService();
    expect(settings.get('theme')).toBe('system');
    expect(settings.all().origins['theme']).toBe('default');

    expect(settings.set('theme', 'dark').applied).toBe(true);
    expect(settings.get('theme')).toBe('dark');
    expect(settings.all().origins['theme']).toBe('local');

    expect(settings.set('theme', 'light', 'session').applied).toBe(true);
    expect(settings.get('theme')).toBe('light');
    expect(settings.all().origins['theme']).toBe('session');

    settings.clearSession();
    expect(settings.get('theme')).toBe('dark');
  });

  it('新装时危险动作先拦下默认开着', () => {
    const { settings } = makeService();
    expect(settings.get('security.mode')).toBe('on');
    expect(settings.all().origins['security.mode']).toBe('default');
  });

  it('会话覆盖不写库，进程重启后只剩本机的值', () => {
    const { store, settings } = makeService();
    settings.set('theme', 'dark');
    settings.set('theme', 'light', 'session');
    const reopened = createSettingsService(store);
    expect(reopened.get('theme')).toBe('dark');
  });

  it('非法值不写盘、只拦那一项，其余照常生效', () => {
    const { settings } = makeService();
    const result = settings.setMany({
      theme: '暖灰',
      'notify.sound': false,
      'reading.fontSize': 201,
    });
    expect(result.applied).toEqual(['notify.sound']);
    expect(result.rejected).toHaveLength(2);
    expect(settings.get('theme')).toBe('system');
    expect(settings.get('notify.sound')).toBe(false);
    expect(settings.get('reading.fontSize')).toBe(100);
    expect(settings.all().values['theme']).toBe('system');
  });

  it('安全组不可覆盖项挡得住会话级覆盖', () => {
    const { settings } = makeService();
    expect(settings.set('security.mode', 'off', 'session').applied).toBe(false);
    expect(settings.get('security.mode')).toBe('on');
    expect(settings.set('security.mode', 'off').applied).toBe(true);
  });

  it('默认值换了版本会标「默认值已更新，你的值仍生效」', () => {
    const { settings } = makeService();
    settings.set('theme', 'dark');
    expect(settings.all().changedDefaults).toEqual([]);

    const bumped = createSettingsService(settings.store, { defaultVersion: 'v2' });
    expect(bumped.all().changedDefaults).toContain('theme');
    expect(bumped.get('theme')).toBe('dark');
  });

  it('原样再存一次不改库：值和版本都没变就不动这一行，变了照常写', () => {
    const { store, settings } = makeService();
    const row = () =>
      store.db.prepare('SELECT value, updated_at FROM settings WHERE key = ?').get('theme') as {
        value: string;
        updated_at: number;
      };
    const changes = () =>
      Number((store.db.prepare('SELECT total_changes() AS n').get() as { n: number }).n);
    expect(settings.set('theme', 'dark').applied).toBe(true);
    const first = row();
    const before = changes();
    // 原样再存：照样回「已生效」，但一行都不改（库文件不变，数据仓库没有新改动）。
    expect(settings.setMany({ theme: 'dark' })).toEqual({ applied: ['theme'], rejected: [] });
    expect(changes()).toBe(before);
    expect(row()).toEqual(first);
    // 值变了照常写。
    expect(settings.set('theme', 'light').applied).toBe(true);
    expect(changes()).toBe(before + 1);
    expect(row().value).toBe(JSON.stringify('light'));
    // 默认值换了版本、值没变：版本要跟上，这一行照常写。
    const bumped = createSettingsService(store, { defaultVersion: 'v2' });
    expect(bumped.all().changedDefaults).toContain('theme');
    expect(bumped.set('theme', 'light').applied).toBe(true);
    expect(changes()).toBe(before + 2);
    expect(bumped.all().changedDefaults).not.toContain('theme');
  });

  it('思考程度默认自动，存得下八档，认不出被拒', () => {
    const { settings } = makeService();
    expect(settings.get('feng.thinkingLevel')).toBe('auto');
    expect(settings.set('feng.thinkingLevel', 'xhigh').applied).toBe(true);
    expect(settings.get('feng.thinkingLevel')).toBe('xhigh');
    expect(settings.set('feng.thinkingLevel', '认真').applied).toBe(false);
    expect(settings.get('feng.thinkingLevel')).toBe('xhigh');
  });
});

describe('坏值回退与快照', () => {
  it('坏值退回最近一份可用快照，只报一次并给出坏值与现值', () => {
    const { store, settings } = makeService();
    settings.set('theme', 'dark');
    settings.set('notify.mode', 'always');
    settings.snapshotBestValid();

    store.db
      .prepare('UPDATE settings SET value = ? WHERE key = ?')
      .run(JSON.stringify('暖灰'), 'theme');
    store.db
      .prepare('UPDATE settings SET value = ? WHERE key = ?')
      .run(JSON.stringify('sometimes'), 'notify.mode');

    const restarted = createSettingsService(store);
    const report = restarted.startupReport();
    expect(report).not.toBeNull();
    expect(report?.message).toContain('有 2 项设置没保存');
    expect(report?.items).toHaveLength(2);
    expect(report?.items.find((item) => item.key === 'theme')).toMatchObject({
      badValue: '暖灰',
      value: 'dark',
    });
    expect(restarted.get('theme')).toBe('dark');
    expect(restarted.get('notify.mode')).toBe('always');
  });

  it('没有可用快照就退回出厂默认', () => {
    const { store, settings } = makeService();
    settings.set('theme', 'dark');
    store.db
      .prepare('UPDATE settings SET value = ? WHERE key = ?')
      .run(JSON.stringify('暖灰'), 'theme');

    const restarted = createSettingsService(store);
    expect(restarted.get('theme')).toBe('system');
    expect(restarted.startupReport()?.items[0]?.value).toBe('system');
  });

  it('单项与分组恢复只动目标范围，其它组保持原值', () => {
    const { settings } = makeService();
    settings.setMany({
      theme: 'dark',
      'reading.fontSize': 150,
      'reading.maxWidth': 700,
      'notify.sound': false,
    });

    expect(settings.reset('theme').applied).toBe(true);
    expect(settings.get('theme')).toBe('system');
    expect(settings.get('reading.fontSize')).toBe(150);

    const reset = settings.resetGroup('阅读');
    expect(reset).toContain('reading.maxWidth');
    expect(settings.get('reading.maxWidth')).toBe(600);
    expect(settings.get('notify.sound')).toBe(false);
    expect(settings.resetGroup('不存在的组')).toEqual([]);
  });

  it('恢复全部默认前落整份快照，能从快照一键还原', () => {
    const { settings } = makeService();
    settings.set('theme', 'dark');
    settings.set('notify.sound', false);
    const payload = settings.snapshotBestValid();
    expect(JSON.parse(payload) as Record<string, unknown>).toMatchObject({
      theme: 'dark',
      'notify.sound': false,
    });

    settings.resetAll();
    expect(settings.get('theme')).toBe('system');
    settings.restoreFromSnapshot(payload);
    expect(settings.get('theme')).toBe('dark');
    expect(settings.get('notify.sound')).toBe(false);
  });

  it('快照恢复把写不进去的键和原因回报给调用方', () => {
    const { settings } = makeService();
    const result = settings.restoreFromSnapshot(
      JSON.stringify({ theme: '暖灰', 'reading.fontSize': 150 }),
    );
    expect(result.applied).toContain('reading.fontSize');
    expect(settings.get('reading.fontSize')).toBe(150);
    expect(settings.get('theme')).toBe('system');
    expect(result.skipped).toHaveLength(1);
    expect(result.skipped[0]).toMatchObject({ key: 'theme', code: 'invalid-setting' });
    expect(result.skipped[0]?.message).toBeTruthy();
  });

  it('坏值回退前先把原坏值存进快照，证据不丢', () => {
    const { store, settings } = makeService();
    settings.set('theme', 'dark');
    store.db
      .prepare('UPDATE settings SET value = ? WHERE key = ?')
      .run(JSON.stringify('暖灰'), 'theme');

    const restarted = createSettingsService(store);
    const row = store.db
      .prepare('SELECT payload FROM settings_snapshot ORDER BY id DESC LIMIT 1')
      .get() as { payload: string };
    const snapshot = JSON.parse(row.payload) as Record<string, unknown>;
    expect(snapshot['theme']).toBe('暖灰');
    expect(restarted.get('theme')).toBe('system');
  });
});
