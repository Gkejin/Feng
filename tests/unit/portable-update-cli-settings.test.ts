import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ReleaseManifest } from '@feng/contracts';
import { PORTABLE_LAYOUT as L } from '../../apps/shell/src/portable-layout';
import {
  createPortableUpdateService,
  type PortableUpdateDeps,
} from '../../apps/shell/src/portable-update';
import { writeZip } from '../../scripts/release-zip.mjs';

const roots: string[] = [];
const savedDataDir = process.env['FENG_DATA_DIR'];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  if (savedDataDir === undefined) delete process.env['FENG_DATA_DIR'];
  else process.env['FENG_DATA_DIR'] = savedDataDir;
});

const sha = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
/** 12-10 21:18 装的旧版，12-11 00:59 打了新版：同一版本号，按打包时间判新。 */
const OLD_AT = '2026-12-10T21:18:00.000Z';
const NEW_AT = '2026-12-11T00:59:00.000Z';
const VERSION = '0.1.7';
const OLD_FILES: Record<string, string> = {
  [L.mainExe]: 'old wind',
  'resources/app.asar': 'old code',
  [L.versionFile]: JSON.stringify({
    product: '风',
    version: VERSION,
    builtAt: OLD_AT,
    commit: '',
    dirty: false,
  }),
  [L.bundledLauncher]: 'old launcher',
};
const NEW_FILES: Record<string, string> = {
  ...OLD_FILES,
  'resources/app.asar': 'new code',
  [L.versionFile]: JSON.stringify({
    product: '风',
    version: VERSION,
    builtAt: NEW_AT,
    commit: '',
    dirty: false,
  }),
};

function tree(dir: string, files: Record<string, string>): void {
  for (const [path, data] of Object.entries(files)) {
    const target = join(dir, ...path.split('/'));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, data);
  }
}

/** 本机发布目录：清单和完整包都在里面，报的是 12-11 00:59 那一版。 */
async function publish(dir: string): Promise<void> {
  mkdirSync(dir, { recursive: true });
  const source = mkdtempSync(join(tmpdir(), 'pa-unit-cli-src-'));
  roots.push(source);
  tree(join(source, L.programDir), NEW_FILES);
  writeFileSync(join(source, L.launcher), 'new launcher');
  const fullName = `Feng-${VERSION}-win-x64.zip`;
  await writeZip(join(dir, fullName), [
    { name: `风/${L.launcher}`, path: join(source, L.launcher) },
    ...Object.keys(NEW_FILES).map((path) => ({
      name: `风/${L.programDir}/${path}`,
      path: join(source, L.programDir, ...path.split('/')),
    })),
  ]);
  const info = (name: string) => {
    const data = readFileSync(join(dir, name));
    return { name, size: data.length, sha256: sha(data) };
  };
  const manifest: ReleaseManifest = {
    product: '风',
    version: VERSION,
    builtAt: NEW_AT,
    commit: '',
    executable: L.mainExe,
    files: Object.entries(NEW_FILES).map(([path, data]) => ({
      path,
      sha256: sha(data),
      size: Buffer.byteLength(data),
    })),
    full: info(fullName),
    delta: null,
    notes: '',
  };
  writeFileSync(join(dir, 'feng-update.json'), JSON.stringify(manifest));
}

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'pa-unit-cli-'));
  roots.push(root);
  process.env['FENG_DATA_DIR'] = join(root, L.dataDir);
  tree(join(root, L.programDir), OLD_FILES);
  writeFileSync(join(root, L.launcher), 'old launcher');
  return { root, publishDir: join(root, '发布') };
}

function service(root: string, extra: Partial<PortableUpdateDeps> = {}) {
  return createPortableUpdateService({
    programRoot: join(root, L.programDir),
    portableRoot: root,
    packaged: true,
    fallbackVersion: VERSION,
    source: () => '',
    mode: () => 'auto',
    tempRoot: join(root, '临时'),
    argv: ['风.exe'],
    log: () => undefined,
    spawnImpl: (() => ({ unref: () => undefined })) as never,
    ...extra,
  });
}

describe('命令行更新等设置里的更新来源', () => {
  it('设置晚到、来源从空变成发布目录时，命令行那次 check(true) 按目录查出新版并备好', async () => {
    const { root, publishDir } = setup();
    await publish(publishDir);
    // 握手刚到、设置没来：来源取到的是空串，先查会按 GitHub 查成「已经是最新版」。
    let source = '';
    let ready = false;
    const update = service(root, { source: () => source, settingsReady: () => ready });
    expect(await update.check(true)).toMatchObject({
      phase: 'idle',
      message: '设置还没到，等设置到了再查新版',
    });
    // 设置到了：source 是本机发布目录，命令行更新重跑同一条 check(true)。
    source = publishDir;
    ready = true;
    const checked = await update.check(true);
    expect(checked).toMatchObject({
      phase: 'staged',
      latestVersion: VERSION,
      latestBuiltAt: NEW_AT,
    });
    // 看得见的结果：新版已备好、就绪标记写着新打包时间，而不是「已经是最新版」。
    const stageRoot = join(root, L.stagedDir);
    expect(readFileSync(join(stageRoot, 'resources', 'app.asar'), 'utf8')).toBe('new code');
    expect(JSON.parse(readFileSync(join(stageRoot, L.readyMarker), 'utf8'))).toMatchObject({
      version: VERSION,
      builtAt: NEW_AT,
    });
  });
});
