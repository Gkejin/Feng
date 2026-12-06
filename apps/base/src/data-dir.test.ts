import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AppError } from '@feng/contracts';
import {
  baseDataFolder,
  isStandaloneLaunch,
  resolveDataDirs,
  resolveProgramRoot,
  runtimeAddressPath,
} from './data-dir';

describe('resolveDataDirs', () => {
  it('取 --data-dir 后面的值作为数据根目录', () => {
    const dir = 'D:\\安装\\风\\数据';
    expect(resolveDataDirs(['node', 'main.js', '--data-dir', dir]).root).toBe(dir);
  });

  it('参数在中间也不影响取值', () => {
    const dir = 'D:\\安装\\风\\数据';
    expect(
      resolveDataDirs(['node', 'main.js', '--other', 'x', '--data-dir', dir, '--more']).root,
    ).toBe(dir);
  });

  it('设置与插件数据目录由窗口壳一起传下来', () => {
    const argv = [
      'node',
      'main.js',
      '--data-dir',
      'D:\\数据根',
      '--settings-dir',
      'D:\\数据根\\设置',
      '--plugin-data-dir',
      'D:\\数据根\\插件数据',
    ];
    expect(resolveDataDirs(argv)).toEqual({
      root: 'D:\\数据根',
      settings: 'D:\\数据根\\设置',
      pluginData: 'D:\\数据根\\插件数据',
    });
  });

  it('只传了根目录时，设置与插件数据退化用根目录', () => {
    const dir = 'D:\\数据根';
    expect(resolveDataDirs(['node', 'main.js', '--data-dir', dir])).toEqual({
      root: dir,
      settings: dir,
      pluginData: dir,
    });
  });

  it('缺参数或值空着都抛 AppError，启动即校验不带着坏配置跑', () => {
    expect(() => resolveDataDirs(['node', 'main.js'])).toThrow(AppError);
    expect(() => resolveDataDirs(['node', 'main.js', '--data-dir'])).toThrow(AppError);
    expect(() => resolveDataDirs(['node', 'main.js', '--data-dir', '  '])).toThrow(AppError);
    try {
      resolveDataDirs(['node', 'main.js']);
    } catch (error: unknown) {
      expect((error as AppError).code).toBe('data-dir-missing');
    }
  });

  it('--data-dir 的值去掉首尾空格再用', () => {
    expect(resolveDataDirs(['node', 'main.js', '--data-dir', '  D:/数据根  ']).root).toBe(
      'D:/数据根',
    );
  });

  it('认 --data-dir=路径 的等号写法，值同样去空格', () => {
    expect(resolveDataDirs(['node', 'main.js', '--data-dir= D:/数据根 ']).root).toBe('D:/数据根');
  });

  it('以 - 开头的值当成下一个开关，拒绝作为数据目录', () => {
    expect(() => resolveDataDirs(['node', 'main.js', '--data-dir', '--settings-dir'])).toThrow(
      AppError,
    );
    expect(() => resolveDataDirs(['node', 'main.js', '--data-dir=-D:/数据'])).toThrow(AppError);
    try {
      resolveDataDirs(['node', 'main.js', '--data-dir', '--settings-dir']);
    } catch (error: unknown) {
      expect((error as AppError).code).toBe('data-dir-missing');
    }
  });

  it('设置与插件数据目录也认等号写法', () => {
    expect(
      resolveDataDirs([
        'node',
        'main.js',
        '--data-dir=D:/数据根',
        '--settings-dir=D:/数据根/设置',
        '--plugin-data-dir=D:/数据根/插件数据',
      ]),
    ).toEqual({
      root: 'D:/数据根',
      settings: 'D:/数据根/设置',
      pluginData: 'D:/数据根/插件数据',
    });
  });
});

describe('独立启动与运行时地址文件', () => {
  it('命令行里带了 --standalone 才算单独跑', () => {
    expect(isStandaloneLaunch(['node', 'main.js', '--standalone'])).toBe(true);
    expect(isStandaloneLaunch(['node', 'main.js', '--data-dir', 'D:\\数据'])).toBe(false);
  });

  it('地址文件按数据文件夹隔离，放在「运行」下面', () => {
    expect(runtimeAddressPath('D:\\数据')).toBe(join('D:\\数据', '运行', '基座地址.json'));
  });
});

describe('resolveProgramRoot', () => {
  it('取 --program-root；没传就按「缓存」的上两层算', () => {
    expect(
      resolveProgramRoot(['node', 'main.js', '--program-root', 'E:\\风'], 'E:\\风\\数据\\缓存'),
    ).toBe('E:\\风');
    expect(resolveProgramRoot(['node', 'main.js'], 'E:\\风\\数据\\缓存')).toBe('E:\\风');
    expect(
      resolveProgramRoot(['node', 'main.js', '--program-root= E:/风 '], 'E:/风/数据/缓存'),
    ).toBe('E:/风');
  });
});

describe('基座对外的数据文件夹', () => {
  it('FENG_DATA_DIR 优先，没给才用 --data-dir', () => {
    const argv = [
      'node',
      'main.js',
      '--data-dir',
      'D:/数据/缓存',
      '--settings-dir',
      'D:/数据/设置',
    ];
    expect(baseDataFolder(argv, { FENG_DATA_DIR: 'D:/数据' })).toBe('D:/数据');
    expect(baseDataFolder(argv, {})).toBe('D:/数据/缓存');
    expect(baseDataFolder(argv, { FENG_DATA_DIR: '   ' })).toBe('D:/数据/缓存');
    expect(baseDataFolder(['node', 'main.js', '--data-dir= D:/数据/缓存 '], {})).toBe(
      'D:/数据/缓存',
    );
  });
});
