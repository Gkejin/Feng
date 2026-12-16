import { describe, expect, it } from 'vitest';
import {
  PROJECTS_FILES_EVENT,
  WORKSPACE_FILES_ERROR_TEXT,
  WORKSPACE_FILES_UNKNOWN_TEXT,
  WORKSPACE_READ_CEILING_BYTES,
  WORKSPACE_TEXT_PREVIEW_BYTES,
  isWorkspaceFilesOp,
  joinWorkspacePath,
  parseWorkspaceFilesReply,
  workspaceChangesOf,
  workspaceDiffOf,
  workspaceExtension,
  workspaceImageMime,
  workspaceListOf,
  workspaceReadOf,
  workspaceRelativePath,
} from './workspace-files';

describe('工作区相对路径', () => {
  it('统一成斜杠，去掉空段和「.」段；空串是工作区根', () => {
    expect(workspaceRelativePath('src\\ui\\./App.tsx')).toBe('src/ui/App.tsx');
    expect(workspaceRelativePath('docs//说明.md/')).toBe('docs/说明.md');
    expect(workspaceRelativePath('')).toBe('');
    expect(workspaceRelativePath('./')).toBe('');
  });

  it('绝对路径、盘符、..、控制字符、Windows 不认的字符和过长的一律拒', () => {
    for (const bad of [
      '/etc/passwd',
      '\\\\server\\share',
      'C:\\Windows',
      'c:relative',
      'a/../b',
      '..',
      'a\u0000b',
      'a\u007fb',
      'a/b?.txt',
      'what*',
      'x'.repeat(4097),
      42,
      null,
    ]) {
      expect(workspaceRelativePath(bad)).toBeNull();
    }
  });
});

describe('接路径、认扩展名和图片', () => {
  it('盘符和 \\\\ 开头的按 Windows 写法接，别的用斜杠；根本身去掉尾巴', () => {
    expect(joinWorkspacePath('D:/code/风/', 'src/a.ts')).toBe('D:\\code\\风\\src\\a.ts');
    expect(joinWorkspacePath('\\\\nas\\共享', 'a/b')).toBe('\\\\nas\\共享\\a\\b');
    expect(joinWorkspacePath('/home/me/repo/', 'a/b')).toBe('/home/me/repo/a/b');
    expect(joinWorkspacePath('D:\\code\\', '')).toBe('D:\\code');
    expect(joinWorkspacePath('/', '')).toBe('/');
  });

  it('扩展名小写不带点，点开头的隐藏文件不算扩展名', () => {
    expect(workspaceExtension('src/Logo.PNG')).toBe('png');
    expect(workspaceExtension('.gitignore')).toBe('');
    expect(workspaceExtension('README')).toBe('');
    expect(workspaceImageMime('图/封面.JPG')).toBe('image/jpeg');
    expect(workspaceImageMime('icon.svg')).toBe('image/svg+xml');
    expect(workspaceImageMime('a.txt')).toBe('');
  });

  it('只认四条命令', () => {
    expect(isWorkspaceFilesOp('projects.files.list')).toBe(true);
    expect(isWorkspaceFilesOp('projects.files.delete')).toBe(false);
    expect(isWorkspaceFilesOp(7)).toBe(false);
  });
});

