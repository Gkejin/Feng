import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { TOKEN_HEADER, type BaseRuntimeAddress } from '@feng/contracts';
import { runtimeAddressPath } from './data-dir';
import { BASE_VERSION } from './version';

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));

// 基座源码是 commonjs 风格的无扩展名 import，node 直接跑不起来；临时目录里放一个 .ts 加载钩子
// （用仓库里现成的 esbuild 转一遍，和 dist 里那份是同一种写法），跑的是仓库里的真实源码，
// 不写 dist、也不复制 node_modules。
let bootDir = '';
const tempDirs: string[] = [];
const children: ChildProcess[] = [];

beforeAll(() => {
  bootDir = mkdtempSync(join(tmpdir(), 'feng-base-standalone-boot-'));
  writeFileSync(join(bootDir, '启动.cjs'), bootScript(), 'utf8');
}, 120_000);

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

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForAddress(
  file: string,
  child: ChildProcess,
  logs: () => string,
): Promise<BaseRuntimeAddress> {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`基座没起来就退了（退出码 ${String(child.exitCode)}）：${logs()}`);
    }
    try {
      return JSON.parse(readFileSync(file, 'utf8')) as BaseRuntimeAddress;
    } catch {
      await sleep(100);
    }
  }
  throw new Error(`限时内没读到基座地址文件 ${file}：${logs()}`);
}

describe('基座单独启动', () => {
  it('裸起基座：地址写进运行时文件，带令牌查得到版本，SIGTERM 后端口关掉、地址文件删掉', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'feng-base-standalone-'));
    tempDirs.push(tmp);
    const dataDir = join(tmp, '数据');
    mkdirSync(join(dataDir, '设置'), { recursive: true });
    const env: NodeJS.ProcessEnv = { ...process.env };
    delete env['FENG_BUNDLE_ROOT'];
    delete env['FENG_TEST_PLUGINS'];
    delete env['FENG_PLUGIN_HOST'];
    const child = spawn(
      process.execPath,
      [
        join(bootDir, '启动.cjs'),
        '--standalone',
        '--data-dir',
        dataDir,
        '--settings-dir',
        join(dataDir, '设置'),
        '--plugin-data-dir',
        join(dataDir, '插件数据'),
        '--program-root',
        join(tmp, '程序'),
      ],
      { cwd: tmp, env, stdio: ['pipe', 'pipe', 'pipe'] },
    );
    children.push(child);
    const logs: string[] = [];
    child.stdout?.on('data', (chunk: Buffer) => logs.push(chunk.toString()));
    child.stderr?.on('data', (chunk: Buffer) => logs.push(chunk.toString()));
    const text = (): string => logs.join('');
    const exited = new Promise<number | null>((resolve) => {
      child.once('exit', (code) => resolve(code));
    });

    const addressFile = runtimeAddressPath(dataDir);
    const address = await waitForAddress(addressFile, child, text);

    expect(address.port).toBeGreaterThan(0);
    expect(address.token).toMatch(/^[0-9a-f]{64}$/);
    expect(address.pid).toBe(child.pid);
    expect(address.version).toBe(BASE_VERSION);
    expect(Number.isNaN(Date.parse(address.startedAt))).toBe(false);

    const url = `http://127.0.0.1:${String(address.port)}/version`;
    const authorized = await fetch(url, { headers: { [TOKEN_HEADER]: address.token } });
    expect(authorized.status).toBe(200);
    expect(await authorized.json()).toEqual({ version: BASE_VERSION });

    // 没有令牌的请求一律 401，地址文件里的令牌就是唯一的钥匙。
    const anonymous = await fetch(url, { signal: AbortSignal.timeout(5_000) });
    expect(anonymous.status).toBe(401);

    if (process.platform === 'win32') {
      child.stdin?.write('SIGTERM\n');
    } else {
      child.kill('SIGTERM');
    }
    expect(await exited).toBe(0);

    // 端口关了：再连会被拒。
    await expect(fetch(url, { signal: AbortSignal.timeout(5_000) })).rejects.toThrow();
    // 地址文件跟着删掉，下一个进程不会读到已经连不上的地址。
    expect(() => readFileSync(addressFile, 'utf8')).toThrow();
  }, 60_000);

  afterEach(() => {
    for (const child of children.splice(0)) {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGKILL');
      }
    }
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  afterAll(() => {
    if (bootDir !== '') {
      rmSync(bootDir, { recursive: true, force: true });
      bootDir = '';
    }
  });
});
