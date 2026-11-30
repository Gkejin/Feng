import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  APP_USER_MODEL_ID,
  START_MENU_SHORTCUT_FILE,
  ensureStartMenuShortcut,
  inspectStartMenu,
  placeStartMenuShortcut,
  removeStartMenuShortcut,
  startMenuShortcutPath,
  type ShortcutDetails,
  type StartMenuDeps,
} from './start-menu';

const APP_DATA_DIR = 'C:\\假\\AppData';
const SHORTCUT_PATH = join(
  APP_DATA_DIR,
  'Microsoft',
  'Windows',
  'Start Menu',
  'Programs',
  START_MENU_SHORTCUT_FILE,
);
const TARGET = 'E:\\风\\风.exe';
const CWD = 'E:\\风';

interface FakeOptions {
  readonly platform?: NodeJS.Platform;
  readonly target?: string;
  readonly args?: string;
  readonly icon?: string;
  /** 开始菜单里已有的快捷方式；不给就是没有。 */
  readonly existing?: ShortcutDetails;
  readonly readThrows?: boolean;
  readonly writeResult?: boolean;
}

interface FakeStartMenu {
  readonly deps: StartMenuDeps;
  readonly files: Map<string, ShortcutDetails>;
  readonly writes: {
    readonly path: string;
    readonly operation: 'create' | 'replace';
    readonly details: ShortcutDetails;
  }[];
  readonly trashed: string[];
}

function createDeps(options: FakeOptions = {}): FakeStartMenu {
  const files = new Map<string, ShortcutDetails>();
  const writes: FakeStartMenu['writes'][number][] = [];
  const trashed: string[] = [];
  if (options.existing !== undefined) {
    files.set(SHORTCUT_PATH, options.existing);
  }
  const deps: StartMenuDeps = {
    platform: options.platform ?? 'win32',
    appDataDir: APP_DATA_DIR,
    target: options.target ?? TARGET,
    args: options.args ?? '',
    cwd: CWD,
    ...(options.icon === undefined ? {} : { icon: options.icon }),
    exists: (path) => files.has(path),
    readShortcut: (path) => {
      if (options.readThrows === true) {
        throw new Error('快捷方式读不了');
      }
      const details = files.get(path);
      if (details === undefined) {
        throw new Error('没有这个快捷方式');
      }
      return details;
    },
    writeShortcut: (path, operation, details) => {
      writes.push({ path, operation, details });
      if (options.writeResult === false) {
        return false;
      }
      files.set(path, details);
      return true;
    },
    trash: (path) => {
      trashed.push(path);
      files.delete(path);
      return Promise.resolve();
    },
  };
  return { deps, files, writes, trashed };
}

function ourShortcut(overrides: Partial<ShortcutDetails> = {}): ShortcutDetails {
  return {
    target: TARGET,
    args: '',
    cwd: CWD,
    description: '风',
    appUserModelId: APP_USER_MODEL_ID,
    ...overrides,
  };
}

describe('startMenuShortcutPath', () => {
  it('开始菜单「程序」文件夹里的固定文件名', () => {
    expect(startMenuShortcutPath(APP_DATA_DIR)).toBe(SHORTCUT_PATH);
    expect(SHORTCUT_PATH).toContain(join('Microsoft', 'Windows', 'Start Menu', 'Programs'));
  });
});

describe('inspectStartMenu', () => {
  it('不是 Windows 就没有开始菜单入口', () => {
    const { deps } = createDeps({ platform: 'linux' });
    expect(inspectStartMenu(deps)).toBe('unsupported');
  });

  it('没有快捷方式回 missing', () => {
    const { deps } = createDeps();
    expect(inspectStartMenu(deps)).toBe('missing');
  });

  it('指向对、参数对、AUMID 对回 present', () => {
    const { deps } = createDeps({ existing: ourShortcut() });
    expect(inspectStartMenu(deps)).toBe('present');
  });

  it('目标路径比较不分大小写', () => {
    const { deps } = createDeps({
      existing: ourShortcut({ target: 'e:\\风\\风.EXE' }),
    });
    expect(inspectStartMenu(deps)).toBe('present');
  });

  it('AUMID 不是我们的回 stale', () => {
    const { deps } = createDeps({ existing: ourShortcut({ appUserModelId: 'com.别的' }) });
    expect(inspectStartMenu(deps)).toBe('stale');
  });

  it('指向旧位置回 stale', () => {
    const { deps } = createDeps({ existing: ourShortcut({ target: 'F:\\旧位置\\风.exe' }) });
    expect(inspectStartMenu(deps)).toBe('stale');
  });

  it('启动参数不同回 stale', () => {
    const { deps } = createDeps({ existing: ourShortcut({ args: '--old' }) });
    expect(inspectStartMenu(deps)).toBe('stale');
  });

  it('快捷方式读不出来也回 stale，不抛错', () => {
    const { deps } = createDeps({ existing: ourShortcut(), readThrows: true });
    expect(inspectStartMenu(deps)).toBe('stale');
  });
});