describe('收回执', () => {
  it('只认同一个 requestId 的 projects/files 回执，别的事件和空编号回 null', () => {
    const ok = { type: PROJECTS_FILES_EVENT, state: { requestId: 'r1', ok: true, root: 0 } };
    expect(parseWorkspaceFilesReply(ok, 'r1')).toEqual({ ok: true, value: ok.state });
    expect(parseWorkspaceFilesReply(ok, 'r2')).toBeNull();
    expect(parseWorkspaceFilesReply(ok, '')).toBeNull();
    expect(parseWorkspaceFilesReply({ type: 'projects/state', requestId: 'r1' }, 'r1')).toBeNull();
    expect(parseWorkspaceFilesReply('乱的', 'r1')).toBeNull();
    // 没包 state 的扁平回执也认
    expect(parseWorkspaceFilesReply({ requestId: 'r1', ok: true }, 'r1')).toMatchObject({
      ok: true,
    });
  });

  it('出错时：后端给了话用它的，只给编号用编号对应的话，都没有用兜底的话', () => {
    expect(
      parseWorkspaceFilesReply({ requestId: 'r', code: 'missing', error: '自己说的' }, 'r'),
    ).toEqual({ ok: false, code: 'missing', error: '自己说的' });
    expect(parseWorkspaceFilesReply({ requestId: 'r', code: 'not-git' }, 'r')).toEqual({
      ok: false,
      code: 'not-git',
      error: WORKSPACE_FILES_ERROR_TEXT['not-git'],
    });
    expect(parseWorkspaceFilesReply({ requestId: 'r', code: 'boom' }, 'r')).toEqual({
      ok: false,
      code: '',
      error: WORKSPACE_FILES_UNKNOWN_TEXT,
    });
  });

  it('列目录：坏掉的条目只丢那一条，总数不比列出来的少', () => {
    const list = workspaceListOf({
      root: 1,
      path: 'src',
      entries: [
        { name: 'a.ts', path: 'src/a.ts', kind: 'file', size: 12.7 },
        { name: 'ui', path: 'src/ui', kind: 'dir', ignored: true, heavy: true },
        { name: '越界', path: '../x', kind: 'file' },
        { name: '', path: 'src/b', kind: 'file' },
        { name: '怪', path: 'src/c', kind: 'socket' },
        '乱的',
      ],
      total: 1,
      more: -3,
    });
    expect(list.entries).toEqual([
      { name: 'a.ts', path: 'src/a.ts', kind: 'file', size: 12, ignored: false, heavy: false },
      { name: 'ui', path: 'src/ui', kind: 'dir', ignored: true, heavy: true },
    ]);
    expect(list).toMatchObject({ root: 1, path: 'src', total: 2, more: 0 });
    expect(workspaceListOf({ path: '/abs' })).toMatchObject({ path: '', entries: [], total: 0 });
  });

  it('读文件：文字、图片、太大、二进制四种，图片只认 data:image 地址', () => {
    expect(
      workspaceReadOf({ root: 0, path: 'a.md', size: 5, preview: { kind: 'text', text: '你好' } })
        .preview,
    ).toEqual({
      kind: 'text',
      text: '你好',
      truncated: false,
      limit: WORKSPACE_TEXT_PREVIEW_BYTES,
    });
    expect(
      workspaceReadOf({
        preview: { kind: 'image', mime: 'image/png', dataUrl: 'data:image/png;base64,AAAA' },
      }).preview,
    ).toEqual({ kind: 'image', mime: 'image/png', dataUrl: 'data:image/png;base64,AAAA' });
    expect(
      workspaceReadOf({
        preview: { kind: 'image', mime: 'image/png', dataUrl: 'javascript:alert(1)' },
      }).preview,
    ).toEqual({ kind: 'binary', mime: 'image/png' });
    expect(workspaceReadOf({ preview: { kind: 'too-large' } }).preview).toEqual({
      kind: 'too-large',
      limit: WORKSPACE_READ_CEILING_BYTES,
    });
    expect(
      workspaceReadOf({ preview: { kind: 'binary', mime: 'application/zip' } }).preview,
    ).toEqual({ kind: 'binary', mime: 'application/zip' });
    expect(workspaceReadOf({}).preview).toEqual({ kind: 'binary', mime: '' });
  });

  it('改动清单和差异：范围只认 branch，别的都当没提交的；坏条目丢掉', () => {
    const changes = workspaceChangesOf({
      root: 0,
      scope: 'branch',
      git: true,
      branch: 'feature',
      branches: ['main', '', 3, 'feature'],
      base: 'main',
      changes: [
        { path: 'a.ts', status: 'modified', added: 3, removed: 1 },
        { path: 'img.png', status: 'added', binary: true, added: -1 },
        { path: 'b.ts', status: 'exploded' },
        { path: '', status: 'added' },
      ],
      more: 2,
    });
    expect(changes).toMatchObject({
      scope: 'branch',
      git: true,
      branches: ['main', 'feature'],
      more: 2,
    });
    expect(changes.changes).toEqual([
      { path: 'a.ts', status: 'modified', added: 3, removed: 1, binary: false },
      { path: 'img.png', status: 'added', added: null, removed: null, binary: true },
    ]);
    expect(workspaceChangesOf({ scope: 'weird' })).toMatchObject({
      scope: 'uncommitted',
      git: false,
      branches: [],
      changes: [],
    });
    expect(
      workspaceDiffOf({ scope: 'uncommitted', path: 'a.ts', diff: '@@', truncated: true }),
    ).toEqual({
      root: 0,
      scope: 'uncommitted',
      path: 'a.ts',
      base: '',
      diff: '@@',
      truncated: true,
      binary: false,
    });
  });
});
