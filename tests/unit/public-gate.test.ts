import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import * as gateModule from '../../scripts/public-gate.mjs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

interface ScriptResult {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: Error;
}
interface ScriptCommand {
  script: string;
  args: string[];
}
type RunScript = (cwd: string, command: ScriptCommand) => ScriptResult;
interface GateDeps {
  cwd: string;
  username: string;
  runScript: RunScript;
  log: (line: string) => void;
}
interface GateApi {
  runPublicGate: (deps: GateDeps) => number;
}

const runPublicGate = (gateModule as unknown as GateApi).runPublicGate;
let repo: string;

function git(...args: string[]): void {
  execFileSync('git', args, { cwd: repo, stdio: 'pipe' });
}

function writeTracked(file: string, text = 'fixture\n'): void {
  mkdirSync(dirname(join(repo, file)), { recursive: true });
  writeFileSync(join(repo, file), text);
  git('add', '--', file);
}

function makeRunner(
  overrides: Partial<Record<ScriptCommand['script'], ScriptResult>> = {},
  username = 'GateUser',
): {
  calls: { cwd: string; command: ScriptCommand }[];
  exitCode: number;
  lines: string[];
} {
  const calls: { cwd: string; command: ScriptCommand }[] = [];
  const lines: string[] = [];
  const runScript: RunScript = (cwd, command) => {
    calls.push({ cwd, command });
    return overrides[command.script] ?? { status: 0, stdout: '', stderr: '' };
  };
  const exitCode = runPublicGate({
    cwd: repo,
    username,
    runScript,
    log: (line) => lines.push(line),
  });
  return { calls, exitCode, lines };
}

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'pa-public-gate-'));
  git('init', '--quiet');
  git('config', 'user.name', 'Public Gate Test');
  git('config', 'user.email', 'gate@example.invalid');
  writeTracked('README.md', 'clean fixture\n');
  git('commit', '--quiet', '-m', 'fixture');
});

