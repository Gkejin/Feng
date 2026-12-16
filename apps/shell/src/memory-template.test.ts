import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';
import { DATA_REPO_GITIGNORE } from '@feng/contracts';
import {
  ensureMemoryHome,
  hasCoreMemoryFile,
  MEMORY_TEMPLATE_FILES,
  memoryFolderProblem,
  memoryHomeNeedsChoice,
  memoryHomeSettings,
  memoryHomeSwitchSettings,
  probeMemoryHome,
  type MemoryTemplateDeps,
} from './memory-template';

const roots: string[] = [];
afterEach(() => {
  // 测试自己建的临时目录当场永久删。
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'feng-memory-template-'));
  roots.push(root);
  return root;
}

function realDeps(gitAvailable = true): MemoryTemplateDeps {
  return {
    readdir: (path) => readdir(path),
    mkdir: (path) => mkdir(path, { recursive: true }).then(() => undefined),
    writeFile: (path, text) => writeFile(path, text, 'utf8'),
    git: (cwd, args) =>
      gitAvailable
        ? new Promise((resolve) => {
            const child = spawn('git', [...args], { cwd, windowsHide: true, stdio: 'ignore' });
            child.once('error', () => resolve(null));
            child.once('exit', (code) => resolve(code ?? 1));
          })
        : Promise.resolve(null),
  };
}

