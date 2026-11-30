import { describe, expect, it } from 'vitest';
import {
  EXTERNAL_PATH_PREFIX,
  HEALTH_COMMAND_EVENT,
  STORE_FAULT_MESSAGE_TYPE,
  decodeExternalPath,
  driveOf,
  encodeExternalPath,
  parsePluginCommand,
  parseStoreFaultMessage,
  resolveExternalPath,
} from './index';

const existsOnly =
  (...paths: string[]) =>
  (path: string): boolean =>
    paths.some((item) => item.toLowerCase() === path.toLowerCase());

describe('driveOf', () => {
  it('盘符统一大写带冒号，网络路径和相对路径给空串', () => {
    expect(driveOf('e:\\资料')).toBe('E:');
    expect(driveOf('F:/x')).toBe('F:');
    expect(driveOf('\\\\server\\share\\a')).toBe('');
    expect(driveOf('资料\\a.md')).toBe('');
  });
});

describe('encodeExternalPath', () => {
  it('程序文件夹里的路径只记相对那一段', () => {
    const stored = encodeExternalPath('F:\\风\\资料\\规则.md', {
      programRoot: 'F:\\风',
    });
    expect(stored.startsWith(EXTERNAL_PATH_PREFIX)).toBe(true);
    expect(decodeExternalPath(stored)).toEqual({ base: 'program', rest: '资料\\规则.md' });
  });

  it('程序文件夹外记盘符、盘符以下那段和当时程序所在的盘', () => {
    const stored = encodeExternalPath('F:/资料/规则.md', { programRoot: 'F:\\风' });
    expect(decodeExternalPath(stored)).toEqual({
      base: 'drive',
      drive: 'F:',
      rest: '资料\\规则.md',
      programDrive: 'F:',
    });
  });

  it('同名前缀的兄弟文件夹不算在程序文件夹里', () => {
    const stored = encodeExternalPath('F:\\风吹\\a.md', { programRoot: 'F:\\风' });
    expect(decodeExternalPath(stored)).toMatchObject({ base: 'drive', rest: '风吹\\a.md' });
  });

  it('空串、网络路径、相对路径原样存', () => {
    expect(encodeExternalPath('', { programRoot: 'F:\\风' })).toBe('');
    expect(encodeExternalPath('\\\\nas\\share\\a.md', { programRoot: 'F:\\风' })).toBe(
      '\\\\nas\\share\\a.md',
    );
    expect(encodeExternalPath('a.md', { programRoot: 'F:\\风' })).toBe('a.md');
  });
});

describe('decodeExternalPath', () => {
  it('老值的整条绝对路径也拆成两段，不知道当时程序在哪个盘', () => {
    expect(decodeExternalPath('C:\\Users\\a.md')).toEqual({
      base: 'drive',
      drive: 'C:',
      rest: 'Users\\a.md',
      programDrive: '',
    });
  });

  it('坏值解不出来给 null', () => {
    expect(decodeExternalPath(`${EXTERNAL_PATH_PREFIX}{坏的`)).toBeNull();
    expect(decodeExternalPath(`${EXTERNAL_PATH_PREFIX}{"base":"x","rest":"a"}`)).toBeNull();
    expect(decodeExternalPath(`${EXTERNAL_PATH_PREFIX}[]`)).toBeNull();
    expect(decodeExternalPath('相对\\路径')).toBeNull();
  });
});

