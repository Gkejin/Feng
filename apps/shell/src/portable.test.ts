import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { PortableOpenKind } from '@feng/contracts';
import {
  PORTABLE_RECORD_FILE,
  assessOpen,
  describeWriteError,
  nextPortableRecord,
  parsePortableRecord,
  probeDataDirs,
  readPortableRecord,
  writePortableRecord,
  type PortableRecord,
  type ProbeFs,
} from './portable';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), `pa-${process.env['FENG_TEST_RUN_MARKER'] ?? ''}`));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const PROBE_DIR_NAMES = ['应用', '日志', '崩溃转储', '设置', '插件数据'];

interface FakeFsOptions {
  /** 建到这个目录时抛错。 */
  readonly mkdirErrorAt?: { readonly path: string; readonly error: Error };
  readonly writeError?: Error;
  readonly readText?: string;
}

function createFakeFs(options: FakeFsOptions = {}): { fs: ProbeFs; unlinked: string[] } {
  const unlinked: string[] = [];
  const fs: ProbeFs = {
    mkdirSync(path) {
      if (options.mkdirErrorAt?.path === path) {
        throw options.mkdirErrorAt.error;
      }
      return undefined;
    },
    writeFileSync() {
      if (options.writeError !== undefined) {
        throw options.writeError;
      }
    },
    readFileSync() {
      return options.readText ?? '';
    },
    unlinkSync(path) {
      unlinked.push(path);
    },
  };
  return { fs, unlinked };
}

describe('probeDataDirs', () => {
  it('真目录里五个子目录都建好，探测文件不留下', () => {
    const root = makeTempDir();
    const dirs = PROBE_DIR_NAMES.map((name) => join(root, name));

    expect(probeDataDirs(root, dirs)).toEqual({ ok: true });

    for (const dir of dirs) {
      expect(existsSync(dir)).toBe(true);
    }
    expect(readdirSync(root).filter((name) => name.startsWith('.写入探测-'))).toEqual([]);
  });

  it('目录建不出来时说明是哪个目录、为什么', () => {
    const dirs = PROBE_DIR_NAMES.map((name) => join('E:\\数据', name));
    const { fs } = createFakeFs({
      mkdirErrorAt: {
        path: dirs[1]!,
        error: Object.assign(new Error('只读'), { code: 'EROFS' }),
      },
    });

    expect(probeDataDirs('E:\\数据', dirs, fs, 100)).toEqual({
      ok: false,
      path: dirs[1],
      reason: '这块盘是只读的',
    });
  });

  it('写探测文件时盘满了，报在数据根目录上', () => {
    const { fs } = createFakeFs({ writeError: Object.assign(new Error('满'), { code: 'ENOSPC' }) });

    expect(probeDataDirs('E:\\数据', [], fs, 100)).toEqual({
      ok: false,
      path: 'E:\\数据',
      reason: '盘满了',
    });
  });

  it('写进去的内容读回来对不上也算写不进去', () => {
    const { fs } = createFakeFs({ readText: '别的内容' });

    expect(probeDataDirs('E:\\数据', [], fs, 100)).toEqual({
      ok: false,
      path: 'E:\\数据',
      reason: '写进去的内容读回来对不上',
    });
  });

  it('读回来一致时删掉探测文件、判通过', () => {
    const { fs, unlinked } = createFakeFs({ readText: '风 100' });

    expect(probeDataDirs('E:\\数据', [], fs, 100)).toEqual({ ok: true });
    expect(unlinked).toEqual([join('E:\\数据', '.写入探测-100')]);
  });
});

describe('describeWriteError', () => {
  function codeError(code: string): Error {
    return Object.assign(new Error(code), { code });
  }

  it.each([
    ['EACCES', '没有写入权限'],
    ['EPERM', '没有写入权限'],
    ['EROFS', '这块盘是只读的'],
    ['ENOSPC', '盘满了'],
    ['ENOENT', '找不到这个位置，盘可能没插好'],
    ['ENODEV', '找不到这个位置，盘可能没插好'],
    ['ENXIO', '找不到这个位置，盘可能没插好'],
    ['EIO', '盘读写出错'],
  ])('%s 翻成一句人话', (code, expected) => {
    expect(describeWriteError(codeError(code))).toBe(expected);
  });

  it('认不得的错误码原样带上错误信息', () => {
    expect(describeWriteError(codeError('EWHATEVER'))).toBe('EWHATEVER');
  });

  it('不是 Error 的用 String', () => {
    expect(describeWriteError('坏掉了')).toBe('坏掉了');
    expect(describeWriteError(undefined)).toBe('undefined');
  });
});

const RECORD: PortableRecord = {
  version: 1,
  firstOpenedAt: '2026-01-01T00:00:00.000Z',
  computerName: 'DESKTOP-1',
  programRoot: 'E:\\风',
  welcomed: true,
};

function record(overrides: Partial<PortableRecord> = {}): PortableRecord {
  return { ...RECORD, ...overrides };
}

function factsOf(
  previous: PortableRecord | null,
  current: { readonly computerName: string; readonly programRoot: string },
) {
  return assessOpen(previous, current);
}