describe('空白记忆模板', () => {
  it('「我的」不存在：生成骨架和说明，历史记录建在数据这一层，第一次提交里是 .gitignore 和这些文件', async () => {
    const root = tempRoot();
    const dir = join(root, '我的');
    const result = await ensureMemoryHome(dir, realDeps());
    expect(result).toEqual({ created: true, history: 'started' });
    for (const [relative, text] of Object.entries(MEMORY_TEMPLATE_FILES)) {
      expect(readFileSync(join(dir, ...relative.split('/')), 'utf8')).toBe(text);
    }
    expect(readFileSync(join(root, '.gitignore'), 'utf8')).toBe(DATA_REPO_GITIGNORE);
    expect(readdirSync(dir)).not.toContain('.git');
    const tracked = execFileSync('git', ['-c', 'core.quotepath=false', 'ls-files'], {
      cwd: root,
      encoding: 'utf8',
    })
      .split('\n')
      .filter(Boolean);
    expect(tracked.sort()).toEqual(
      ['.gitignore', ...Object.keys(MEMORY_TEMPLATE_FILES).map((path) => `我的/${path}`)].sort(),
    );
  });

  it('数据这一层已经是仓库：只把新生成的「我的」提交进去，别的改动和 .gitignore 不碰', async () => {
    const root = tempRoot();
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root });
    writeFileSync(join(root, '.gitignore'), '/缓存/\n');
    writeFileSync(join(root, '别的.txt'), '用户自己的');
    execFileSync('git', ['add', '别的.txt'], { cwd: root });
    const result = await ensureMemoryHome(join(root, '我的'), realDeps());
    expect(result).toEqual({ created: true, history: 'started' });
    expect(readFileSync(join(root, '.gitignore'), 'utf8')).toBe('/缓存/\n');
    const committed = execFileSync(
      'git',
      ['-c', 'core.quotepath=false', 'show', '--name-only', '--format=', 'HEAD'],
      { cwd: root, encoding: 'utf8' },
    )
      .split('\n')
      .filter(Boolean);
    expect(committed.every((path) => path.startsWith('我的/'))).toBe(true);
    // 用户自己暂存的还在暂存区，没被一起提交。
    const staged = execFileSync(
      'git',
      ['-c', 'core.quotepath=false', 'diff', '--cached', '--name-only'],
      {
        cwd: root,
        encoding: 'utf8',
      },
    );
    expect(staged.trim()).toBe('别的.txt');
  });

  it('「我的」里已经有东西：一个字都不动', async () => {
    const dir = join(tempRoot(), '我的');
    mkdirSync(dir);
    writeFileSync(join(dir, '通用记忆.md'), '我自己写的');
    expect(await ensureMemoryHome(dir, realDeps())).toEqual({ created: false, existing: true });
    expect(readdirSync(dir)).toEqual(['通用记忆.md']);
    expect(readFileSync(join(dir, '通用记忆.md'), 'utf8')).toBe('我自己写的');
  });

  it('空文件夹也生成；没装 git 时文件照样生成，只是不建历史记录', async () => {
    const dir = join(tempRoot(), '我的');
    mkdirSync(dir);
    expect(await ensureMemoryHome(dir, realDeps(false))).toEqual({
      created: true,
      history: 'no-git',
    });
    expect(readdirSync(dir).sort()).toEqual(
      ['.gitignore', 'MCP', 'README.md', '技能', '经验', '记忆', '项目'].sort(),
    );
    // 核心记忆建在「记忆」里，最外层不再放一份。
    expect(readFileSync(join(dir, '记忆', '通用记忆.md'), 'utf8')).toBe(
      MEMORY_TEMPLATE_FILES['记忆/通用记忆.md'],
    );
    expect(MEMORY_TEMPLATE_FILES['通用记忆.md']).toBeUndefined();
    // 每个文件夹第一层只放一个入口文件：记忆/ 是 通用记忆.md，其余四格是 索引.md，不再生成 说明.md。
    for (const folder of ['经验', '技能', '项目', 'MCP']) {
      expect(readFileSync(join(dir, folder, '索引.md'), 'utf8')).toBe(
        MEMORY_TEMPLATE_FILES[`${folder}/索引.md`],
      );
    }
    expect(Object.keys(MEMORY_TEMPLATE_FILES).some((key) => key.endsWith('说明.md'))).toBe(false);
  });

  it('带着自己数据的新用户：规则路径、知识目录指到「我的」，并打开加载规则', () => {
    expect(
      memoryHomeSettings(
        { 'memory.rulesPath': '', 'knowledge.directory': '', 'memory.loadRules': false },
        'D:/风/数据/我的',
        'existing',
      ),
    ).toEqual({
      'memory.rulesPath': 'D:/风/数据/我的',
      'knowledge.directory': 'D:/风/数据/我的',
      'memory.loadRules': true,
    });
  });

  it('空白模板只指路径不打开加载规则；自己设过的一项都不动', () => {
    expect(memoryHomeSettings({}, 'D:/风/数据/我的', 'created')).toEqual({
      'memory.rulesPath': 'D:/风/数据/我的',
      'knowledge.directory': 'D:/风/数据/我的',
    });
    expect(
      memoryHomeSettings(
        {
          'memory.rulesPath': 'E:/别处/记忆',
          'knowledge.directory': 'E:/笔记',
          'memory.loadRules': false,
        },
        'D:/风/数据/我的',
        'existing',
      ),
    ).toEqual({});
  });

  it('模板里没有私人内容：不带人名、路径和仓库地址', () => {
    const all = Object.values(MEMORY_TEMPLATE_FILES).join('\n');
    // 盘符前面不能挨着字母：「https://」里的「s:/」不是盘符。
    expect(all).not.toMatch(/(?<![A-Za-z])[A-Za-z]:[\\/]|github\.com\/|@[a-z0-9-]+\.[a-z]{2,}/iu);
    expect('D:/风/数据').toMatch(/(?<![A-Za-z])[A-Za-z]:[\\/]/u);
  });
});

