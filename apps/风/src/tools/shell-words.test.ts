// 命令行切词：续行、拆语句、引号感知分词、套壳与命令替换展开。
import { describe, expect, it } from 'vitest';
import { parseShellCommand, shellCommandWord, tokenizeShellWords } from './shell-words.ts';

const commands = (command: string): string[] =>
  parseShellCommand(command).statements.map((statement) => statement.command);

const gitStatement = (command: string) =>
  parseShellCommand(command).statements.find((statement) => statement.command === 'git');

describe('shellCommandWord', () => {
  it.each([
    ['git', 'git'],
    ['GIT.EXE', 'git'],
    ['C:/Program Files/Git/bin/git.exe', 'git'],
    ['C:\\Program Files\\Git\\bin\\git.exe', 'git'],
    ['git提交.cjs', 'git提交.cjs'],
    ['node', 'node'],
  ])('%s 归一成 %s', (word, expected) => {
    expect(shellCommandWord(word)).toBe(expected);
  });
});

describe('tokenizeShellWords', () => {
  it.each([
    ['echo "git reset"', ['echo', 'git reset']],
    ['git "reset" --hard', ['git', 'reset', '--hard']],
    ["git 'reset' --hard", ['git', 'reset', '--hard']],
    [
      'git "C:/Program Files/Git/bin/git.exe" reset',
      ['git', 'C:/Program Files/Git/bin/git.exe', 'reset'],
    ],
  ])('引号感知分词：%s', (statement, expected) => {
    expect(tokenizeShellWords(statement).words).toEqual(expected);
  });

  it('引号没闭合报拿不准', () => {
    expect(tokenizeShellWords('echo "git reset').ambiguous).toBe(true);
  });
});

describe('parseShellCommand', () => {
  it.each([
    ['分号', 'git status; git reset --hard'],
    ['&&', 'git status && git clean -fd'],
    ['||', 'git status || git checkout -- .'],
    ['管道', 'git log -1 | git reset --hard'],
  ])('%s 拆成两条语句', (_label, command) => {
    expect(commands(command)).toEqual(['git', 'git']);
  });

  it('换行拆开的两条语句各自成立', () => {
    expect(commands('git stash\nlist')).toEqual(['git', 'list']);
  });

  it('引号里的分隔符不拆语句', () => {
    expect(commands('git commit -m "a; b && c" -- a.ts')).toEqual(['git']);
  });

  it.each([
    ['反斜杠续行', 'git \\\nreset --hard'],
    ['反引号续行', 'git `\nreset --hard'],
    ['^ 续行', 'git ^\nreset --hard'],
  ])('%s 接回一行', (_label, command) => {
    expect(gitStatement(command)?.words).toEqual(['git', 'reset', '--hard']);
  });

  it('行内注释不算命令', () => {
    expect(commands('git status # git reset --hard')).toEqual(['git']);
  });

  it.each([
    ['bash -c', 'bash -c "git reset --hard"'],
    ['sh -c', 'sh -c "git reset --hard"'],
    ['powershell -Command', 'powershell -NoProfile -Command "git reset --hard"'],
    ['pwsh -c', 'pwsh -c "git reset --hard"'],
    ['cmd /c', 'cmd /c "git reset --hard"'],
    ['env', 'env FOO=1 git reset --hard'],
    ['sudo', 'sudo -u root git reset --hard'],
  ])('%s 套壳里的命令照样展开', (_label, command) => {
    expect(gitStatement(command)?.words).toEqual(['git', 'reset', '--hard']);
  });

  it.each([
    ['$()', 'echo $(git reset --hard)'],
    ['引号里的 $()', 'echo "$(git reset --hard)"'],
    ['反引号命令替换', 'echo `git reset --hard`'],
  ])('%s 里的命令也算一条语句', (_label, command) => {
    expect(gitStatement(command)?.words).toEqual(['git', 'reset', '--hard']);
  });

  it('PowerShell 的 -EncodedCommand 看不到内容，报拿不准', () => {
    expect(parseShellCommand('powershell -NoProfile -EncodedCommand ZWNobyBoaQ==').ambiguous).toBe(
      true,
    );
  });

  it('引号没闭合的整条命令报拿不准', () => {
    expect(parseShellCommand('echo "git reset --hard').ambiguous).toBe(true);
  });
});