describe('resolveExternalPath', () => {
  it('移动硬盘换了盘符：跟着程序盘走的路径按新盘符找到', () => {
    const stored = encodeExternalPath('F:\\资料\\规则.md', { programRoot: 'F:\\风' });
    const resolved = resolveExternalPath(stored, {
      programRoot: 'E:\\风',
      exists: existsOnly('E:\\资料\\规则.md'),
    });
    expect(resolved).toEqual({
      status: 'ok',
      path: 'E:\\资料\\规则.md',
      lastPath: 'F:\\资料\\规则.md',
      moved: true,
    });
  });

  it('别的固定盘上的路径不跟着改盘符', () => {
    const stored = encodeExternalPath('C:\\Users\\规则.md', { programRoot: 'F:\\风' });
    const resolved = resolveExternalPath(stored, {
      programRoot: 'E:\\风',
      exists: existsOnly('C:\\Users\\规则.md', 'E:\\Users\\规则.md'),
    });
    expect(resolved).toMatchObject({ status: 'ok', path: 'C:\\Users\\规则.md', moved: false });
  });

  it('程序文件夹整个挪了位置，里面的路径跟着走', () => {
    const stored = encodeExternalPath('F:\\工具\\风\\规则.md', {
      programRoot: 'F:\\工具\\风',
    });
    const resolved = resolveExternalPath(stored, {
      programRoot: 'E:\\风',
      exists: existsOnly('E:\\风\\规则.md'),
    });
    expect(resolved).toMatchObject({ status: 'ok', path: 'E:\\风\\规则.md' });
  });

  it('哪条都不在给 missing，不抛错，带上次的完整路径', () => {
    const stored = encodeExternalPath('F:\\资料\\规则.md', { programRoot: 'F:\\风' });
    const resolved = resolveExternalPath(stored, {
      programRoot: 'E:\\风',
      exists: () => false,
    });
    expect(resolved).toEqual({
      status: 'missing',
      path: 'E:\\资料\\规则.md',
      lastPath: 'F:\\资料\\规则.md',
      moved: false,
    });
    const inside = encodeExternalPath('F:\\风\\a.md', { programRoot: 'F:\\风' });
    expect(
      resolveExternalPath(inside, { programRoot: 'E:\\风', exists: () => false }),
    ).toMatchObject({ status: 'missing', path: 'E:\\风\\a.md' });
  });

  it('老值原位置找不到时再试现在程序所在的盘', () => {
    const resolved = resolveExternalPath('F:\\资料\\规则.md', {
      programRoot: 'E:\\风',
      exists: existsOnly('E:\\资料\\规则.md'),
    });
    expect(resolved).toMatchObject({ status: 'ok', path: 'E:\\资料\\规则.md', moved: true });
  });

  it('空串算找到了；坏值和找不到的相对路径给 missing', () => {
    expect(resolveExternalPath('', { programRoot: 'E:\\风', exists: () => false })).toMatchObject({
      status: 'ok',
      path: '',
    });
    expect(
      resolveExternalPath(`${EXTERNAL_PATH_PREFIX}{坏的`, {
        programRoot: 'E:\\风',
        exists: () => false,
      }),
    ).toMatchObject({ status: 'ok', path: '' });
    expect(
      resolveExternalPath('a.md', { programRoot: 'E:\\风', exists: () => false }),
    ).toMatchObject({ status: 'missing', path: 'a.md' });
  });

  it('程序在盘根时也能拼对路径', () => {
    const stored = encodeExternalPath('F:\\规则.md', { programRoot: 'F:\\' });
    expect(decodeExternalPath(stored)).toEqual({ base: 'program', rest: '规则.md' });
    expect(
      resolveExternalPath(stored, { programRoot: 'E:\\', exists: existsOnly('E:\\规则.md') }),
    ).toMatchObject({ status: 'ok', path: 'E:\\规则.md' });
  });
});

describe('parseStoreFaultMessage', () => {
  it('认得出基座报的停写消息', () => {
    const message = {
      type: STORE_FAULT_MESSAGE_TYPE,
      code: 'SQLITE_IOERR',
      reason: '读写出错',
      at: 1,
    };
    expect(parseStoreFaultMessage(message)).toEqual(message);
  });

  it('别的消息和缺字段的给 null', () => {
    expect(parseStoreFaultMessage({ type: 'handshake' })).toBeNull();
    expect(parseStoreFaultMessage({ type: STORE_FAULT_MESSAGE_TYPE, code: 1 })).toBeNull();
    expect(parseStoreFaultMessage(null)).toBeNull();
  });
});

describe('体检命令事件', () => {
  it('壳能把体检命令转给插件', () => {
    expect(
      parsePluginCommand({
        type: 'plugin:event',
        pluginId: 'health',
        requestId: 'r1',
        event: HEALTH_COMMAND_EVENT,
        payload: { op: 'runHealthCheck' },
      }),
    ).toMatchObject({ event: 'health/command' });
  });
});
