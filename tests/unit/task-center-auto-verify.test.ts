import { spawn as nodeSpawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

interface VerifyResult {
  pass: boolean;
  output: string;
}

interface ExecResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

interface ExecCapability {
  run: (
    command: string,
    args: readonly string[],
    options?: { readonly cwd?: string; readonly timeoutMs?: number },
  ) => Promise<ExecResult>;
}

interface AutoVerifyModule {
  bindVerifyExec: (exec: ExecCapability | null) => void;
  commandsIn: (text: unknown, allowed?: readonly (readonly string[])[]) => string[][];
  runVerify: (
    task: Record<string, unknown>,
    options?: Record<string, unknown>,
  ) => Promise<VerifyResult>;
}

const moduleUrl = new URL('../../plugins/task-board/server/auto-verify.mjs', import.meta.url).href;
const { bindVerifyExec, commandsIn, runVerify } = (await import(
  moduleUrl
)) as unknown as AutoVerifyModule;

/** 单测自己造一个受控执行器：真实走子进程，但实现和基座的 exec.run 对齐（cwd、超时、windowsHide）。 */
function testExec(): ExecCapability {
  return {
    run(command, args, options = {}) {
      return new Promise<ExecResult>((resolve) => {
        let child;
        try {
          child = nodeSpawn(command, [...args], {
            cwd: options.cwd,
            windowsHide: true,
            stdio: ['ignore', 'pipe', 'pipe'],
          });
        } catch (error) {
          resolve({ code: -1, stdout: '', stderr: String(error), timedOut: false });
          return;
        }
        let stdout = '';
        let stderr = '';
        let timedOut = false;
        let settled = false;
        const timer = setTimeout(
          () => {
            timedOut = true;
            child.kill();
          },
          typeof options.timeoutMs === 'number' ? options.timeoutMs : 10 * 60 * 1000,
        );
        const finish = (code: number | null) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve({ code, stdout, stderr, timedOut });
        };
        child.stdout?.on('data', (chunk) => {
          stdout += String(chunk);
        });
        child.stderr?.on('data', (chunk) => {
          stderr += String(chunk);
        });
        child.on('error', (error) => {
          stderr += String(error);
          finish(-1);
        });
        child.on('close', (code) => {
          finish(typeof code === 'number' ? code : -1);
        });
      });
    },
  };
}

// 服务端插件不自己引 child_process：执行器由入口注入，单测也照这条路把假执行器绑进来。
bindVerifyExec(testExec());

// 测试自己建的临时目录：每个用例一个工作副本，跑完自己删。
const root = mkdtempSync(join(tmpdir(), 'feng-auto-verify-'));
let counter = 0;

function worktree(): string {
  counter += 1;
  const dir = join(root, 'f' + String(counter));
  mkdirSync(dir, { recursive: true });
  return dir;
}

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

function task(verify: string, workspace: string | null = null): Record<string, unknown> {
  return {
    id: 'task-1',
    title: '改登录页',
    verify,
    repoPath: 'D:/主仓',
    workspace: workspace === null ? null : { path: workspace },
  };
}

describe('任务中心：在工作副本里重跑验收命令', () => {
  it('只抽反引号里和以白名单前缀开头的命令，说明字和别的命令不要', () => {
    const text = [
      '验收：`npx vitest run tests/unit/a.test.ts` 全过',
      '`rm -rf 副本` 和 `git push` 不算',
      'npx pnpm run typecheck 过',
      '`node --check ok.js` 也行',
    ].join('\n');
    expect(commandsIn(text)).toEqual([
      ['npx', 'vitest', 'run', 'tests/unit/a.test.ts'],
      ['npx', 'pnpm', 'run', 'typecheck'],
      ['node', '--check', 'ok.js'],
    ]);
    expect(commandsIn('全过就行，看截图')).toEqual([]);
  });

  it('白名单外的命令不跑：卡上写了也当没写', async () => {
    const dir = worktree();
    writeFileSync(join(dir, 'marker.txt'), '还在');
    const verify = "`node -e \"require('fs').rmSync('marker.txt')\"`；`git commit -m 提交`";
    const result = await runVerify(task(verify, dir));
    expect(result.pass).toBe(false);
    expect(result.output).toContain('没抽到');
    expect(existsSync(join(dir, 'marker.txt'))).toBe(true);
  });

  it('没有工作副本就返回不跑，主仓位置再全也不在主仓里跑', async () => {
    const result = await runVerify(task('`npx vitest run tests/unit/a.test.ts`'));
    expect(result.pass).toBe(false);
    expect(result.output).toContain('工作副本');
  });

  it('白名单检查在副本里跑过就返回 pass', async () => {
    const dir = worktree();
    writeFileSync(join(dir, 'ok.js'), 'const ok = 1;\n');
    const result = await runVerify(task('`node --check ok.js`', dir));
    expect(result.pass).toBe(true);
    expect(result.output).toContain('通过：node --check ok.js');
  });

  it('检查报错就返回不通过，写清哪条没过', async () => {
    const dir = worktree();
    writeFileSync(join(dir, 'bad.js'), 'const = ;\n');
    const result = await runVerify(task('`node --check bad.js`', dir));
    expect(result.pass).toBe(false);
    expect(result.output).toContain('不通过：node --check bad.js');
  });

  it('到点停：超时返回失败，把卡住的进程收掉', async () => {
    const dir = worktree();
    const verify = '`node -e "setTimeout(() => {}, 60000)"`';
    const result = await runVerify(task(verify, dir), {
      allowed: [['node', '-e']],
      timeoutMs: 500,
    });
    expect(result.pass).toBe(false);
    expect(result.output).toContain('到点停');
  });
});
