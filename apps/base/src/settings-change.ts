import type { SettingsService } from '@feng/store';
import type { SettingsView } from '@feng/contracts';

export type SettingsChangeListener = (view: SettingsView, requestId?: string | null) => void;

/** 包一层设置服务，让所有改设置的人口都回到同一份 SettingsView 通知。 */
export function createSettingsChangeNotifier(
  settings: SettingsService,
  listener: SettingsChangeListener,
): SettingsService {
  const notify = (requestId?: string | null): void => listener(settings.all(), requestId);
  return {
    store: settings.store,
    all: () => settings.all(),
    get: (key: string) => settings.get(key),
    set(key: string, value: unknown, source?: 'local' | 'session') {
      const result = settings.set(key, value, source);
      if (result.applied) {
        notify();
      }
      return result;
    },
    setMany(values: Readonly<Record<string, unknown>>, requestId?: string | null) {
      const result = settings.setMany(values);
      if (result.applied.length > 0) {
        notify(requestId);
      }
      return result;
    },
    clearSession() {
      settings.clearSession();
      notify();
    },
    snapshotBestValid: () => settings.snapshotBestValid(),
    restoreFromSnapshot(payload: string) {
      const result = settings.restoreFromSnapshot(payload);
      notify();
      return result;
    },
    reset(key: string) {
      const result = settings.reset(key);
      if (result.applied) {
        notify();
      }
      return result;
    },
    resetGroup(group: string) {
      const keys = settings.resetGroup(group);
      if (keys.length > 0) {
        notify();
      }
      return keys;
    },
    resetAll() {
      settings.resetAll();
      notify();
    },
    startupReport: () => settings.startupReport(),
  };
}
