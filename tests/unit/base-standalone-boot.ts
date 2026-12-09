import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { taskMcpPipeName } from '@feng/contracts';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));

/**
 * 起一个真基座要跑仓库里的源码：基座是 commonjs 风格的无扩展名 import，node 直接跑不起来，
 * 所以在临时目录里放一个 .ts 加载钩子（用仓库里现成的 esbuild 转一遍），跑真实源码，
 * 不写 dist、也不复制 node_modules。
 */
export function createBaseBootDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'feng-base-pipe-boot-'));
  writeFileSync(join(dir, '启动.cjs'), bootScript(), 'utf8');
  return dir;
}

function bootScript(): string {
  const esbuild = JSON.stringify(join(repoRoot, 'node_modules/esbuild'));
  const mainTs = JSON.stringify(join(repoRoot, 'apps/base/src/main.ts'));
  return [
    "const fs = require('node:fs');",
    "const path = require('node:path');",
    "const Module = require('node:module');",
    `const { transformSync } = require(${esbuild});`,
    '// 源码里相对 import 不带扩展名：按 .ts、/index.ts 补一遍，跟 tsc 的解析一致。',
    'const resolveFilename = Module._resolveFilename;',
    'Module._resolveFilename = function (request, parent, isMain, options) {',
    '  try {',
    '    return resolveFilename.call(this, request, parent, isMain, options);',
    '  } catch (error) {',
    "    if (!request.startsWith('.') || parent === undefined || typeof parent.filename !== 'string') {",
    '      throw error;',
    '    }',
    '    const base = path.resolve(path.dirname(parent.filename), request);',
    "    for (const suffix of ['.ts', path.sep + 'index.ts']) {",
    '      if (fs.existsSync(base + suffix)) {',
    '        return base + suffix;',
    '      }',
    '    }',
    '    throw error;',
    '  }',
    '};',
    "require.extensions['.ts'] = function (module, filename) {",
    "  const { code } = transformSync(fs.readFileSync(filename, 'utf8'), {",
    "    loader: 'ts',",
    "    format: 'cjs',",
    "    target: 'node22',",
    '    sourcefile: filename,',
    '  });',
    '  module._compile(code, filename);',
    '};',
    '// Windows 上 Node 没法把 SIGTERM 当信号投给子进程（kill 直接终止进程，处理函数根本不会跑），',
    '// 由同一进程按 SIGTERM 事件触发同一个处理函数；别的平台照常发真信号。',
    'process.stdin.setEncoding("utf8");',
    'process.stdin.on("data", (chunk) => {',
    '  if (chunk.includes("SIGTERM")) {',
    '    process.emit("SIGTERM", "SIGTERM");',
    '  }',
    '});',
    'process.stdin.resume();',
    `require(${mainTs});`,
    '',
  ].join('\n');
}

export interface BaseProcess {
  readonly child: ChildProcess;
  /** 子进程写到 stdout/stderr 的全部文字。 */
  readonly text: () => string;
  readonly exited: Promise<number | null>;
}

interface SpawnBaseOptions {
  readonly bootDir: string;
  readonly tmp: string;
  readonly dataDir: string;
  readonly env?: Record<string, string>;
}

/** 起一个单独跑的基座：数据文件夹由调用方给，环境变量可以再补（比如管道名）。 */
export function spawnStandaloneBase(options: SpawnBaseOptions): BaseProcess {
  return spawnBase(options, true);
}

/** 起一个由外壳带起的基座（不带 --standalone）：和外壳传的参数一致，管道名可由环境变量给。 */
export function spawnShellBase(options: SpawnBaseOptions): BaseProcess {
  return spawnBase(options, false);
}

export interface BaseChildEnvOptions {
  /** 调用方要补的环境变量，比如自己那条临时管道名。 */
  readonly env?: Record<string, string>;
  /** 继承来的环境变量，默认 process.env；测试里可以给一份假的，不碰真进程环境。 */
  readonly inherited?: NodeJS.ProcessEnv;
}

/**
 * 交给基座子进程的环境变量：外层会话里的 FENG_DATA_DIR、FENG_MCP_PIPE 一律不带下去。
 * 风命令行带着 FENG_DATA_DIR=用户真数据文件夹，会话里跑的单测就把它继承了下来，
 * 基座照它算管道名、还把地址文件写进那个文件夹，于是占掉了真数据文件夹的任务中心管道
 * （2026-12-03 查出来的：守卫探到「后台在跑」拒写，风命令行连上一个空的任务中心）。
 * 管道名默认每个基座自己随机起一个；调用方显式给了（env.FENG_MCP_PIPE）就用调用方的。
 */
export function baseChildEnv(options: BaseChildEnvOptions = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...(options.inherited ?? process.env) };
  delete env['FENG_DATA_DIR'];
  delete env['FENG_MCP_PIPE'];
  delete env['FENG_BUNDLE_ROOT'];
  delete env['FENG_TEST_PLUGINS'];
  delete env['FENG_PLUGIN_HOST'];
  Object.assign(env, options.env);
  const pipe = env['FENG_MCP_PIPE'];
  if (typeof pipe !== 'string' || pipe.trim() === '') {
    env['FENG_MCP_PIPE'] = taskMcpPipeName(`测试基座-${Date.now()}-${Math.random()}`);
  }
  return env;
}

function spawnBase(options: SpawnBaseOptions, standalone: boolean): BaseProcess {
  mkdirSync(join(options.dataDir, '设置'), { recursive: true });
  const env = baseChildEnv({
    inherited: process.env,
    ...(options.env === undefined ? {} : { env: options.env }),
  });
  const child = spawn(
    process.execPath,
    [
      join(options.bootDir, '启动.cjs'),
      ...(standalone ? ['--standalone'] : []),
      '--data-dir',
      options.dataDir,
      '--settings-dir',
      join(options.dataDir, '设置'),
      '--plugin-data-dir',
      join(options.dataDir, '插件数据'),
      '--program-root',
      join(options.tmp, '程序'),
    ],
    { cwd: options.tmp, env, stdio: ['pipe', 'pipe', 'pipe'] },
  );
  const logs: string[] = [];
  child.stdout?.on('data', (chunk: Buffer) => logs.push(chunk.toString()));
  child.stderr?.on('data', (chunk: Buffer) => logs.push(chunk.toString()));
  const exited = new Promise<number | null>((resolve) => {
    child.once('exit', (code) => resolve(code));
  });
  return { child, text: () => logs.join(''), exited };
}

/** Windows 上投不了真信号：由启动钩子照 stdin 里的 SIGTERM 触发同一个处理函数。 */
export async function stopBase(base: BaseProcess): Promise<number | null> {
  if (process.platform === 'win32') {
    base.child.stdin?.write('SIGTERM\n');
  } else {
    base.child.kill('SIGTERM');
  }
  const stopTimeoutMs = 5000;
  let timer: NodeJS.Timeout | undefined;
  const timedOut = Symbol('timedOut');
  const result = await Promise.race([
    base.exited,
    new Promise<typeof timedOut>((resolve) => {
      timer = setTimeout(() => resolve(timedOut), stopTimeoutMs);
    }),
  ]);
  if (timer !== undefined) clearTimeout(timer);
  if (result !== timedOut) return result;
  // 5 秒没退：按进程树强杀，不留在后台。
  const pid = base.child.pid;
  if (pid !== undefined) {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
      });
    } else {
      base.child.kill('SIGKILL');
    }
  }
  return await Promise.race([
    base.exited,
    new Promise<null>((resolve) => setTimeout(() => resolve(null), 2000).unref()),
  ]);
}
