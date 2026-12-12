// 风起的命令拿到的标准输入：读 stdin 的程序要立刻拿到 EOF，python -、cat 才不会挂住会话。
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createLocalShellOperations } from './bash.ts';

// 挂住的命令会一直等到超时被杀、退出码不是 0，所以只要求它在超时前自己结束；超时给宽：机器忙时 Git Bash 起一次要好几秒
// （12-11 交回核对 24 份单测并跑时，原来的 4 秒超时把没挂住的 cat 判成了失败）。
const EXEC_TIMEOUT_MS = 30_000;

// 本机 PATH 里不一定有 bash；有 Git Bash 时用它的绝对路径，连真的 bash 一起验。
const 真Bash =
  spawnSync('bash', ['--version'], { stdio: 'ignore' }).status === 0
    ? 'bash'
    : ['C:\\Program Files\\Git\\bin\\bash.exe', 'C:\\Program Files\\Git\\usr\\bin\\bash.exe'].find(
        (path) => existsSync(path),
      );

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempFile(name: string, content: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'feng-stdin-test-'));
  tempDirs.push(dir);
  const file = join(dir, name);
  writeFileSync(file, content);
  return file;
}

/** 假 shell：把风给它的脚本参数与标准输入原样回报。 */
function fakeShell(): string {
  return tempFile(
    'shell.cjs',
    [
      "const fs = require('node:fs');",
      'let stdin = "";',
      "try { stdin = fs.readFileSync(0, 'utf8'); } catch {}",
      "const arg = process.argv[2] || '';",
      "const source = arg && fs.existsSync(arg) ? fs.readFileSync(arg, 'utf8') : '';",
      'console.log(JSON.stringify({ stdin, arg, source }));',
    ].join('\n'),
  );
}

async function runFakeShell(transport: 'argv' | 'stdin', command: string) {
  const shell = fakeShell();
  const config =
    transport === 'stdin'
      ? { shell: process.execPath, args: [shell], commandTransport: 'stdin' as const }
      : { shell: process.execPath, args: [shell] };
  const ops = createLocalShellOperations('fake', () => config);
  let output = '';
  const result = await ops.exec(command, process.cwd(), {
    onData: (chunk) => {
      output += chunk.toString('utf8');
    },
    timeout: EXEC_TIMEOUT_MS,
  });
  expect(result.exitCode).toBe(0);
  return JSON.parse(output) as { stdin: string; arg: string; source: string };
}

describe('风起的命令拿到的标准输入', () => {
  it(
    '命令行作参数给 shell：标准输入直接忽略，读它的命令拿到空输入',
    async () => {
      const seen = await runFakeShell('argv', 'echo READY; cat');
      expect(seen.stdin).toBe('');
      expect(seen.source).toBe('');
    },
    EXEC_TIMEOUT_MS + 15_000,
  );

  it(
    '命令经 stdin 给 shell：脚本走临时文件，子进程的标准输入立刻 EOF',
    async () => {
      const seen = await runFakeShell('stdin', 'echo READY; cat');
      expect(seen.arg).toContain('command.sh');
      expect(seen.source).toBe('echo READY; cat');
      expect(seen.stdin).toBe('');
    },
    EXEC_TIMEOUT_MS + 15_000,
  );

  it.skipIf(真Bash === undefined)(
    '真 bash：读标准输入的 cat 几秒内结束，读不到脚本文本',
    async () => {
      const ops = createLocalShellOperations('bash', () => ({
        shell: 真Bash!,
        args: ['-s'],
        commandTransport: 'stdin' as const,
      }));
      let output = '';
      const started = Date.now();
      const result = await ops.exec('cat', process.cwd(), {
        onData: (chunk) => {
          output += chunk.toString('utf8');
        },
        timeout: EXEC_TIMEOUT_MS,
      });
      expect(result.exitCode).toBe(0);
      expect(output.trim()).toBe('');
      expect(Date.now() - started).toBeLessThan(EXEC_TIMEOUT_MS);
    },
    EXEC_TIMEOUT_MS + 15_000,
  );
});