afterEach(() => {
  rmSync(repo, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
});

describe('公开门禁', () => {
  it('全部干净时六项都过并退出 0，且直接调用三个现有脚本', () => {
    const { calls, exitCode, lines } = makeRunner();
    expect(exitCode).toBe(0);
    expect(lines).toEqual([
      '过：令牌和私钥',
      '过：私人路径',
      '过：被跟踪的用户数据',
      '过：超过 5 MB 的跟踪文件',
      '过：既未跟踪也未忽略的文件',
      '过：许可证清单',
    ]);
    expect(calls.map(({ command }) => [command.script, command.args])).toEqual([
      ['scan-secrets.mjs', ['--target', repo]],
      ['check-private-paths.mjs', [repo]],
      ['third-party-licenses.mjs', ['--check']],
    ]);
    expect(calls.every(({ cwd }) => cwd === repo)).toBe(true);
  });

  it('令牌和私钥脚本失败时列出文件行号并退出 1', () => {
    const { exitCode, lines } = makeRunner({
      'scan-secrets.mjs': {
        status: 1,
        stdout: 'secret.txt:2: 疑似令牌\n  [已脱敏]',
        stderr: '',
      },
    });
    expect(exitCode).toBe(1);
    expect(lines[0]).toBe('不过：令牌和私钥');
    expect(lines).toContain('  - secret.txt:2: 疑似令牌\n  [已脱敏]');
  });

  it('私人路径脚本失败时列出具体路径', () => {
    const { exitCode, lines } = makeRunner({
      'check-private-paths.mjs': {
        status: 1,
        stdout: '',
        stderr: 'docs/private.md:4: 出现私人工作区路径\n私人路径检查没过：1 处',
      },
    });
    expect(exitCode).toBe(1);
    expect(lines[1]).toBe('不过：私人路径');
    expect(lines[2]).toContain('docs/private.md:4: 出现私人工作区路径');
  });

  it('补充检查跟踪文件里的本机用户目录并带行号', () => {
    writeTracked('docs/location.md', 'first\nC:\\Users\\GateUser\\project\n');
    const { exitCode, lines } = makeRunner();
    expect(exitCode).toBe(1);
    expect(lines[1]).toBe('不过：私人路径');
    expect(lines).toContain('  - docs/location.md:2: 出现本机用户目录');
  });

  it('本机用户目录也识别斜杠、大小写和 JSON 转义写法', () => {
    writeTracked(
      'docs/location.json',
      '{"path":"c:/users/gateuser/project","escaped":"C:\\\\Users\\\\GateUser\\\\project"}\n',
    );
    const { exitCode, lines } = makeRunner();
    expect(exitCode).toBe(1);
    expect(lines).toContain('  - docs/location.json:1: 出现本机用户目录');
  });

  it('不把未跟踪或别的用户的本机路径混进门禁', () => {
    writeFileSync(join(repo, 'untracked.txt'), 'C:\\Users\\GateUser\\project\n');
    writeTracked('other-user.txt', 'C:\\Users\\SomeoneElse\\project\n');
    const { exitCode, lines } = makeRunner();
    expect(exitCode).toBe(1);
    expect(lines[1]).toBe('过：私人路径');
    expect(lines[4]).toBe('不过：既未跟踪也未忽略的文件');
    expect(lines).toContain('  - untracked.txt');
  });

  it('本机用户名的 8.3 短名写法也算本机用户目录', () => {
    writeTracked('docs/short-name.md', 'C:\\Users\\GATEUS~1\\project\n');
    const { exitCode, lines } = makeRunner({}, 'GateUserLongName');
    expect(exitCode).toBe(1);
    expect(lines[1]).toBe('不过：私人路径');
    expect(lines).toContain('  - docs/short-name.md:1: 出现本机用户目录');
  });

  it('别的账户的 8.3 短名不算本机用户目录', () => {
    writeTracked('docs/other-short.md', 'C:\\Users\\OTHERU~1\\project\n');
    const { exitCode, lines } = makeRunner({}, 'GateUserLongName');
    expect(exitCode).toBe(0);
    expect(lines[1]).toBe('过：私人路径');
  });

  it('跟踪的用户数据目录和数据库文件全部列出', () => {
    for (const file of [
      '运行数据/state.json',
      'nested/数据/export.csv',
      'cache.DB',
      'nested/db.SQLITE',
    ]) {
      writeTracked(file);
    }
    const { exitCode, lines } = makeRunner();
    expect(exitCode).toBe(1);
    expect(lines[2]).toBe('不过：被跟踪的用户数据');
    for (const file of [
      '运行数据/state.json',
      'nested/数据/export.csv',
      'cache.DB',
      'nested/db.SQLITE',
    ]) {
      expect(lines).toContain('  - ' + file);
    }
  });

  it('超过 5 MB 的跟踪文件列出大小，刚好 5 MB 不报', () => {
    writeTracked('exact.bin');
    truncateSync(join(repo, 'exact.bin'), 5 * 1024 * 1024);
    writeTracked('large.bin');
    truncateSync(join(repo, 'large.bin'), 5 * 1024 * 1024 + 1);
    const { exitCode, lines } = makeRunner();
    expect(exitCode).toBe(1);
    expect(lines[3]).toBe('不过：超过 5 MB 的跟踪文件');
    expect(lines).toContain('  - large.bin：5242881 字节（超过 5 MB）');
    expect(lines.some((line) => line.includes('exact.bin'))).toBe(false);
  });

  it('既没跟踪也没被忽略的文件列出，被忽略的不列', () => {
    writeFileSync(join(repo, '.gitignore'), 'ignored.txt\n');
    git('add', '--', '.gitignore');
    writeFileSync(join(repo, 'ignored.txt'), 'ignored\n');
    writeFileSync(join(repo, 'scratch.txt'), 'untracked\n');
    const { exitCode, lines } = makeRunner();
    expect(exitCode).toBe(1);
    expect(lines[4]).toBe('不过：既未跟踪也未忽略的文件');
    expect(lines).toContain('  - scratch.txt');
    expect(lines.some((line) => line.includes('ignored.txt'))).toBe(false);
  });

  it('许可证清单过期时列出差异并退出 1', () => {
    const { exitCode, lines } = makeRunner({
      'third-party-licenses.mjs': {
        status: 1,
        stdout: '',
        stderr: '清单已过期\n+ 清单缺少：example@1.0.0',
      },
    });
    expect(exitCode).toBe(1);
    expect(lines[5]).toBe('不过：许可证清单');
    expect(lines[6]).toContain('+ 清单缺少：example@1.0.0');
  });

  it('现有脚本启动失败时不会误报为过', () => {
    const { exitCode, lines } = makeRunner({
      'scan-secrets.mjs': {
        status: null,
        stdout: '',
        stderr: '',
        error: new Error('spawn failed'),
      },
    });
    expect(exitCode).toBe(1);
    expect(lines[0]).toBe('不过：令牌和私钥');
    expect(lines).toContain('  - spawn failed');
  });
});