describe('placeStartMenuShortcut', () => {
  it('不是 Windows 什么都不做', () => {
    const { deps, writes } = createDeps({ platform: 'darwin' });
    expect(placeStartMenuShortcut(deps)).toBe('unsupported');
    expect(writes).toEqual([]);
  });

  it('已经指向对就不重写', () => {
    const { deps, writes } = createDeps({ existing: ourShortcut() });
    expect(placeStartMenuShortcut(deps)).toBe('present');
    expect(writes).toEqual([]);
  });

  it('没有就用 create 建，带上固定 AUMID、目标和参数', () => {
    const { deps, writes } = createDeps({ icon: 'E:\\风\\风.exe' });

    expect(placeStartMenuShortcut(deps)).toBe('present');

    expect(writes).toHaveLength(1);
    expect(writes[0]).toEqual({
      path: SHORTCUT_PATH,
      operation: 'create',
      details: {
        target: TARGET,
        args: '',
        cwd: CWD,
        description: '风',
        appUserModelId: 'com.feng.desktop',
        icon: 'E:\\风\\风.exe',
        iconIndex: 0,
      },
    });
  });

  it('在但指向旧位置就 replace，之后回 present', () => {
    const { deps, writes } = createDeps({
      existing: ourShortcut({ target: 'F:\\旧位置\\风.exe' }),
    });

    expect(placeStartMenuShortcut(deps)).toBe('present');
    expect(writes).toHaveLength(1);
    expect(writes[0]?.operation).toBe('replace');
  });

  it('写不进去就回原来的状态', () => {
    const { deps } = createDeps({ writeResult: false });
    expect(placeStartMenuShortcut(deps)).toBe('missing');
  });
});

describe('ensureStartMenuShortcut', () => {
  it('不是 Windows 回 unsupported，不写', () => {
    const { deps, writes } = createDeps({ platform: 'darwin' });
    expect(ensureStartMenuShortcut(deps)).toBe('unsupported');
    expect(writes).toEqual([]);
  });

  it('没有时用 create 建，带固定 AUMID、目标和参数', () => {
    const { deps, writes } = createDeps({ icon: 'E:\\风\\风.exe' });

    expect(ensureStartMenuShortcut(deps)).toBe('present');

    expect(writes).toHaveLength(1);
    expect(writes[0]).toEqual({
      path: SHORTCUT_PATH,
      operation: 'create',
      details: {
        target: TARGET,
        args: '',
        cwd: CWD,
        description: '风',
        appUserModelId: 'com.feng.desktop',
        icon: 'E:\\风\\风.exe',
        iconIndex: 0,
      },
    });
  });

  it('指向不对时用 replace 重写，之后回 present', () => {
    const { deps, writes } = createDeps({
      existing: ourShortcut({ target: 'F:\\旧位置\\风.exe' }),
    });

    expect(ensureStartMenuShortcut(deps)).toBe('present');
    expect(writes).toHaveLength(1);
    expect(writes[0]?.operation).toBe('replace');
    expect(writes[0]?.details.target).toBe(TARGET);
  });

  it('指向对时就不动，不写', () => {
    const { deps, writes } = createDeps({ existing: ourShortcut() });
    expect(ensureStartMenuShortcut(deps)).toBe('present');
    expect(writes).toEqual([]);
  });

  it('写不进去就回原状态', () => {
    const { deps } = createDeps({ writeResult: false });
    expect(ensureStartMenuShortcut(deps)).toBe('missing');
  });
});

describe('removeStartMenuShortcut', () => {
  it('不是 Windows 回 unsupported', async () => {
    const { deps, trashed } = createDeps({ platform: 'linux' });
    await expect(removeStartMenuShortcut(deps)).resolves.toBe('unsupported');
    expect(trashed).toEqual([]);
  });

  it('入口在就删进回收站，之后回 missing', async () => {
    const { deps, trashed } = createDeps({ existing: ourShortcut() });

    await expect(removeStartMenuShortcut(deps)).resolves.toBe('missing');
    expect(trashed).toEqual([SHORTCUT_PATH]);
  });

  it('入口不在就什么都不做', async () => {
    const { deps, trashed } = createDeps();

    await expect(removeStartMenuShortcut(deps)).resolves.toBe('missing');
    expect(trashed).toEqual([]);
  });
});
