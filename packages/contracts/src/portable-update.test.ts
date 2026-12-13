import { describe, expect, it } from 'vitest';
import {
  comparePortableVersions,
  EMPTY_PORTABLE_UPDATE_STATE,
  isNewerBuild,
  isPortableUpdateState,
  isSafeUpdatePath,
  parseBuildInfo,
  parseReleaseManifest,
} from './portable-update';

const SHA = 'a'.repeat(64);
const manifest = () => ({
  product: '风',
  version: '1.2.0',
  builtAt: '2026-11-29T10:00:00.000Z',
  commit: 'abc1234',
  executable: '风.exe',
  files: [
    { path: '风.exe', sha256: SHA, size: 10 },
    { path: 'resources/app.asar', sha256: 'b'.repeat(64), size: 20 },
  ],
  full: { name: 'Feng-1.2.0-win-x64.zip', size: 100, sha256: 'c'.repeat(64) },
  delta: {
    name: 'Feng-1.2.0-from-1.1.0.zip',
    size: 30,
    sha256: 'd'.repeat(64),
    from: '1.1.0',
    fromBuiltAt: '2026-11-28T10:00:00.000Z',
  },
  notes: '修了几处',
});

describe('便携更新契约', () => {
  it('版本按数字段比较，正式版高于预发布版', () => {
    expect(comparePortableVersions('0.10.0', '0.9.9')).toBeGreaterThan(0);
    expect(comparePortableVersions('1.0.0', '1.0.0-beta')).toBeGreaterThan(0);
    expect(comparePortableVersions('1.0.0', '1.0.0')).toBe(0);
  });

  it('预发布号按段比：纯数字段按数值、数字段小于文本段、段多的大', () => {
    expect(comparePortableVersions('1.0.0-beta.10', '1.0.0-beta.2')).toBe(1);
    expect(comparePortableVersions('1.0.0-rc.10', '1.0.0-rc.2')).toBe(1);
    expect(comparePortableVersions('1.0.0-alpha', '1.0.0-alpha.1')).toBe(-1);
    expect(comparePortableVersions('1.0.0-beta.2', '1.0.0-beta.11')).toBe(-1);
  });

  it('同版本号再比打包时间：开发者本机每打一次包都认得出新的', () => {
    const now = { version: '1.0.0', builtAt: '2026-11-29T10:00:00.000Z' };
    expect(isNewerBuild({ version: '1.0.1', builtAt: '2020-01-01T00:00:00Z' }, now)).toBe(true);
    expect(isNewerBuild({ version: '1.0.0', builtAt: '2026-11-29T11:00:00.000Z' }, now)).toBe(true);
    expect(isNewerBuild({ version: '1.0.0', builtAt: '2026-11-29T10:00:00.000Z' }, now)).toBe(
      false,
    );
    expect(isNewerBuild({ version: '0.9.0', builtAt: '2027-01-01T00:00:00Z' }, now)).toBe(false);
    expect(
      isNewerBuild({ version: '1.0.0', builtAt: '2027-01-01T00:00:00Z' }, { ...now, builtAt: '' }),
    ).toBe(false);
  });

  it('拒绝绝对路径、穿越、链接保留字符和数据目录', () => {
    for (const path of [
      '/风.exe',
      'C:/风.exe',
      '../风.exe',
      'a/../../b',
      '数据/a',
      'a\\b',
      'a:b',
    ]) {
      expect(isSafeUpdatePath(path), path).toBe(false);
    }
    expect(isSafeUpdatePath('resources/app.asar')).toBe(true);
  });

  it('按 Windows 规范化后的名字挡住数据、更新、暂存目录、设备名和控制字符', () => {
    for (const path of [
      '数据./x',
      '数据./缓存/x',
      '数据 /x',
      '.数据-打包时挪开/x',
      '数据-打包时挪开/x',
      '更新/x',
      '更新./x',
      'x/y.',
      'x/y ',
      'CON',
      'con.txt',
      'NUL.log',
      'a/COM1/b',
      'LPT9.txt',
      'COM¹.log',
      'CON .txt',
      'CLOCK$.x',
      'a/conin$/x',
      '风\u0001.exe',
      '风\u007f.exe',
    ]) {
      expect(isSafeUpdatePath(path), path).toBe(false);
    }
    expect(isSafeUpdatePath('resources/app.asar')).toBe(true);
    expect(isSafeUpdatePath('风.exe')).toBe(true);
    expect(isSafeUpdatePath('启动器/风.exe')).toBe(true);
  });

  it('发布清单齐全才收，差量包可以没有', () => {
    expect(parseReleaseManifest(manifest())).toMatchObject({
      version: '1.2.0',
      delta: { from: '1.1.0' },
    });
    expect(parseReleaseManifest({ ...manifest(), delta: null })?.delta).toBeNull();
    expect(parseReleaseManifest({ ...manifest(), delta: undefined })?.delta).toBeNull();
  });

  it('测试版纯差量清单沿用底版完整包元数据时通过校验，缺少差量包或字段类型不对就拒绝', () => {
    const deltaOnlyManifest = parseReleaseManifest({ ...manifest(), deltaOnly: true });
    expect(deltaOnlyManifest).toMatchObject({
      version: '1.2.0',
      deltaOnly: true,
      full: { name: 'Feng-1.2.0-win-x64.zip' },
      delta: { from: '1.1.0' },
    });
    expect(parseReleaseManifest({ ...manifest(), deltaOnly: false })?.deltaOnly).toBeUndefined();
    expect(parseReleaseManifest({ ...manifest(), deltaOnly: true, delta: null })).toBeNull();
    expect(parseReleaseManifest({ ...manifest(), deltaOnly: true, delta: undefined })).toBeNull();
    expect(parseReleaseManifest({ ...manifest(), deltaOnly: 'yes' })).toBeNull();
    expect(parseReleaseManifest({ ...manifest(), deltaOnly: 1 })).toBeNull();
  });

  it('清单里坏一处就整份不收', () => {
    const bad: Record<string, unknown>[] = [
      { product: 'x' },
      { version: '1.2' },
      { builtAt: '2026-11-29 10:00' },
      { commit: 'not a commit' },
      { executable: '不在清单里.exe' },
      { files: [] },
      {
        files: [
          { path: '风.exe', sha256: SHA, size: 1 },
          { path: '风.EXE', sha256: SHA, size: 1 },
        ],
      },
      { files: [{ path: '../风.exe', sha256: SHA, size: 1 }] },
      { files: [{ path: '数据/我的/x', sha256: SHA, size: 1 }] },
      { full: { name: '../x.zip', size: 1, sha256: SHA } },
      { full: { name: 'a.zip', size: 0, sha256: SHA } },
      { full: { name: 'a.zip', size: 1, sha256: 'z' } },
      { full: undefined },
      {
        delta: {
          name: 'Feng-1.2.0-win-x64.zip',
          size: 1,
          sha256: SHA,
          from: '1.1.0',
          fromBuiltAt: '2026-11-28T10:00:00Z',
        },
      },
      {
        delta: {
          name: 'd.zip',
          size: 1,
          sha256: SHA,
          from: 'x',
          fromBuiltAt: '2026-11-28T10:00:00Z',
        },
      },
      { notes: 'x'.repeat(4001) },
    ];
    for (const patch of bad) {
      expect(
        parseReleaseManifest({ ...manifest(), ...patch }),
        JSON.stringify(patch).slice(0, 80),
      ).toBeNull();
    }
    expect(parseReleaseManifest(null)).toBeNull();
  });

  it('版本文件要带产品、版本、打包时间、提交和有没有未提交改动', () => {
    const info = {
      product: '风',
      version: '1.0.0',
      builtAt: '2026-11-29T10:00:00Z',
      commit: '',
      dirty: true,
    };
    expect(parseBuildInfo(info)).toEqual(info);
    expect(parseBuildInfo({ ...info, dirty: 'no' })).toBeNull();
    expect(parseBuildInfo({ ...info, product: 'x' })).toBeNull();
    expect(parseBuildInfo('x')).toBeNull();
  });

  it('界面状态的形状对得上', () => {
    expect(isPortableUpdateState(EMPTY_PORTABLE_UPDATE_STATE)).toBe(true);
    expect(isPortableUpdateState({ ...EMPTY_PORTABLE_UPDATE_STATE, phase: 'ready' })).toBe(false);
    expect(isPortableUpdateState({ ...EMPTY_PORTABLE_UPDATE_STATE, canUpdate: 'yes' })).toBe(false);
  });
});
