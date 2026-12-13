import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { ReleaseManifest } from '@feng/contracts';
import { afterEach, describe, expect, it } from 'vitest';
import { PORTABLE_LAYOUT as L } from '../../apps/shell/src/portable-layout';
import { createPortableUpdateService } from '../../apps/shell/src/portable-update';
import { openZip } from '../../apps/shell/src/release-zip';
import { FULL_PACKAGE_DIR, listProgramFiles, writeRelease } from '../../scripts/release-files.mjs';

interface WriteReleaseOptions {
  readonly programDir: string;
  readonly publishDir: string;
  readonly info: { readonly version: string; readonly builtAt: string; readonly commit: string };
  readonly notes: string;
  readonly keep?: number;
  readonly deltaOnly?: boolean;
}

function runWriteRelease(options: WriteReleaseOptions): Promise<ReleaseManifest> {
  return writeRelease(options);
}

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function work(): string {
  const dir = mkdtempSync(join(tmpdir(), 'pa-unit-release-'));
  roots.push(dir);
  return dir;
}

// Node 22.23 的 fs.cpSync 在本机把中文目标目录名写成乱码（程序 → 绋嬪簭），
// 这里用 mkdirSync/copyFileSync 自己递归拷，保证中文目录名原样保留。
function copyTree(from: string, to: string): void {
  mkdirSync(to, { recursive: true });
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    const source = join(from, entry.name);
    const target = join(to, entry.name);
    if (entry.isDirectory()) copyTree(source, target);
    else copyFileSync(source, target);
  }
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
    copyTree(built, join(installed, L.programDir));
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

  it('测试版首次无底版时传 deltaOnly 仍正常出完整包', async () => {
    const dir = work();
    const built = program(join(dir, 'win-unpacked'), '1.0.0', at(1), 'code v1');
    const publish = join(dir, '发布');
    const manifest = await runWriteRelease({
      programDir: built,
      publishDir: publish,
      info: { version: '1.0.0', builtAt: at(1), commit: '' },
      notes: '测试版',
      deltaOnly: true,
    });
    expect(manifest.delta).toBeNull();
    expect(manifest.deltaOnly).toBeUndefined();
    expect(readdirSync(publish).sort()).toEqual(['Feng-1.0.0-win-x64.zip', 'feng-update.json']);
  });

  it('测试版有底版时传 deltaOnly：跳过重压完整包、保留底版完整包并让本机更新程序直接吃差量包换版', async () => {
    const dir = work();
    const built = join(dir, 'win-unpacked');
    const publish = join(dir, '发布');
    program(built, '1.0.0', at(1), 'code v1');
    const baseManifest = await runWriteRelease({
      programDir: built,
      publishDir: publish,
      info: { version: '1.0.0', builtAt: at(1), commit: '' },
      notes: '',
    });
    const baseFullPath = join(publish, baseManifest.full.name);
    const baseFullBytes = readFileSync(baseFullPath);
    const baseFullMtime = statSync(baseFullPath).mtimeMs;

    const installed = join(dir, '风');
    mkdirSync(installed);
    copyTree(built, join(installed, L.programDir));
    writeFileSync(join(installed, L.launcher), 'launcher 1.0.0');

    program(built, '1.1.0', at(2), 'code v2');
    const testManifest = await runWriteRelease({
      programDir: built,
      publishDir: publish,
      info: { version: '1.1.0', builtAt: at(2), commit: '' },
      notes: '测试版',
      deltaOnly: true,
    });

    expect(testManifest.deltaOnly).toBe(true);
    expect(testManifest.full).toEqual(baseManifest.full);
    expect(testManifest.delta).toMatchObject({ from: '1.0.0', fromBuiltAt: at(1) });
    // 不生成新版完整包，只保留底版完整包和本次差量包
    expect(existsSync(join(publish, 'Feng-1.1.0-win-x64.zip'))).toBe(false);
    expect(readdirSync(publish).sort()).toEqual(
      ['Feng-1.0.0-win-x64.zip', 'Feng-1.1.0-from-1.0.0.zip', 'feng-update.json', '历史'].sort(),
    );
    expect(statSync(baseFullPath).mtimeMs).toBe(baseFullMtime);
    expect(readFileSync(baseFullPath).equals(baseFullBytes)).toBe(true);
    // 底版已完整归档进「历史」，历史里的完整包同样完好
    const historyFullPath = join(
      publish,
      '历史',
      '1.0.0-20261101T100000Z',
      'Feng-1.0.0-win-x64.zip',
    );
    expect(existsSync(historyFullPath)).toBe(true);
    expect(readFileSync(historyFullPath).equals(baseFullBytes)).toBe(true);
    expect(await entryNames(join(publish, testManifest.delta?.name ?? ''))).toEqual(
      ['程序/resources/app.asar', '程序/启动器/风.exe', `程序/${L.versionFile}`].sort(),
    );

    // 本机更新程序对着该发布目录无缝吃进差量包并拼出新版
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
      latestBuiltAt: at(2),
    });
    for (const file of testManifest.files) {
      expect(
        readFileSync(join(installed, L.stagedDir, ...file.path.split('/'))).equals(
          readFileSync(join(built, ...file.path.split('/'))),
        ),
      ).toBe(true);
    }
  });

  it('底版完整包从「发布」删掉后出测试版：历史里的底版不顶用，重压完整包且清单的 full 指向新文件', async () => {
    const dir = work();
    const built = join(dir, 'win-unpacked');
    const publish = join(dir, '发布');

    program(built, '1.0.0', at(1), 'code v1');
    const v1 = await runWriteRelease({
      programDir: built,
      publishDir: publish,
      info: { version: '1.0.0', builtAt: at(1), commit: '' },
      notes: '',
    });
    program(built, '1.1.0', at(2), 'code v2');
    const v2 = await runWriteRelease({
      programDir: built,
      publishDir: publish,
      info: { version: '1.1.0', builtAt: at(2), commit: '' },
      notes: '测试 2',
      deltaOnly: true,
    });
    expect(v2.deltaOnly).toBe(true);
    expect(existsSync(join(publish, v1.full.name))).toBe(true);
    expect(existsSync(join(publish, '历史', '1.0.0-20261101T100000Z', v1.full.name))).toBe(true);

    // 发布目录里的底版完整包被删掉，历史里还留着旧清单和旧 zip
    rmSync(join(publish, v1.full.name));
    expect(existsSync(join(publish, v1.full.name))).toBe(false);

    program(built, '1.2.0', at(3), 'code v3');
    const v3 = await runWriteRelease({
      programDir: built,
      publishDir: publish,
      info: { version: '1.2.0', builtAt: at(3), commit: '' },
      notes: '测试 3',
      deltaOnly: true,
    });
    expect(v3.full.name).toBe('Feng-1.2.0-win-x64.zip');
    expect(v3.full.sha256).not.toBe(v1.full.sha256);
    expect(v3.deltaOnly).toBeUndefined();
    expect(v3.delta).toBeNull();
    expect(existsSync(join(publish, v3.full.name))).toBe(true);
    expect(
      createHash('sha256')
        .update(readFileSync(join(publish, v3.full.name)))
        .digest('hex'),
    ).toBe(v3.full.sha256);
  });

  it('连续出多版纯差量测试版再出同版本正式版：差量连续衔接、不挤掉历史底版、正式版不破坏历史完整包', async () => {
    const dir = work();
    const built = join(dir, 'win-unpacked');
    const publish = join(dir, '发布');

    // v1：底版完整包
    program(built, '1.0.0', at(1), 'code v1');
    const v1 = await runWriteRelease({
      programDir: built,
      publishDir: publish,
      info: { version: '1.0.0', builtAt: at(1), commit: '' },
      notes: '',
      keep: 1,
    });
    const v1FullBytes = readFileSync(join(publish, v1.full.name));

    // v2：同版本纯差量测试版
    program(built, '1.0.0', at(2), 'code v2');
    const v2 = await runWriteRelease({
      programDir: built,
      publishDir: publish,
      info: { version: '1.0.0', builtAt: at(2), commit: '' },
      notes: '测试 2',
      keep: 1,
      deltaOnly: true,
    });
    expect(v2.deltaOnly).toBe(true);
    expect(v2.full).toEqual(v1.full);
    expect(readFileSync(join(publish, v1.full.name)).equals(v1FullBytes)).toBe(true);

    // 模拟本机已经升级到 v2
    const installedV2 = join(dir, '风-v2');
    mkdirSync(installedV2);
    copyTree(built, join(installedV2, L.programDir));
    writeFileSync(join(installedV2, L.launcher), 'launcher 1.0.0');

    // v3：再出一次纯差量测试版
    program(built, '1.0.0', at(3), 'code v3');
    const v3 = await runWriteRelease({
      programDir: built,
      publishDir: publish,
      info: { version: '1.0.0', builtAt: at(3), commit: '' },
      notes: '测试 3',
      keep: 1,
      deltaOnly: true,
    });
    expect(v3.deltaOnly).toBe(true);
    expect(v3.full).toEqual(v1.full);
    // 差量包对着底版 v1 出，不对着上一版 v2：中间哪版没装上，照样用得上
    expect(v3.delta).toMatchObject({ from: '1.0.0', fromBuiltAt: at(1) });
    // 纯差量测试版不挤掉「历史」里真正有完整包的 v1
    expect(readdirSync(join(publish, '历史'))).toEqual(['1.0.0-20261101T100000Z']);

    // 本机 v2 能直接吃 v3 差量包升级到 v3
    const update = createPortableUpdateService({
      programRoot: join(installedV2, L.programDir),
      portableRoot: installedV2,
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
      latestVersion: '1.0.0',
      latestBuiltAt: at(3),
    });
    for (const file of v3.files) {
      expect(
        readFileSync(join(installedV2, L.stagedDir, ...file.path.split('/'))).equals(
          readFileSync(join(built, ...file.path.split('/'))),
        ),
      ).toBe(true);
    }

    // 现装的没变文件和底版对不上（例如手动动过 风.exe）：退回用底版完整包加差量包拼出 v3
    const installedOdd = join(dir, '风-改过');
    mkdirSync(installedOdd);
    copyTree(built, join(installedOdd, L.programDir));
    writeFileSync(join(installedOdd, L.programDir, '风.exe'), 'electron 改过');
    writeFileSync(
      join(installedOdd, L.programDir, L.versionFile),
      JSON.stringify({ product: '风', version: '1.0.0', builtAt: at(2), commit: '', dirty: false }),
    );
    writeFileSync(join(installedOdd, L.launcher), 'launcher 1.0.0');
    const updateOdd = createPortableUpdateService({
      programRoot: join(installedOdd, L.programDir),
      portableRoot: installedOdd,
      packaged: true,
      fallbackVersion: '0.0.0',
      source: () => publish,
      mode: () => 'auto',
      tempRoot: join(dir, '临时'),
      argv: ['风.exe'],
      log: () => undefined,
      spawnImpl: (() => ({ unref: () => undefined })) as never,
    });
    expect(await updateOdd.check(false)).toMatchObject({ phase: 'staged', latestBuiltAt: at(3) });
    for (const file of v3.files) {
      expect(
        readFileSync(join(installedOdd, L.stagedDir, ...file.path.split('/'))).equals(
          readFileSync(join(built, ...file.path.split('/'))),
        ),
      ).toBe(true);
    }
    expect(existsSync(join(installedOdd, `${L.stagedDir}.底版`))).toBe(false);

    // v4：同版本号出正式版（完整打包），生成新完整包且不覆盖历史里硬链接的 v1 完整包
    program(built, '1.0.0', at(4), 'code v4 release');
    const v4 = await runWriteRelease({
      programDir: built,
      publishDir: publish,
      info: { version: '1.0.0', builtAt: at(4), commit: '' },
      notes: '正式版',
      keep: 1,
      deltaOnly: false,
    });
    expect(v4.deltaOnly).toBeUndefined();
    expect(v4.full.sha256).not.toBe(v1.full.sha256);
    expect(v4.delta).toMatchObject({ from: '1.0.0', fromBuiltAt: at(3) });
    expect(
      readFileSync(join(publish, '历史', '1.0.0-20261101T100000Z', v1.full.name)).equals(
        v1FullBytes,
      ),
    ).toBe(true);
  });
});
