import {
  mkdirSync,
  mkdtempSync,
  rmdirSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { privatePathProblems } from '../../scripts/check-private-paths.mjs';

// 拼出来的私人路径：源码里直接写，这份测试自己就过不了检查。
const PRIVATE_PATH = ['D:', '工作库', 'Ai项目', '风'].join('/');
const made: string[] = [];
const links: string[] = [];

afterEach(() => {
  // 先拆链接本身（Windows 上的目录链接要用 rmdir 拆，拆的只是链接），再删临时文件夹。
  for (const link of links.splice(0)) {
    try {
      unlinkSync(link);
    } catch {
      rmdirSync(link);
    }
  }
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function write(file: string, text: string): void {
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, text);
}

describe('私人路径检查', () => {
  it('风自带的技能照查；开发时指回自己记忆仓库的链接和「发布」不进去', () => {
    const outside = mkdtempSync(join(tmpdir(), 'feng-private-outside-'));
    const repo = mkdtempSync(join(tmpdir(), 'feng-private-repo-'));
    made.push(outside, repo);
    write(join(outside, 'SKILL.md'), `在 ${PRIVATE_PATH} 下\n`);
    write(join(repo, 'apps', '风', '技能', '改风', 'SKILL.md'), `说明\n放在 ${PRIVATE_PATH}\n`);
    const link = join(repo, 'apps', '风', '技能', 'ai-memory');
    symlinkSync(outside, link, 'junction');
    links.push(link);
    write(join(repo, '发布', 'feng-update.json'), `{"from":"${PRIVATE_PATH}"}\n`);

    expect(privatePathProblems(repo)).toEqual(['apps/风/技能/改风/SKILL.md:2: 出现私人工作区路径']);
  });

  it('本机用户目录：完整用户名和 8.3 短名都报，别人的用户目录不报', () => {
    const repo = mkdtempSync(join(tmpdir(), 'feng-private-user-'));
    made.push(repo);
    // 同样拼出来：源码里直接写，这份测试自己就过不了检查。
    const full = ['C:', 'Users', 'GateUserLongName', 'x'].join('\\');
    const short = ['C:', 'Users', 'GATEUS~1', 'AppData', 'x'].join('/');
    const other = ['C:', 'Users', 'me', 'x'].join('\\');
    const someoneElse = ['C:', 'Users', 'someone-else', 'x'].join('\\');
    write(join(repo, 'users.ts'), [full, short, other, someoneElse].join('\n') + '\n');

    expect(privatePathProblems(repo, 'GateUserLongName')).toEqual([
      'users.ts:1: 出现本机用户目录',
      'users.ts:2: 出现本机用户目录',
    ]);
  });
});

const SCRIPT = fileURLToPath(new URL('../../scripts/check-private-paths.mjs', import.meta.url));

function runCli(args: string[], cwd: string) {
  return spawnSync(process.execPath, [SCRIPT, ...args], { cwd, encoding: 'utf8' });
}

describe('--files 用法', () => {
  it('只查给定文件：名单外的私人路径不报，名单里的报出来退出 1', () => {
    const repo = mkdtempSync(join(tmpdir(), 'feng-private-files-'));
    made.push(repo);
    write(join(repo, 'a.ts'), `配置在 ${PRIVATE_PATH} 下\n`);
    write(join(repo, 'b.ts'), `配置在 ${PRIVATE_PATH} 下\n`);

    const run = runCli(['--files', 'b.ts'], repo);
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('b.ts:1:');
    expect(run.stderr).not.toContain('a.ts');
  });

  it('干净文件退出 0', () => {
    const repo = mkdtempSync(join(tmpdir(), 'feng-private-clean-'));
    made.push(repo);
    write(join(repo, 'clean.ts'), 'const ok = 1;\n');

    const run = runCli(['--files', 'clean.ts'], repo);
    expect(run.status).toBe(0);
  });
});
