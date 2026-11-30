import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { PORTABLE_LAYOUT as L } from '../../apps/shell/src/portable-layout';
import { createPortableUpdateService } from '../../apps/shell/src/portable-update';
import { openZip } from '../../apps/shell/src/release-zip';
import { FULL_PACKAGE_DIR, listProgramFiles, writeRelease } from '../../scripts/release-files.mjs';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function work(): string {
  const dir = mkdtempSync(join(tmpdir(), 'pa-unit-release-'));
  roots.push(dir);
  return dir;
}

function program(dir: string, version: string, builtAt: string, code: string): string {
  const files: Record<string, string> = {
    '风.exe': 'electron',
    'resources/app.asar': code,
    '启动器/风.exe': `launcher ${version}`,
    [L.versionFile]: JSON.stringify({ product: '风', version, builtAt, commit: '', dirty: false }),
  };
  rmSync(dir, { recursive: true, force: true });
  for (const [path, data] of Object.entries(files)) {
    const target = join(dir, ...path.split('/'));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, data);
  }
  return dir;
}

const at = (day: number) => `2026-11-${String(day).padStart(2, '0')}T10:00:00.000Z`;

async function entryNames(zipPath: string): Promise<string[]> {
  const zip = await openZip(zipPath);
  try {
    return zip.entries.map((entry) => entry.name).sort();
  } finally {
    await zip.close();
  }
}