describe('第一次打开怎么接上记忆', () => {
  const readdirOrNull = (path: string) => readdir(path).catch(() => null);

  it('「我的」不存在或是空的算 empty，里面有东西算 existing', async () => {
    const root = tempRoot();
    expect(await probeMemoryHome(join(root, '没有这个'), readdirOrNull)).toBe('empty');
    mkdirSync(join(root, '我的'));
    expect(await probeMemoryHome(join(root, '我的'), readdirOrNull)).toBe('empty');
    writeFileSync(join(root, '我的', '通用记忆.md'), '# 通用记忆');
    expect(await probeMemoryHome(join(root, '我的'), readdirOrNull)).toBe('existing');
    // 核心记忆挪进「记忆」的也一样算 existing：最外层有「记忆」这一格。
    const nested = join(root, '挪过的');
    mkdirSync(join(nested, '记忆'), { recursive: true });
    writeFileSync(join(nested, '记忆', '通用记忆.md'), '# 通用记忆');
    expect(await probeMemoryHome(nested, readdirOrNull)).toBe('existing');
  });

  it('「我的」空着、规则路径也没设过才问；选过一样就不再问', () => {
    expect(memoryHomeNeedsChoice('empty', undefined)).toBe(true);
    expect(memoryHomeNeedsChoice('empty', '')).toBe(true);
    expect(memoryHomeNeedsChoice('empty', 'E:/别处/记忆')).toBe(false);
    expect(memoryHomeNeedsChoice('existing', '')).toBe(false);
  });

  it('接上的文件夹里没有核心记忆：只指路径，不替用户打开「新对话带上规则」', () => {
    expect(hasCoreMemoryFile(['通用记忆.md', '记忆'])).toBe(true);
    // 核心记忆在「记忆」下面（新模板就是这样）也认；只列到最外层时看「记忆」这一格。
    expect(hasCoreMemoryFile(['记忆', 'README.md'])).toBe(true);
    expect(hasCoreMemoryFile(['记忆/通用记忆.md'])).toBe(true);
    expect(hasCoreMemoryFile(['记忆\\通用记忆.md'])).toBe(true);
    expect(hasCoreMemoryFile(['照片.md'])).toBe(false);
    expect(hasCoreMemoryFile(['照片', 'a.txt'])).toBe(false);
    expect(hasCoreMemoryFile(null)).toBe(false);
    expect(memoryHomeSettings({}, 'E:/笔记', 'existing', false)).toEqual({
      'memory.rulesPath': 'E:/笔记',
      'knowledge.directory': 'E:/笔记',
    });
  });

  it('自动建完再换用已有文件夹：两项都改成新选的目录', () => {
    const mine = 'D:/风/数据/我的';
    const own = 'E:/我的记忆';
    const values = { ...memoryHomeSettings({}, mine, 'created'), 'memory.loadRules': false };
    expect(values).toEqual({
      'memory.rulesPath': mine,
      'knowledge.directory': mine,
      'memory.loadRules': false,
    });
    expect(memoryHomeSwitchSettings(values, mine, own)).toEqual({
      'memory.rulesPath': own,
      'knowledge.directory': own,
    });
  });

  it('手动改过的照旧不动：只换还指着自动建那份的那一项', () => {
    const mine = 'D:/风/数据/我的';
    expect(
      memoryHomeSwitchSettings(
        { 'memory.rulesPath': mine, 'knowledge.directory': 'E:/笔记' },
        mine,
        'E:/我的记忆',
      ),
    ).toEqual({ 'memory.rulesPath': 'E:/我的记忆' });
    expect(
      memoryHomeSwitchSettings(
        { 'memory.rulesPath': 'E:/别处/记忆', 'knowledge.directory': 'E:/笔记' },
        mine,
        'E:/我的记忆',
      ),
    ).toEqual({});
    // 没自动建过（「我的」里本来就有用户自己的东西）：一个字不动。
    expect(memoryHomeSwitchSettings({ 'memory.rulesPath': mine }, null, 'E:/我的记忆')).toEqual({});
  });

  it('选来的文件夹里要有 .md，打不开或没有都说清原因', () => {
    expect(memoryFolderProblem(['通用记忆.md', '记忆'])).toBeNull();
    expect(memoryFolderProblem(['README.MD'])).toBeNull();
    // 核心记忆只在「记忆」下面也认（新模板生成的、挪过位置的都长这样）。
    expect(memoryFolderProblem(['记忆', '技能', '经验', '.gitignore'])).toBeNull();
    expect(memoryFolderProblem(['记忆/通用记忆.md', '技能'])).toBeNull();
    expect(memoryFolderProblem(['照片', 'a.txt'])).toContain('没有 .md');
    expect(memoryFolderProblem([])).toContain('没有 .md');
    expect(memoryFolderProblem(null)).toContain('打不开');
  });
});
