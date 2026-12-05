import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CACHE_DIR_NAME,
  DATA_SUBDIR_NAMES,
  DEV_DATA_ROOT_NAME,
  PACKAGED_DATA_ROOT_NAME,
  resolveDataDirs,
  resolveDataRoot,
  resolveRuntimeDataDirs,
  SETTINGS_DIR_NAME,
} from './data-root';
import { PORTABLE_LAYOUT, portableRootOf } from './portable-layout';

describe('resolveDataRoot', () => {
  it('主程序在「程序」里：数据在上一级的 数据\\，和「程序」并排', () => {
    const root = resolveDataRoot({
      isPackaged: true,
      exeDir: 'D:\\安装\\风\\程序',
      devRepoRoot: 'D:\\repo\\feng',
    });
    expect(root).toBe(join('D:\\安装\\风', PACKAGED_DATA_ROOT_NAME));
  });

  it('主程序不在「程序」里：数据在 exe 旁边的 数据\\', () => {
    const root = resolveDataRoot({
      isPackaged: true,
      exeDir: 'D:\\安装\\风',
      devRepoRoot: 'D:\\repo\\feng',
    });
    expect(root).toBe(join('D:\\安装\\风', PACKAGED_DATA_ROOT_NAME));
  });

  it('开发时：数据文件夹在仓库根目录下的 运行数据\\', () => {
    const root = resolveDataRoot({
      isPackaged: false,
      exeDir: 'D:\\安装\\风\\程序',
      devRepoRoot: 'D:\\repo\\feng',
    });
    expect(root).toBe(join('D:\\repo\\feng', DEV_DATA_ROOT_NAME));
  });
});

describe('portableRootOf', () => {
  it('程序文件夹叫「程序」才认出便携根目录', () => {
    expect(portableRootOf(join('D:\\风', PORTABLE_LAYOUT.programDir))).toBe('D:\\风');
    expect(portableRootOf('D:\\风')).toBeNull();
    expect(portableRootOf('D:\\repo\\feng')).toBeNull();
  });
});

describe('resolveDataDirs', () => {
  it('删了回不来的放「设置」，删了能再生成的放「缓存」，子目录名与层级只在这一处定', () => {
    const settings = join('D:\\数据根', SETTINGS_DIR_NAME);
    const cache = join('D:\\数据根', CACHE_DIR_NAME);
    expect(resolveDataDirs('D:\\数据根')).toEqual({
      folder: 'D:\\数据根',
      settings,
      pluginData: join(settings, DATA_SUBDIR_NAMES.pluginData),
      fengHome: join(settings, DATA_SUBDIR_NAMES.fengHome),
      cache,
      app: join(cache, DATA_SUBDIR_NAMES.app),
      logs: join(cache, DATA_SUBDIR_NAMES.logs),
      crashDumps: join(cache, DATA_SUBDIR_NAMES.crashDumps),
      knowledgeIndex: join(cache, DATA_SUBDIR_NAMES.knowledgeIndex),
    });
  });

  it('插件数据和风执行器的家不在「缓存」里：缓存整个删掉也不丢东西', () => {
    const dirs = resolveDataDirs('D:\\数据根');
    for (const dir of [dirs.settings, dirs.pluginData, dirs.fengHome]) {
      expect(dir.startsWith(dirs.cache)).toBe(false);
    }
  });

  it('程序的目录一个都不落进「我的」', () => {
    for (const dir of Object.values(resolveDataDirs('D:\\数据根'))) {
      expect(dir).not.toContain('我的');
    }
  });

  // 唯一例外：Gemini 连接器的回答按规格默认存 <数据>/我的/Gemini，
  // 那是插件自己拼的路径（plugins/gemini-bridge/connector/config.mjs 的 dataFolderMyGeminiDir），
  // 不在本模块产出的程序目录里；口令、配对仍在 设置/插件数据/gemini-bridge。
  it('Gemini 回答的「我的/Gemini」是插件自拼的，不在本模块的程序目录里', () => {
    const geminiAnswerDir = join('D:\\数据根', '我的', 'Gemini');
    for (const dir of Object.values(resolveDataDirs('D:\\数据根'))) {
      expect(dir).not.toBe(geminiAnswerDir);
    }
  });
});

describe('resolveRuntimeDataDirs', () => {
  const platform = {
    isPackaged: false,
    exeDir: 'D:\\安装\\风\\程序',
    devRepoRoot: 'D:\\repo\\feng',
  };

  it('没设覆盖时按开发态布局算', () => {
    const dirs = resolveRuntimeDataDirs({}, platform);
    expect(dirs.folder).toBe(join('D:\\repo\\feng', DEV_DATA_ROOT_NAME));
    expect(dirs.settings).toBe(join(dirs.folder, '设置'));
    expect(dirs.cache).toBe(join(dirs.folder, CACHE_DIR_NAME));
    expect(dirs.pluginData).toBe(join(dirs.settings, '插件数据'));
  });

  it('带 --数据目录= 时用它，设置目录就在它下面', () => {
    const dirs = resolveRuntimeDataDirs({}, platform, ['--数据目录=E:\\别处']);
    expect(dirs.folder).toBe('E:\\别处');
    expect(dirs.settings).toBe(join('E:\\别处', '设置'));
  });

  it('同时设了 FENG_DATA_DIR 时环境变量优先', () => {
    const dirs = resolveRuntimeDataDirs({ FENG_DATA_DIR: 'C:\\tmp\\pa-e2e' }, platform, [
      '--数据目录=E:\\别处',
    ]);
    expect(dirs.folder).toBe('C:\\tmp\\pa-e2e');
  });

  it('设了 FENG_DATA_DIR 就把整个布局压进这一个目录，风执行器的家在它下面一层', () => {
    const dirs = resolveRuntimeDataDirs({ FENG_DATA_DIR: 'C:\\tmp\\pa-e2e' }, platform);
    expect(dirs.folder).toBe('C:\\tmp\\pa-e2e');
    expect(dirs.cache).toBe('C:\\tmp\\pa-e2e');
    expect(dirs.app).toBe('C:\\tmp\\pa-e2e');
    expect(dirs.knowledgeIndex).toBe('C:\\tmp\\pa-e2e');
    expect(dirs.settings).toBe('C:\\tmp\\pa-e2e');
    expect(dirs.pluginData).toBe('C:\\tmp\\pa-e2e');
    expect(dirs.fengHome).toBe(join('C:\\tmp\\pa-e2e', '风'));
  });
});
