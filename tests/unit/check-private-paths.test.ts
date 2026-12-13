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
import { loadPrivateWords, privatePathProblems } from '../../scripts/check-private-paths.mjs';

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

describe('本机私人词表', () => {
  it('词表里的名字、邮箱不分大小写都报，报错不印出命中的字', () => {
    const repo = mkdtempSync(join(tmpdir(), 'feng-private-words-'));
    made.push(repo);
    write(
      join(repo, 'fixture.ts'),
      "const who = 'Someone@Example.org';\nconst ok = '某人';\nconst name = '张小某';\n",
    );

    const problems = privatePathProblems(repo, '', ['someone@example.org', '张小某']);
    expect(problems).toHaveLength(2);
    expect(problems[0]).toMatch(/^fixture\.ts:1: 出现本机私人词表里的字/);
    expect(problems[1]).toMatch(/^fixture\.ts:3: /);
    expect(problems.join('\n')).not.toContain('example.org');
    expect(problems.join('\n')).not.toContain('张小某');
  });

  it('词表文件：一行一个、# 开头是注释、不到两个字的不算；没有文件就是空表', () => {
    const dir = mkdtempSync(join(tmpdir(), 'feng-private-list-'));
    made.push(dir);
    const file = join(dir, '私人词.txt');
    write(file, '# 本机私人词\nSomeone@Example.org\n\n  张小某  \nx\n');

    expect(loadPrivateWords({ FENG_PRIVATE_WORDS: file })).toEqual([
      'someone@example.org',
      '张小某',
    ]);
    expect(loadPrivateWords({ FENG_PRIVATE_WORDS: join(dir, '没有这个文件.txt') })).toEqual([]);
  });

  it('--files 用法也按词表拦：命中退出 1，输出里没有那个字', () => {
    const repo = mkdtempSync(join(tmpdir(), 'feng-private-words-cli-'));
    made.push(repo);
    const list = join(repo, '词表.txt');
    write(list, 'someone@example.org\n');
    write(join(repo, 'c.ts'), "const mail = 'someone@example.org';\n");

    const run = spawnSync(process.execPath, [SCRIPT, '--files', 'c.ts'], {
      cwd: repo,
      encoding: 'utf8',
      env: { ...process.env, FENG_PRIVATE_WORDS: list },
    });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('c.ts:1: 出现本机私人词表里的字');
    expect(run.stderr).not.toContain('someone@example.org');
  });
});

describe('公开仓库禁止聊天原话与个人隐私设定', () => {
  it('带日期的聊天原话摘录和原话编号标注都会被拦截，普通产品文案里的「用户」放行', () => {
    const repo = mkdtempSync(join(tmpdir(), 'feng-chat-quote-'));
    made.push(repo);
    const datedQuote = ['// ', '用户', ' 2026-12-01：「某句聊天原话」'].join('');
    const numberedQuote = ['// 约定（', '用户', '原话 27）'].join('');
    const privateNote = ['// 面向', '残', '障人群的测试说明'].join('');
    const normalLine = '// 用户点击按钮后打开项目设置。';
    write(
      join(repo, 'note.ts'),
      [datedQuote, normalLine, numberedQuote, privateNote].join('\n') + '\n',
    );

    const problems = privatePathProblems(repo, '', []);
    expect(problems).toHaveLength(3);
    expect(problems[0]).toMatch(/^note\.ts:1: 出现用户聊天原话摘录/);
    expect(problems[1]).toMatch(/^note\.ts:3: 出现用户聊天原话摘录/);
    expect(problems[2]).toMatch(/^note\.ts:4: 出现不应写入公开仓库的个人隐私设定/);
  });

  it('任务卡口吻检查器自身文件豁免聊天原话模式，普通文件经 --files 仍拦下', () => {
    const repo = mkdtempSync(join(tmpdir(), 'feng-chat-exempt-'));
    made.push(repo);
    const datedQuote = ['// ', '用户', ' 2026-12-06：「不要放进去」'].join('');
    write(join(repo, 'plugins', 'task-board', 'center', 'publish.mjs'), `${datedQuote}\n`);
    write(join(repo, 'other.md'), `${datedQuote}\n`);

    expect(privatePathProblems(repo, '', [])).toEqual([
      'other.md:1: 出现用户聊天原话摘录（公开仓库只写客观工程说明，不放聊天原话和对话记录）',
    ]);

    const run = runCli(['--files', 'other.md'], repo);
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('other.md:1: 出现用户聊天原话摘录');
  });
});

describe('公开仓库禁止非白名单图片与截图外链', () => {
  it('白名单目录产品图标与测试基线放行，文档和根目录随手放的图片被拦截', () => {
    const repo = mkdtempSync(join(tmpdir(), 'feng-image-gate-'));
    made.push(repo);
    write(join(repo, 'apps', 'shell', 'assets', 'icons', 'ok.png'), 'png');
    write(join(repo, 'tests', 'e2e', '截图', 'M1', 'ok.png'), 'png');
    write(join(repo, 'docs', '调研', 'leaked.png'), 'png');
    write(join(repo, 'desktop.jpg'), 'jpg');

    const problems = privatePathProblems(repo, '', []);
    expect(problems).toHaveLength(2);
    expect(
      problems.some((line) => line.startsWith('desktop.jpg:1: 非白名单目录禁止放入图片')),
    ).toBe(true);
    expect(
      problems.some((line) => line.startsWith('docs/调研/leaked.png:1: 非白名单目录禁止放入图片')),
    ).toBe(true);

    const badCli = runCli(['--files', 'docs/调研/leaked.png'], repo);
    expect(badCli.status).toBe(1);
    const okCli = runCli(['--files', 'apps/shell/assets/icons/ok.png'], repo);
    expect(okCli.status).toBe(0);
  });

  it('文档里夹带 GitHub 附件图片链接或对话截图缓存路径被拦截', () => {
    const repo = mkdtempSync(join(tmpdir(), 'feng-image-url-'));
    made.push(repo);
    const ghAttachment = ['![shot](https://github.com/user-', 'attachments/assets/12345)'].join('');
    const localShot = ['参考 .user_', 'uploaded/media_001.png'].join('');
    write(join(repo, 'docs', '方案', 'sample.md'), `${ghAttachment}\n${localShot}\n`);

    const problems = privatePathProblems(repo, '', []);
    expect(problems).toHaveLength(2);
    expect(problems[0]).toMatch(/^docs\/方案\/sample\.md:1: 出现未受控的评论附件图片链接/);
    expect(problems[1]).toMatch(/^docs\/方案\/sample\.md:2: 出现未受控的评论附件图片链接/);
  });
});
