import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { EXTERNAL_PATH_PREFIX } from '@feng/contracts';
import { createSettingsService, openStore, type Store } from '@feng/store';
import { withExternalPaths } from './settings-external-paths';

const migrationsDir = fileURLToPath(new URL('../../../packages/store/migrations', import.meta.url));

describe('withExternalPaths', () => {
  const opened: { store: Store; dir: string }[] = [];
  afterEach(() => {
    for (const item of opened.splice(0)) {
      item.store.close();
      rmSync(item.dir, { recursive: true, force: true });
    }
  });

  function openSettings(programRoot: string, existing: readonly string[]) {
    const dir = mkdtempSync(
      join(tmpdir(), `pa-${process.env['FENG_TEST_RUN_MARKER'] ?? ''}extpath-`),
    );
    const store = openStore(join(dir, 'settings.db'), migrationsDir);
    opened.push({ store, dir });
    const inner = createSettingsService(store);
    const exists = (path: string): boolean =>
      existing.some((item) => item.toLowerCase() === path.toLowerCase());
    return { inner, wrapped: withExternalPaths(inner, { programRoot, exists }) };
  }

  it('写进库的是两段，读出来是这台电脑上的绝对路径', () => {
    const { inner, wrapped } = openSettings('F:\\风', ['F:\\资料\\规则.md']);
    const result = wrapped.setMany({ 'memory.rulesPath': 'F:\\资料\\规则.md' });
    expect(result.applied).toContain('memory.rulesPath');
    expect(String(inner.get('memory.rulesPath')).startsWith(EXTERNAL_PATH_PREFIX)).toBe(true);
    expect(wrapped.get('memory.rulesPath')).toBe('F:\\资料\\规则.md');
    const view = wrapped.all();
    expect(view.values['memory.rulesPath']).toBe('F:\\资料\\规则.md');
    expect(view.externalPaths?.['memory.rulesPath']).toMatchObject({ status: 'ok', moved: false });
  });

  it('换了盘符：同一份库在新盘符下解析到新位置', () => {
    const first = openSettings('F:\\风', []);
    first.wrapped.set('memory.rulesPath', 'F:\\资料\\规则.md');
    const raw = first.inner.get('memory.rulesPath');
    const moved = openSettings('E:\\风', ['E:\\资料\\规则.md']);
    moved.inner.set('memory.rulesPath', raw);
    const view = moved.wrapped.all();
    expect(view.values['memory.rulesPath']).toBe('E:\\资料\\规则.md');
    expect(view.externalPaths?.['memory.rulesPath']).toMatchObject({
      status: 'ok',
      moved: true,
      lastPath: 'F:\\资料\\规则.md',
    });
  });

  it('找不到时不报错，视图里带 missing 和上次的完整路径', () => {
    const { wrapped } = openSettings('F:\\风', []);
    wrapped.set('memory.rulesPath', 'F:\\资料\\规则.md');
    expect(wrapped.all().externalPaths?.['memory.rulesPath']).toMatchObject({
      status: 'missing',
      lastPath: 'F:\\资料\\规则.md',
    });
  });

  it('别的设置项原样进出，其余方法照常转给原服务', () => {
    const { wrapped } = openSettings('F:\\风', []);
    wrapped.set('reading.fontSize', 120);
    expect(wrapped.get('reading.fontSize')).toBe(120);
    expect(wrapped.reset('reading.fontSize').applied).toBe(true);
    wrapped.set('memory.rulesPath', '');
    expect(wrapped.all().externalPaths?.['memory.rulesPath']).toMatchObject({ status: 'ok' });
    expect(wrapped.resetGroup('记忆')).toEqual(expect.any(Array));
    const snapshot = wrapped.snapshotBestValid();
    wrapped.restoreFromSnapshot(snapshot);
    wrapped.clearSession();
    wrapped.resetAll();
    expect(wrapped.startupReport()).toBeNull();
    expect(wrapped.store).toBeDefined();
  });
});