describe('出发布', () => {
  it('第一版只有完整包：「风」文件夹里是根目录启动器和整个「程序」', async () => {
    const dir = work();
    const built = program(join(dir, 'win-unpacked'), '1.0.0', at(1), 'code v1');
    const publish = join(dir, '发布');
    const manifest = await writeRelease({
      programDir: built,
      publishDir: publish,
      info: { version: '1.0.0', builtAt: at(1), commit: '' },
      notes: '',
    });
    expect(manifest.delta).toBeNull();
    expect(readdirSync(publish).sort()).toEqual(['Feng-1.0.0-win-x64.zip', 'feng-update.json']);
    expect(await entryNames(join(publish, manifest.full.name))).toEqual(
      [
        `${FULL_PACKAGE_DIR}/风.exe`,
        `${FULL_PACKAGE_DIR}/程序/resources/app.asar`,
        `${FULL_PACKAGE_DIR}/程序/启动器/风.exe`,
        `${FULL_PACKAGE_DIR}/程序/风.exe`,
        `${FULL_PACKAGE_DIR}/程序/${L.versionFile}`,
      ].sort(),
    );
  });

  it('下一版：差量包只装变了的；上一版挪进「历史」，它的差量包删掉', async () => {
    const dir = work();
    const built = join(dir, 'win-unpacked');
    const publish = join(dir, '发布');
    program(built, '1.0.0', at(1), 'code v1');
    await writeRelease({
      programDir: built,
      publishDir: publish,
      info: { version: '1.0.0', builtAt: at(1), commit: '' },
      notes: '',
    });
    program(built, '1.1.0', at(2), 'code v2');
    await writeRelease({
      programDir: built,
      publishDir: publish,
      info: { version: '1.1.0', builtAt: at(2), commit: '' },
      notes: '',
    });
    program(built, '1.2.0', at(3), 'code v3');
    const manifest = await writeRelease({
      programDir: built,
      publishDir: publish,
      info: { version: '1.2.0', builtAt: at(3), commit: '' },
      notes: '修了几处',
    });
    expect(manifest.delta).toMatchObject({ from: '1.1.0', fromBuiltAt: at(2) });
    expect(await entryNames(join(publish, manifest.delta?.name ?? ''))).toEqual(
      ['程序/resources/app.asar', '程序/启动器/风.exe', `程序/${L.versionFile}`].sort(),
    );
    expect(readdirSync(publish).sort()).toEqual(
      ['Feng-1.2.0-from-1.1.0.zip', 'Feng-1.2.0-win-x64.zip', 'feng-update.json', '历史'].sort(),
    );
    expect(readdirSync(join(publish, '历史')).sort()).toEqual([
      '1.0.0-20261101T100000Z',
      '1.1.0-20261102T100000Z',
    ]);
    expect(readdirSync(join(publish, '历史', '1.1.0-20261102T100000Z')).sort()).toEqual([
      'Feng-1.1.0-win-x64.zip',
      'feng-update.json',
    ]);
  });

  it('「历史」只留最近几版', async () => {
    const dir = work();
    const built = join(dir, 'win-unpacked');
    const publish = join(dir, '发布');
    for (let day = 1; day <= 4; day += 1) {
      program(built, `1.${day}.0`, at(day), `code ${day}`);
      await writeRelease({
        programDir: built,
        publishDir: publish,
        info: { version: `1.${day}.0`, builtAt: at(day), commit: '' },
        notes: '',
        keep: 2,
      });
    }
    expect(readdirSync(join(publish, '历史')).sort()).toEqual([
      '1.2.0-20261102T100000Z',
      '1.3.0-20261103T100000Z',
    ]);
  });

  it('同一个版本号又打一次：照样出得来，差量包按打包时间认底版', async () => {
    const dir = work();
    const built = join(dir, 'win-unpacked');
    const publish = join(dir, '发布');
    program(built, '1.0.0', at(1), 'code v1');
    await writeRelease({
      programDir: built,
      publishDir: publish,
      info: { version: '1.0.0', builtAt: at(1), commit: '' },
      notes: '',
    });
    program(built, '1.0.0', at(2), 'code v1 again');
    const manifest = await writeRelease({
      programDir: built,
      publishDir: publish,
      info: { version: '1.0.0', builtAt: at(2), commit: '' },
      notes: '',
    });
    expect(manifest.delta).toMatchObject({ from: '1.0.0', fromBuiltAt: at(1) });
    expect(
      existsSync(join(publish, '历史', '1.0.0-20261101T100000Z', 'Feng-1.0.0-win-x64.zip')),
    ).toBe(true);
    expect(existsSync(join(publish, 'Feng-1.0.0-win-x64.zip'))).toBe(true);
  });

  it('「程序」里混进「数据」就不出', async () => {
    const dir = work();
    const built = program(join(dir, 'win-unpacked'), '1.0.0', at(1), 'code v1');
    mkdirSync(join(built, '数据'));
    writeFileSync(join(built, '数据', 'x.txt'), 'x');
    await expect(listProgramFiles(built)).rejects.toThrow('不该进包');
  });

  it('从头到尾：出两版，装着旧版的风对着发布文件夹只装差量包，拼出来和新版一模一样', async () => {
    const dir = work();
    const built = join(dir, 'win-unpacked');
    const publish = join(dir, '发布');
    program(built, '1.0.0', at(1), 'code v1');
    await writeRelease({
      programDir: built,
      publishDir: publish,
      info: { version: '1.0.0', builtAt: at(1), commit: '' },
      notes: '',
    });
    const installed = join(dir, '风');
    mkdirSync(installed);
    cpSync(built, join(installed, L.programDir), { recursive: true });
    writeFileSync(join(installed, L.launcher), 'launcher 1.0.0');
    program(built, '1.1.0', at(2), 'code v2');
    const manifest = await writeRelease({
      programDir: built,
      publishDir: publish,
      info: { version: '1.1.0', builtAt: at(2), commit: '' },
      notes: '',
    });
    const update = createPortableUpdateService({
      programRoot: join(installed, L.programDir),
      portableRoot: installed,
      packaged: true,
      fallbackVersion: '0.0.0',
      source: () => publish,
      mode: () => 'auto',
      tempRoot: join(dir, '临时'),
      argv: ['风.exe'],
      log: () => undefined,
      spawnImpl: (() => ({ unref: () => undefined })) as never,
    });
    expect(await update.check(false)).toMatchObject({
      phase: 'staged',
      delta: true,
      latestVersion: '1.1.0',
    });
    for (const file of manifest.files) {
      expect(
        readFileSync(join(installed, L.stagedDir, ...file.path.split('/'))).equals(
          readFileSync(join(built, ...file.path.split('/'))),
        ),
      ).toBe(true);
    }
  });
});
