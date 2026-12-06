import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  claim,
  createCenter,
  publish,
  submit,
  type Center,
} from '../../plugins/task-board/center.mjs';

const scheduler = { role: 'scheduler', memberId: 'main-brain' } as const;
const dispatcher = { role: 'dispatcher' } as const;
const NOW = 1_000_000;

function git(cwd: string, ...args: string[]): string {
  // 提交钩子里跑这份测试时，父进程带着 GIT_INDEX_FILE（按路径提交的临时索引）：
  // 不摘掉的话，测试在临时仓库的 git add/commit 会写进那份索引，钩子再读就撞不存在的对象。
  const env = { ...process.env };
  delete env['GIT_INDEX_FILE'];
  delete env['GIT_DIR'];
  delete env['GIT_WORK_TREE'];
  return execFileSync('git', args, {
    cwd,
    env,
    encoding: 'utf8',
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

// 核提交号要真问 git：当场建一个工作副本，假仓库骗不过。
const root = mkdtempSync(join(tmpdir(), 'feng-commit-check-'));
// 测试自己建的临时目录，用完自己删。
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

git(root, 'init', '-q');
git(root, 'config', 'user.email', 'test@feng.local');
git(root, 'config', 'user.name', '测试');
mkdirSync(join(root, 'src', 'login'), { recursive: true });
mkdirSync(join(root, 'docs'), { recursive: true });
writeFileSync(join(root, 'src', 'login', 'a.ts'), 'export const a = 1;\n');
git(root, 'add', '.');
git(root, 'commit', '-q', '-m', '改登录按钮');
/** 在写范围里的那次提交。 */
const insideHash = git(root, 'rev-parse', 'HEAD');
writeFileSync(join(root, 'docs', '说明.md'), '# 说明\n');
git(root, 'add', '.');
git(root, 'commit', '-q', '-m', '补文档');
/** 改到写范围以外的提交。 */
const outsideHash = git(root, 'rev-parse', 'HEAD');

function leaf(extra: Record<string, unknown> = {}) {
  return {
    title: '改登录页',
    goal: '登录按钮点了有反应',
    repoPath: root,
    writeScope: ['src/login'],
    steps: ['改 src/login/a.ts 的点击处理', '跑单测'],
    verify: 'npx vitest run src/login',
    ...extra,
  };
}

/** 发一件再让成员领走，返回任务号。 */
function claimed(center: Center, extra: Record<string, unknown> = {}): string {
  const published = publish(center, scheduler, leaf(extra), NOW);
  expect(published.error).toBe('');
  const id = published.task!.id;
  expect(claim(center, dispatcher, { memberId: 'feng', sessionId: 'feng-s1' }, NOW).error).toBe('');
  return id;
}

describe('任务中心：交回核真（提交号得真存在、改动得在写范围里）', () => {
  it('假提交号拒收，报「在仓库里不存在、贴 git log -1 原文重交」，还留在进行中', () => {
    const center = createCenter();
    const id = claimed(center);
    const result = submit(
      center,
      dispatcher,
      { taskId: id, changedFiles: ['src/login/a.ts'], commit: 'a3f9c21' },
      NOW,
    );
    expect(result.ok).toBe(false);
    expect(result.returned).toBe(true);
    expect(result.error).toContain('提交号 a3f9c21 在仓库里不存在');
    expect(result.error).toContain('贴 git log -1 原文重交');
    expect(center.tasks.get(id)?.status).toBe('claimed');
  });

  it('正文里写的提交号一样核：交回摘要贴的假号也拒收', () => {
    const center = createCenter();
    const id = claimed(center);
    const result = submit(
      center,
      dispatcher,
      { taskId: id, changedFiles: ['src/login/a.ts'], summary: '改好了，提交 a3f9c21' },
      NOW,
    );
    expect(result.ok).toBe(false);
    expect(result.error).toContain('提交号 a3f9c21 在仓库里不存在');
    expect(center.tasks.get(id)?.status).toBe('claimed');
  });

  it('真提交号、改动都在写范围里：放行转待验收，提交号照存', () => {
    const center = createCenter();
    const id = claimed(center);
    const result = submit(
      center,
      dispatcher,
      { taskId: id, changedFiles: ['src/login/a.ts'], commit: insideHash, branch: 'feat/login' },
      NOW,
    );
    expect(result.error).toBe('');
    expect(result.ok).toBe(true);
    expect(center.tasks.get(id)?.status).toBe('submitted');
    expect(center.tasks.get(id)?.submission).toMatchObject({
      commit: insideHash,
      branch: 'feat/login',
      changedFiles: ['src/login/a.ts'],
    });
  });

  it('提交号真、但改了写范围以外的文件：拒收并点名是哪个提交改了哪个文件', () => {
    const center = createCenter();
    const id = claimed(center);
    const result = submit(
      center,
      dispatcher,
      { taskId: id, changedFiles: ['docs/说明.md'], commit: outsideHash },
      NOW,
    );
    expect(result.ok).toBe(false);
    expect(result.returned).toBe(true);
    expect(result.error).toContain('写范围以外');
    expect(result.error).toContain(`${outsideHash} 改了 docs/说明.md`);
    expect(center.tasks.get(id)?.status).toBe('claimed');
  });

  it('要改文件的件写着做完却一个提交号都没有：拒收让贴原文', () => {
    const center = createCenter();
    const id = claimed(center);
    const result = submit(
      center,
      dispatcher,
      { taskId: id, changedFiles: ['src/login/a.ts'], summary: '做完了，都好了' },
      NOW,
    );
    expect(result.ok).toBe(false);
    expect(result.error).toContain('没写提交号');
    expect(result.error).toContain('贴 git log -1 原文重交');
    expect(center.tasks.get(id)?.status).toBe('claimed');
  });

  it('只读件没写提交号照收：这类活本来就不改文件', () => {
    const center = createCenter();
    const id = claimed(center, { readOnly: true, writeScope: [] });
    const result = submit(
      center,
      dispatcher,
      { taskId: id, changedFiles: [], summary: '看过了，都好了' },
      NOW,
    );
    expect(result.error).toBe('');
    expect(result.ok).toBe(true);
    expect(center.tasks.get(id)?.status).toBe('submitted');
  });

  it('仓库位置不是能读的工作副本时核不了：照旧放行，不误拒', () => {
    const center = createCenter();
    const id = claimed(center, { repoPath: join(root, '不存在的仓库') });
    const result = submit(
      center,
      dispatcher,
      { taskId: id, changedFiles: ['src/login/a.ts'], commit: 'a3f9c21' },
      NOW,
    );
    expect(result.error).toBe('');
    expect(result.ok).toBe(true);
  });
});
