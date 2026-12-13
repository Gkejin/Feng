import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { TOKEN_HEADER, taskMcpPipeName, type BaseRuntimeAddress } from '@feng/contracts';
import { runtimeAddressPath } from './data-dir';
import { instanceLockPath } from './single-instance';
import { BASE_VERSION } from './version';

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));
const repoVersion = (
  JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')) as { version: string }
).version;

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
  accept: (address: BaseRuntimeAddress) => boolean = () => true,
): Promise<BaseRuntimeAddress> {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`基座没起来就退了（退出码 ${String(child.exitCode)}）：${logs()}`);
    }
    try {
      const address = JSON.parse(readFileSync(file, 'utf8')) as BaseRuntimeAddress;
      if (accept(address)) {
        return address;
      }
    } catch {
      // 还没写出来，接着等。
    }
    await sleep(100);
  }
  throw new Error(`限时内没读到基座地址文件 ${file}：${logs()}`);
}

interface BaseProcess {
  readonly child: ChildProcess;
  readonly text: () => string;
  readonly exited: Promise<number | null>;
}

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'feng-base-standalone-'));
  tempDirs.push(dir);
  return dir;
}

/** 起一个真的基座进程：跑的是仓库里的源码，数据文件夹由调用方给。 */
function spawnBase(tmp: string, dataDir: string): BaseProcess {
  mkdirSync(join(dataDir, '设置'), { recursive: true });
  // 单独跑的基座会自己开任务中心管道，同一台电脑上只能有一条：每个测试基座给一个自己的管道名，
  // 免得和本机正开着的风抢，也免得同一份测试里两个基座互抢（管道被占时基座以 0 退出）。
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    FENG_MCP_PIPE: taskMcpPipeName(`standalone-test-${Date.now()}-${Math.random()}`),
  };
  // 继承来的 FENG_DATA_DIR 不带下去：风命令行里跑单测时它指向用户真数据文件夹，基座会照它
  // 把地址文件写进那个文件夹、管道名也算成真数据文件夹的，占掉真的任务中心管道（2026-12-03 查出来的）。
  delete env['FENG_DATA_DIR'];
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
  const exited = new Promise<number | null>((resolve) => {
    child.once('exit', (code) => resolve(code));
  });
  return { child, text: () => logs.join(''), exited };
}

/** Windows 上投不了真信号：由启动钩子照 stdin 里的 SIGTERM 触发同一个处理函数。 */
async function stopBase(base: BaseProcess): Promise<number | null> {
  if (process.platform === 'win32') {
    base.child.stdin?.write('SIGTERM\n');
  } else {
    base.child.kill('SIGTERM');
  }
  return await base.exited;
}

async function fetchVersionStatus(address: BaseRuntimeAddress): Promise<number> {
  const response = await fetch(`http://127.0.0.1:${String(address.port)}/version`, {
    headers: { [TOKEN_HEADER]: address.token },
    signal: AbortSignal.timeout(10_000),
  });
  return response.status;
}

/** 起个空进程等它退，拿一个确定已经死掉的 pid。 */
async function exitedPid(): Promise<number> {
  const child = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' });
  const pid = child.pid;
  if (pid === undefined) {
    throw new Error('没拿到子进程 pid');
  }
  await new Promise<void>((resolve) => child.once('exit', () => resolve()));
  return pid;
}