describe('parsePortableRecord', () => {
  it('没有记录时当第一次打开', () => {
    expect(parsePortableRecord(null)).toBeNull();
  });

  it('坏内容、版本不对、缺字段都当第一次打开', () => {
    expect(parsePortableRecord('{')).toBeNull();
    expect(parsePortableRecord('[]')).toBeNull();
    expect(parsePortableRecord(JSON.stringify({ ...RECORD, version: 2 }))).toBeNull();
    expect(parsePortableRecord(JSON.stringify({ ...RECORD, computerName: 1 }))).toBeNull();
    expect(parsePortableRecord(JSON.stringify({ ...RECORD, programRoot: undefined }))).toBeNull();
  });

  it('完整记录原样读回来', () => {
    expect(parsePortableRecord(JSON.stringify(RECORD))).toEqual(RECORD);
  });

  it('welcomed 缺省当没欢迎过', () => {
    const { welcomed, ...withoutWelcomed } = RECORD;
    void welcomed;

    expect(parsePortableRecord(JSON.stringify(withoutWelcomed))).toMatchObject({
      welcomed: false,
    });
  });
});

describe('assessOpen', () => {
  it('没有记录算第一次打开，不报盘符变化', () => {
    expect(factsOf(null, { computerName: 'DESKTOP-1', programRoot: 'E:\\风' })).toEqual({
      kind: 'first',
      computerName: 'DESKTOP-1',
      previousComputerName: null,
      programRoot: 'E:\\风',
      driveChange: null,
    });
  });

  it('电脑名只差大小写算同一台电脑', () => {
    const facts = factsOf(record({ computerName: 'desktop-1' }), {
      computerName: 'DESKTOP-1',
      programRoot: 'E:\\风',
    });

    expect(facts.kind).toBe('same-computer');
    expect(facts.previousComputerName).toBe('desktop-1');
    expect(facts.driveChange).toBeNull();
  });

  it('换了电脑报出上次的电脑名', () => {
    const facts = factsOf(record({ computerName: 'OLD-PC' }), {
      computerName: 'NEW-PC',
      programRoot: 'E:\\风',
    });

    expect(facts).toEqual({
      kind: 'new-computer',
      computerName: 'NEW-PC',
      previousComputerName: 'OLD-PC',
      programRoot: 'E:\\风',
      driveChange: null,
    });
  });

  it('程序文件夹从 F 盘换到 E 盘单列盘符变化', () => {
    const facts = factsOf(record({ programRoot: 'F:\\风' }), {
      computerName: 'DESKTOP-1',
      programRoot: 'e:\\风',
    });

    expect(facts.kind).toBe('same-computer');
    expect(facts.driveChange).toEqual({ from: 'F:', to: 'E:' });
  });
});

describe('nextPortableRecord', () => {
  it('保留第一次打开的时间，欢迎过就不再回落', () => {
    const previous = record({ welcomed: true });
    const facts = factsOf(previous, { computerName: 'NEW-PC', programRoot: 'E:\\风' });

    expect(
      nextPortableRecord(previous, facts, false, new Date('2026-02-02T00:00:00.000Z')),
    ).toEqual({
      version: 1,
      firstOpenedAt: '2026-01-01T00:00:00.000Z',
      computerName: 'NEW-PC',
      programRoot: 'E:\\风',
      welcomed: true,
    });
  });

  it('第一次打开时记下这次的时间', () => {
    const facts = factsOf(null, { computerName: 'DESKTOP-1', programRoot: 'E:\\风' });
    const next = nextPortableRecord(null, facts, false, new Date('2026-02-02T00:00:00.000Z'));

    expect(next.firstOpenedAt).toBe('2026-02-02T00:00:00.000Z');
    expect(next.welcomed).toBe(false);
  });
});

describe('readPortableRecord / writePortableRecord', () => {
  it('空目录读回 null', () => {
    expect(readPortableRecord(makeTempDir())).toBeNull();
  });

  it('在临时目录里往返相等，写完没有写入中的残留', () => {
    const root = makeTempDir();

    writePortableRecord(root, RECORD);

    expect(readPortableRecord(root)).toEqual(RECORD);
    expect(readdirSync(root).filter((name) => name.includes('.写入中'))).toEqual([]);
    expect(JSON.parse(readFileSync(join(root, PORTABLE_RECORD_FILE), 'utf8'))).toEqual(RECORD);
  });

  it('记录坏了也当第一次打开', () => {
    const root = makeTempDir();
    writeFileSync(join(root, PORTABLE_RECORD_FILE), '不是 JSON', 'utf8');

    expect(readPortableRecord(root)).toBeNull();
  });
});

const OPEN_KINDS: readonly PortableOpenKind[] = ['first', 'new-computer', 'same-computer'];

describe('PortableOpenKind 覆盖', () => {
  it('三种打开方式都能由 assessOpen 给出来', () => {
    const kinds = new Set(
      OPEN_KINDS.map(
        (kind) =>
          factsOf(
            kind === 'first'
              ? null
              : record({ computerName: kind === 'same-computer' ? 'DESKTOP-1' : 'OLD-PC' }),
            { computerName: 'DESKTOP-1', programRoot: 'E:\\风' },
          ).kind,
      ),
    );

    expect([...kinds].sort()).toEqual(['first', 'new-computer', 'same-computer']);
  });
});
