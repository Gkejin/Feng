import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openStore, type Store } from '../../../packages/store/src/db';
import { createSettingsService, type SettingsService } from '../../../packages/store/src/settings';
import { createSettingsChangeNotifier, type SettingsChangeListener } from './settings-change';

const migrationsDir = fileURLToPath(
  new URL('../../../packages/store/migrations/', import.meta.url),
);
const temporaryDirs: string[] = [];
const temporaryStores: Store[] = [];

function makeSettings(): SettingsService {
  const dir = mkdtempSync(join(tmpdir(), 'settings-change-'));
  temporaryDirs.push(dir);
  const store = openStore(join(dir, 'settings.db'), migrationsDir);
  temporaryStores.push(store);
  return createSettingsService(store);
}

type NotifierService = SettingsService & {
  setMany(
    values: Readonly<Record<string, unknown>>,
    requestId?: string | null,
  ): ReturnType<SettingsService['setMany']>;
};

function wrapped(settings: SettingsService): {
  service: NotifierService;
  listener: ReturnType<typeof vi.fn<SettingsChangeListener>>;
} {
  const listener = vi.fn<SettingsChangeListener>();
  const service = createSettingsChangeNotifier(settings, listener) as NotifierService;
  return { service, listener };
}

afterEach(() => {
  for (const store of temporaryStores.splice(0)) {
    store.close();
  }
  for (const dir of temporaryDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('设置变更通知器', () => {
  it('set 应用后通知一次，通知内容是最新的 SettingsView', () => {
    const { service, listener } = wrapped(makeSettings());
    expect(listener).not.toHaveBeenCalled();
    const result = service.set('theme', 'dark');
    expect(result.applied).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener.mock.calls[0]?.[0].values['theme']).toBe('dark');
  });

  it('set 被拒（非法值）不通知', () => {
    const { service, listener } = wrapped(makeSettings());
    const result = service.set('theme', '暖灰');
    expect(result.applied).toBe(false);
    expect(listener).not.toHaveBeenCalled();
  });

  it('会话级覆盖 set 也通知', () => {
    const { service, listener } = wrapped(makeSettings());
    service.set('theme', 'dark', 'session');
    expect(listener).toHaveBeenCalledTimes(1);
    expect(service.get('theme')).toBe('dark');
  });

  it('setMany 只要有一条应用就通知一次', () => {
    const { service, listener } = wrapped(makeSettings());
    const result = service.setMany({ theme: 'dark', 'notify.sound': false });
    expect(result.applied).toEqual(['theme', 'notify.sound']);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('setMany 全部被拒不通知', () => {
    const { service, listener } = wrapped(makeSettings());
    const result = service.setMany({ theme: '暖灰', 'reading.fontSize': 201 });
    expect(result.applied).toEqual([]);
    expect(listener).not.toHaveBeenCalled();
  });

  it('notify 带 requestId 时 listener 收到同一个', () => {
    const { service, listener } = wrapped(makeSettings());
    service.setMany({ theme: 'dark' }, 'req-1');
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener.mock.calls[0]?.[1]).toBe('req-1');
  });

  it('clearSession 总会通知', () => {
    const { service, listener } = wrapped(makeSettings());
    service.set('theme', 'dark', 'session');
    listener.mockClear();
    service.clearSession();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(service.get('theme')).toBe('system');
  });

  it('reset 应用后通知', () => {
    const { service, listener } = wrapped(makeSettings());
    service.set('theme', 'dark');
    listener.mockClear();
    const result = service.reset('theme');
    expect(result.applied).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(service.get('theme')).toBe('system');
  });

  it('reset 不认识的键不通知', () => {
    const { service, listener } = wrapped(makeSettings());
    const result = service.reset('nope');
    expect(result.applied).toBe(false);
    expect(listener).not.toHaveBeenCalled();
  });

  it('resetGroup 清掉一组时通知，空组不通知', () => {
    const { service, listener } = wrapped(makeSettings());
    service.set('theme', 'dark');
    listener.mockClear();
    const keys = service.resetGroup('外观');
    expect(keys.length).toBeGreaterThan(0);
    expect(listener).toHaveBeenCalledTimes(1);

    const empty = service.resetGroup('不存在的组');
    expect(empty).toEqual([]);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('resetAll 会通知', () => {
    const { service, listener } = wrapped(makeSettings());
    service.set('theme', 'dark');
    listener.mockClear();
    service.resetAll();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('restoreFromSnapshot 会通知', () => {
    const { service, listener } = wrapped(makeSettings());
    service.set('theme', 'dark');
    const payload = service.snapshotBestValid();
    listener.mockClear();
    service.restoreFromSnapshot(payload);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(service.get('theme')).toBe('dark');
  });

  it('只读与存量操作不通知：all / get / snapshotBestValid / startupReport', () => {
    const { service, listener } = wrapped(makeSettings());
    service.all();
    service.get('theme');
    service.snapshotBestValid();
    service.startupReport();
    expect(listener).not.toHaveBeenCalled();
  });

  it('原样透传底层服务的每个方法', () => {
    const settings = makeSettings();
    const proxy = vi.spyOn(settings, 'all');
    const { service } = wrapped(settings);

    service.set('theme', 'dark');
    expect(service.store).toBe(settings.store);
    expect(service.get('theme')).toBe('dark');
    // notifier 里 notify 转发的是同一次 all() 视图；读操作不额外调 all。
    expect(proxy).toHaveBeenCalledTimes(1);
  });

  it('底层设置视图变化（会话层）经 notifier 通知的是同一视角', () => {
    const { service, listener } = wrapped(makeSettings());
    service.set('notify.sound', false, 'session');
    const view = listener.mock.calls.at(-1)?.[0];
    expect(view?.values['notify.sound']).toBe(false);
    expect(view?.origins['notify.sound']).toBe('session');
  });
});