describe('基座单独启动', () => {
  it('裸起基座：地址写进运行时文件，带令牌查得到版本，SIGTERM 后端口关掉、地址文件删掉', async () => {
    const tmp = makeTempDir();
    const dataDir = join(tmp, '数据');
    const base = spawnBase(tmp, dataDir);
    const { child, text } = base;

    const addressFile = runtimeAddressPath(dataDir);
    const address = await waitForAddress(addressFile, child, text);

    expect(address.port).toBeGreaterThan(0);
    expect(address.token).toMatch(/^[0-9a-f]{64}$/);
    expect(address.pid).toBe(child.pid);
    expect(address.version).toBe(BASE_VERSION);
    expect(address.version).toBe(repoVersion);
    // 程序目录就是启动时传入的基座入口目录（shell 的 --program-root），正斜杠、小写盘符。
    const expectedProgramRoot = join(tmp, '程序')
      .replace(/\\/gu, '/')
      .replace(/^([A-Za-z]):/u, (_, drive: string) => `${drive.toLowerCase()}:`);
    expect(address.programRoot.replace(/\\/gu, '/')).toBe(expectedProgramRoot);
    expect(address.programRoot).not.toMatch(/\\/u);
    expect(Number.isNaN(Date.parse(address.startedAt))).toBe(false);

    const url = `http://127.0.0.1:${String(address.port)}/version`;
    const authorized = await fetch(url, { headers: { [TOKEN_HEADER]: address.token } });
    expect(authorized.status).toBe(200);
    expect(await authorized.json()).toEqual({ version: BASE_VERSION });

    // 没有令牌的请求一律 401，地址文件里的令牌就是唯一的钥匙。
    const anonymous = await fetch(url, { signal: AbortSignal.timeout(5_000) });
    expect(anonymous.status).toBe(401);

    expect(await stopBase(base)).toBe(0);

    // 端口关了：再连会被拒。
    await expect(fetch(url, { signal: AbortSignal.timeout(5_000) })).rejects.toThrow();
    // 地址文件跟着删掉，下一个进程不会读到已经连不上的地址。
    expect(() => readFileSync(addressFile, 'utf8')).toThrow();
  }, 60_000);

  it('同一数据文件夹起第二个基座：第二个打印已有实例的地址后以 0 退出，第一个继续服务', async () => {
    const tmp = makeTempDir();
    const dataDir = join(tmp, '数据');
    const first = spawnBase(tmp, dataDir);
    const firstAddress = await waitForAddress(runtimeAddressPath(dataDir), first.child, first.text);

    const second = spawnBase(tmp, dataDir);
    // 第二个不开库：读完锁和地址就退，退出码 0。
    expect(await second.exited).toBe(0);
    // 打印的是已有实例的地址（端口），别人照它就能找到基座。
    expect(second.text()).toContain(String(firstAddress.port));

    // 第一个照旧服务，地址文件还是它写的那份。
    expect(await fetchVersionStatus(firstAddress)).toBe(200);
    expect(readFileSync(runtimeAddressPath(dataDir), 'utf8')).toContain(firstAddress.token);
    expect(await stopBase(first)).toBe(0);
  }, 60_000);

  it('不同数据文件夹的两个基座能并存，各服各的', async () => {
    const tmp = makeTempDir();
    const dataA = join(tmp, '数据甲');
    const dataB = join(tmp, '数据乙');
    const first = spawnBase(tmp, dataA);
    const second = spawnBase(tmp, dataB);
    const [addressA, addressB] = await Promise.all([
      waitForAddress(runtimeAddressPath(dataA), first.child, first.text),
      waitForAddress(runtimeAddressPath(dataB), second.child, second.text),
    ]);

    expect(addressA.pid).toBe(first.child.pid);
    expect(addressB.pid).toBe(second.child.pid);
    expect(addressA.port).not.toBe(addressB.port);
    expect(await fetchVersionStatus(addressA)).toBe(200);
    expect(await fetchVersionStatus(addressB)).toBe(200);
    expect(await stopBase(first)).toBe(0);
    expect(await stopBase(second)).toBe(0);
  }, 90_000);

  it('旧锁的 pid 已经死了：新实例清掉旧锁和旧地址后接管', async () => {
    const tmp = makeTempDir();
    const dataDir = join(tmp, '数据');
    const deadPid = await exitedPid();
    const lockFile = instanceLockPath(dataDir);
    const addressFile = runtimeAddressPath(dataDir);
    mkdirSync(dirname(lockFile), { recursive: true });
    writeFileSync(
      lockFile,
      `${JSON.stringify({ pid: deadPid, startedAt: new Date().toISOString() })}\n`,
      'utf8',
    );
    writeFileSync(
      addressFile,
      `${JSON.stringify({
        port: 1,
        token: 'f'.repeat(64),
        pid: deadPid,
        version: '0.0.0-旧',
        startedAt: new Date().toISOString(),
      })}\n`,
      'utf8',
    );

    const base = spawnBase(tmp, dataDir);
    // 只认这一趟写出来的地址，旧地址留着也不算。
    const address = await waitForAddress(
      addressFile,
      base.child,
      base.text,
      (candidate) => candidate.pid === base.child.pid,
    );
    expect(address.pid).toBe(base.child.pid);
    expect(address.port).not.toBe(1);
    expect(await fetchVersionStatus(address)).toBe(200);
    // 锁换成新实例的。
    const lock = JSON.parse(readFileSync(lockFile, 'utf8')) as { pid?: unknown };
    expect(lock.pid).toBe(base.child.pid);
    expect(await stopBase(base)).toBe(0);
  }, 60_000);

  afterEach(() => {
    for (const child of children.splice(0)) {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGKILL');
      }
    }
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  });

  afterAll(() => {
    if (bootDir !== '') {
      rmSync(bootDir, { recursive: true, force: true });
      bootDir = '';
    }
  });
});
