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
    const first = openSettings('F:\\风', ['F:\\资料\\规则.md']);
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

  it('路径找不到时当场拒掉，说找不到这个路径（不存在或没有访问权限）', () => {
    const { inner, wrapped } = openSettings('F:\\风', []);
    const result = wrapped.set('memory.rulesPath', 'F:\\资料\\规则.md');
    expect(result).toMatchObject({ applied: false, code: 'invalid-setting' });
    expect(result.message).toContain('找不到这个路径（不存在或没有访问权限）');
    expect(inner.get('memory.rulesPath')).toBe('');
    const many = wrapped.setMany({ 'memory.rulesPath': 'F:\\资料\\规则.md' });
    expect(many.applied).toEqual([]);
    expect(many.rejected[0]).toMatchObject({ code: 'invalid-setting' });
    expect(String(many.rejected[0]?.message)).toContain('找不到这个路径（不存在或没有访问权限）');
    expect(inner.get('memory.rulesPath')).toBe('');
  });

  it('exists 返回 false 时提示没有访问权限，不再说成目录', () => {
    const { wrapped } = openSettings('F:\\风', []);
    const result = wrapped.set('memory.rulesPath', 'F:\\资料\\规则.md');
    expect(result.applied).toBe(false);
    const message = String(result.message);
    expect(message).toContain('没有访问权限');
    expect(message).toContain('F:\\资料\\规则.md');
    expect(message).not.toContain('目录不存在');
  });

  it('目录在的时候照常保存', () => {
    const { inner, wrapped } = openSettings('F:\\风', ['F:\\资料']);
    expect(wrapped.set('memory.rulesPath', 'F:\\资料').applied).toBe(true);
    expect(String(inner.get('memory.rulesPath')).startsWith(EXTERNAL_PATH_PREFIX)).toBe(true);
  });

  it('快照恢复给的跳过参数：目录不存在也写得进', () => {
    const { inner, wrapped } = openSettings('F:\\风', []);
    const result = wrapped.set('memory.rulesPath', 'F:\\资料\\规则.md', 'local', {
      skipExistsCheck: true,
    });
    expect(result.applied).toBe(true);
    expect(String(inner.get('memory.rulesPath')).startsWith(EXTERNAL_PATH_PREFIX)).toBe(true);
    expect(wrapped.all().externalPaths?.['memory.rulesPath']).toMatchObject({ status: 'missing' });
    const many = wrapped.setMany(
      { 'memory.rulesPath': 'F:\\别处\\规则.md' },
      { skipExistsCheck: true },
    );
    expect(many.applied).toContain('memory.rulesPath');
  });

  it('找不到时不报错，视图里带 missing 和上次的完整路径', () => {
    const dirs: string[] = ['F:\\资料\\规则.md'];
    const { wrapped } = openSettings('F:\\风', dirs);
    expect(wrapped.set('memory.rulesPath', 'F:\\资料\\规则.md').applied).toBe(true);
    dirs.length = 0;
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
