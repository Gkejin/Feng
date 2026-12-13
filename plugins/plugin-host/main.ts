/**
 * 插件宿主进程入口（M4-隔2/隔3）：由基座的 utility-process-host 用 child_process.fork
 * 拉起，Node 24 直接执行这份 TS（type stripping），不依赖构建产物。
 *
 * 宿主内跑插件的 server 入口，给插件一套本地 ctx 与 resources：
 * 能本地做的（定时器、文件、端口、事件订阅）就本地做，进程被 kill 时随进程一起消失；
 * 必须回基座的（ctx.emit 的广播、ctx.provide 的服务注册）转成 host/event / host/request
 * 消息，只传可结构化克隆的数据。
 */
import { execFile, spawn } from 'node:child_process';
import { existsSync, realpathSync, statSync } from 'node:fs';
import {
  access,
  copyFile as copyFileFs,
  cp as cpFs,
  lstat,
  mkdir as mkdirFs,
  open,
  readFile,
  readdir,
  realpath as realpathFs,
  rename as renameFs,
  rm as rmFs,
  stat,
  symlink as symlinkFs,
  writeFile,
} from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { createServer, type Server } from 'node:net';
import { basename, isAbsolute, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { format } from 'node:util';

// 宿主进程单独 fork，目录里没有自己的 node_modules 链接；协议常量与能力边界
// 与 apps/base/src/kernel/capabilities.ts 同一份口径，但不 import 包或构建产物。
const HOST_EVENT = 'host/event';
const HOST_READY = 'host/ready';
const HOST_REQUEST = 'host/request';
const HOST_RESPONSE = 'host/response';
const HOST_ERROR_NO_SERVICE = 'NO_SUCH_SERVICE';
const HOST_ERROR_UNCLONEABLE = 'UNCLONEABLE_ARGUMENT';
const EXEC_OUTPUT_LIMIT_BYTES = 1024 * 1024;
/** 与 capabilities.ts 的 CAP_FS_READ_LIMIT_BYTES 同一口径：一次读整个文件的默认上限 64 MB。 */
const FS_READ_LIMIT_BYTES = 64 * 1024 * 1024;
const EXEC_TRUNCATED_MARKER = '\n[... 输出已截断]';
interface HostFailure {
  readonly code: string;
  readonly message: string;
}

class AppError extends Error {
  readonly code: string;
  readonly isOperational = true;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'AppError';
    this.code = code;
  }
}

const CAP_FS = 'CAPABILITY_FS_OUT_OF_SCOPE';
const CAP_FS_TRASH = 'CAPABILITY_FS_TRASH_UNAVAILABLE';
const CAP_DB = 'CAPABILITY_DB_OUT_OF_SCOPE';
const CAP_DB_OFF = 'CAPABILITY_DB_UNAVAILABLE';
const CAP_NET = 'CAPABILITY_NET_NOT_ALLOWED';
const CAP_IMPORT = 'CAPABILITY_FORBIDDEN_IMPORT';
const FORBIDDEN_IMPORTS: readonly string[] = [
  'node:fs',
  'fs',
  'node:child_process',
  'child_process',
  'node:sqlite',
  'sqlite',
];

function isInside(root: string, target: string): boolean {
  const rel = relative(resolve(root), resolve(target));
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel));
}

// Windows 上 promises.realpath 会展开 8.3 短目录；核对 scope 时两边都归一到同一口径。
function realpathForScope(target: string): string {
  try {
    return realpathSync(target);
  } catch {
    return resolve(target);
  }
}

function assertCapabilityPath(
  pluginId: string,
  path: string,
  roots: readonly string[],
  what: string,
): string {
  const base = roots[0] ?? resolve('.');
  const resolved = isAbsolute(path) ? resolve(path) : resolve(base, path);
  if (!roots.some((root: string) => isInside(root, resolved))) {
    throw new AppError(
      CAP_FS,
      `插件 ${pluginId} 的${what}越界：${path} 不在插件私有目录或白名单内`,
    );
  }
  return resolved;
}

/**
 * 测试专用的改道开关（与基座 capabilities.ts 的 TEST_TRASH_DIR_ENV_KEY 同一个名字、同一套口径）：
 * 设了绝对路径时，默认回收站实现把这个路径移进该目录，不碰系统回收站。没设、空串或相对路径一律当没设。
 */
const TEST_TRASH_DIR_ENV_KEY = 'FENG_TEST_TRASH_DIR';

/** 认出测试专用的改道目录：没设、空串、相对路径都算没设，返回 undefined。 */
function testTrashDirOf(env: NodeJS.ProcessEnv): string | undefined {
  const value = (env[TEST_TRASH_DIR_ENV_KEY] ?? '').trim();
  return value !== '' && isAbsolute(value) ? resolve(value) : undefined;
}

/**
 * 移进测试目录（口径照基座 moveIntoTestTrashDir）：文件名、目录名都保留，重名依次加 .1、.2 后缀，
 * 绝不覆盖已有东西；目标目录不存在时先建出来。
 */
async function moveIntoTestTrashDir(path: string, trashDir: string): Promise<void> {
  await mkdirFs(trashDir, { recursive: true });
  let candidate = join(trashDir, basename(path));
  for (let suffix = 1; existsSync(candidate); suffix += 1) {
    if (suffix > 10000) {
      throw new AppError(
        CAP_FS_TRASH,
        `回收站不可用，文件保留：${path}（测试目录 ${trashDir} 里同名文件已满）`,
      );
    }
    candidate = join(trashDir, `${basename(path)}.${suffix}`);
  }
  try {
    await renameFs(path, candidate);
  } catch (error: unknown) {
    // 测试目录与原件跨盘：先拷过来再删原件，等同一次移动。
    if (error instanceof Error && 'code' in error && error.code === 'EXDEV') {
      const info = statSync(path);
      if (info.isDirectory()) {
        await cpFs(path, candidate, { recursive: true });
      } else {
        await copyFileFs(path, candidate);
      }
      await rmFs(path, { recursive: info.isDirectory(), force: false });
      return;
    }
    throw new AppError(
      CAP_FS_TRASH,
      `回收站不可用，文件保留：${path}（${error instanceof Error ? error.message : String(error)}）`,
    );
  }
}

/**
 * 默认回收站实现（与基座 capabilities.ts 同一份口径）：
 * Windows 调 PowerShell 的 Microsoft.VisualBasic.FileIO.FileSystem，把文件/目录
 * 经 SendToRecycleBin 送进系统回收站，用户能自己还原。
 * 非 Windows 没有系统回收站、或 PowerShell 送不进去时抛 AppError 写明原因，
 * 文件原样保留，绝不悄悄永久删除。
 */
async function trashToRecycleBin(path: string): Promise<void> {
  if (process.platform !== 'win32') {
    throw new AppError(
      CAP_FS_TRASH,
      `回收站只在 Windows 上可用，当前平台（${process.platform}）不能 trash：${path}`,
    );
  }
  const info = await lstat(path);
  const isDirectory = info.isDirectory();
  const escaped = path.replace(/'/g, "''");
  const method = isDirectory ? 'DeleteDirectory' : 'DeleteFile';
  const script = [
    'Add-Type -AssemblyName Microsoft.VisualBasic',
    `[Microsoft.VisualBasic.FileIO.FileSystem]::${method}('${escaped}','OnlyErrorDialogs','SendToRecycleBin')`,
  ].join('\n');
  await new Promise<void>((resolvePromise, rejectPromise) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { windowsHide: true },
      (error, _stdout, stderr) => {
        if (error) {
          rejectPromise(
            new AppError(
              CAP_FS_TRASH,
              `回收站不可用，文件保留：${path}（${error.message}${stderr.trim() ? `；${stderr.trim()}` : ''}）`,
            ),
          );
          return;
        }
        resolvePromise();
      },
    );
  });
}

/**
 * 送回收站的总入口（与基座同一口径）：测试设了 FENG_TEST_TRASH_DIR（绝对路径）时，
 * 文件或目录移进这个目录，不碰系统回收站；没设就走上面原样的系统回收站。
 */
async function trashWithTestDir(path: string): Promise<void> {
  const testTrashDir = testTrashDirOf(process.env);
  if (testTrashDir !== undefined) {
    await moveIntoTestTrashDir(path, testTrashDir);
    return;
  }
  await trashToRecycleBin(path);
}

/** 单测入口：只走一遍带开关口径的回收站，验宿主这份实现真的认开关、与基座同一口径。 */
export async function runTrashForTest(path: string): Promise<void> {
  await trashWithTestDir(path);
}

function createPluginCapabilities(
  pluginId: string,
  pluginDir: string,
  dataDir: string,
  readonlyAllow: readonly string[] = [],
) {
  const roots = [dataDir, pluginDir];
  const ownPrefix = `${pluginId}_`;
  return {
    fs(scope?: { readonly allow?: readonly string[]; readonly readonlyAllow?: readonly string[] }) {
      const scopedRoots = [...roots, ...(scope?.allow ?? [])];
      const scopedReadonlyRoots = [...readonlyAllow, ...(scope?.readonlyAllow ?? [])];
      const scopedAll = [...scopedRoots, ...scopedReadonlyRoots];
      const resolveRead = (path: string): string =>
        assertCapabilityPath(pluginId, path, scopedAll, '文件访问');
      const resolveWrite = (path: string): string => {
        const resolved = assertCapabilityPath(pluginId, path, scopedAll, '文件访问');
        if (!scopedRoots.some((root: string) => isInside(root, resolved))) {
          throw new AppError(CAP_FS, `插件 ${pluginId} 的文件访问越界：${path} 在只读路径内`);
        }
        return resolved;
      };
      const resolvePath = (path: string): string => resolveWrite(path);
      return {
        resolve: resolvePath,
        async readText(path: string): Promise<string> {
          return readFile(resolveRead(path), 'utf8');
        },
        async readBytes(
          path: string,
          options?: { readonly maxBytes?: number },
        ): Promise<Uint8Array> {
          const limit = options?.maxBytes ?? FS_READ_LIMIT_BYTES;
          const target = resolveRead(path);
          // 与 realpath 同一条口径：软链、junction 落到 scope 外就拒，不借链接读白名单外的内容。
          let real = target;
          try {
            real = realpathSync(target);
          } catch {
            // 不存在或读不到时保留原路径，让下面的读盘报出原始错误。
          }
          if (
            !scopedAll.some((root: string) =>
              isInside(realpathForScope(root), realpathForScope(real)),
            )
          ) {
            throw new AppError(
              CAP_FS,
              `插件 ${pluginId} 的 readBytes 越界：${path} 指向 scope 外的 ${real}`,
            );
          }
          // 先看大小再读：不给「读完再判」留空子，也不为超大文件占内存。
          const info = await lstat(real);
          if (!info.isFile()) {
            throw new AppError(CAP_FS, `插件 ${pluginId} 的 readBytes 只能读普通文件：${path}`);
          }
          if (info.size > limit) {
            throw new AppError(
              CAP_FS,
              `插件 ${pluginId} 的 readBytes 超过上限 ${limit} 字节：${path}（${info.size} 字节）`,
            );
          }
          const bytes = await readFile(real);
          // 读的过程中被写大也不放行。
          if (bytes.byteLength > limit) {
            throw new AppError(
              CAP_FS,
              `插件 ${pluginId} 的 readBytes 超过上限 ${limit} 字节：${path}`,
            );
          }
          return bytes;
        },
        async size(path: string): Promise<number> {
          // lstat 不跟随链接：目录与链接都不算普通文件；越界已由 resolveRead 拒掉。
          const info = await lstat(resolveRead(path));
          if (!info.isFile()) {
            throw new AppError(CAP_FS, `插件 ${pluginId} 的 size 只能看普通文件：${path}`);
          }
          return info.size;
        },
        async modifiedAt(path: string): Promise<number> {
          const info = await lstat(resolveRead(path));
          if (!info.isFile()) {
            throw new AppError(CAP_FS, `插件 ${pluginId} 的 modifiedAt 只能看普通文件：${path}`);
          }
          return info.mtimeMs;
        },
        async writeText(path: string, text: string): Promise<void> {
          await writeFile(resolveWrite(path), text, 'utf8');
        },
        async list(path: string): Promise<string[]> {
          return readdir(resolveRead(path));
        },
        async exists(path: string): Promise<boolean> {
          const target = resolveRead(path);
          try {
            await access(target);
            return true;
          } catch {
            return false;
          }
        },
        async mkdir(path: string, options?: { readonly recursive?: boolean }): Promise<void> {
          await mkdirFs(resolveWrite(path), { recursive: options?.recursive ?? true });
        },
        async remove(
          path: string,
          options?: { readonly recursive?: boolean; readonly force?: boolean },
        ): Promise<void> {
          const target = resolveWrite(path);
          await rmFs(target, {
            recursive: options?.recursive ?? true,
            force: options?.force ?? false,
          });
        },
        async trash(path: string): Promise<void> {
          const target = resolveWrite(path);
          await trashWithTestDir(target);
        },
        async rename(from: string, to: string): Promise<void> {
          const source = resolveWrite(from);
          const target = resolveWrite(to);
          try {
            await renameFs(source, target);
          } catch (error: unknown) {
            if (error instanceof Error && 'code' in error && error.code === 'EXDEV') {
              throw new AppError(CAP_FS, `插件 ${pluginId} 的 rename 跨盘拒绝：${from} → ${to}`);
            }
            throw error;
          }
        },
        async linkDirectory(path: string, target: string): Promise<void> {
          const link = resolveWrite(path);
          if (!isInside(dataDir, link) || resolve(link) === resolve(dataDir)) {
            throw new AppError(CAP_FS, `插件 ${pluginId} 的目录链接只能建在插件私有目录内`);
          }
          const source = resolveRead(target);
          const realSource = realpathForScope(source);
          if (
            !scopedReadonlyRoots.some((root: string) =>
              isInside(realpathForScope(root), realSource),
            )
          ) {
            throw new AppError(CAP_FS, `插件 ${pluginId} 的链接目标不在只读白名单内：${target}`);
          }
          if (!(await stat(realSource)).isDirectory()) {
            throw new AppError(CAP_FS, `插件 ${pluginId} 的链接目标不是目录`);
          }
          try {
            await lstat(link);
            throw new AppError(CAP_FS, `插件 ${pluginId} 的目录链接已存在，不能覆盖：${path}`);
          } catch (error: unknown) {
            if (error instanceof AppError) throw error;
            if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT'))
              throw error;
          }
          await mkdirFs(dirname(link), { recursive: true });
          await symlinkFs(realSource, link, process.platform === 'win32' ? 'junction' : 'dir');
        },
        async realpath(path: string): Promise<string> {
          const target = resolveRead(path);
          let real: string;
          try {
            real = realpathSync(target);
          } catch {
            real = await realpathFs(target);
          }
          if (
            !scopedAll.some((root: string) =>
              isInside(realpathForScope(root), realpathForScope(real)),
            )
          ) {
            throw new AppError(
              CAP_FS,
              `插件 ${pluginId} 的 realpath 越界：${path} 指向 scope 外的 ${real}`,
            );
          }
          return real;
        },
      };
    },
    db(scope?: { readonly tablePrefix?: string }) {
      const table = scope?.tablePrefix ?? ownPrefix;
      if (!table.startsWith(ownPrefix)) {
        throw new AppError(
          CAP_DB,
          `插件 ${pluginId} 不能打开共用表「${table}」，只能用 ${ownPrefix} 前缀`,
        );
      }
      return {
        table,
        all(): Promise<unknown[]> {
          return Promise.reject(new AppError(CAP_DB_OFF, `插件 ${pluginId} 的数据库后端未配置`));
        },
        run(): Promise<unknown> {
          return Promise.reject(new AppError(CAP_DB_OFF, `插件 ${pluginId} 的数据库后端未配置`));
        },
      };
    },
    net(scope?: { readonly allow?: readonly string[] }) {
      const allow = scope?.allow ?? [];
      return {
        async listen(host: string, port: number) {
          if (host !== '127.0.0.1' || !allow.includes('127.0.0.1')) {
            throw new AppError(
              CAP_NET,
              `插件 ${pluginId} 的网络监听越界：只绑 127.0.0.1，且当前 scope 未放行（收到 ${host}）`,
            );
          }
          const server = createServer();
          await new Promise<void>((ready, rejectReady) => {
            server.once('error', rejectReady);
            server.listen(port, '127.0.0.1', () => {
              server.off('error', rejectReady);
              ready();
            });
          });
          const address = server.address();
          const boundPort = address !== null && typeof address !== 'string' ? address.port : port;
          let closed = false;
          return {
            port: boundPort,
            async dispose(): Promise<void> {
              if (closed) return;
              closed = true;
              await new Promise<void>((done, fail) => {
                server.close((error) => (error ? fail(error) : done()));
              });
            },
          };
        },
      };
    },
  };
}

let activeGuard: { pluginId: string; pluginDir: string } | null = null;
let hooksInstalled = false;

function installForbiddenImportGuard(pluginId: string, pluginDir: string): void {
  activeGuard = { pluginId, pluginDir };
  if (hooksInstalled) return;
  hooksInstalled = true;
  registerHooks({
    resolve(specifier, context, nextResolve) {
      const guard = activeGuard;
      if (guard !== null && FORBIDDEN_IMPORTS.includes(specifier)) {
        const parent = context.parentURL;
        if (parent?.startsWith('file:') === true) {
          const parentPath = fileURLToPath(parent);
          if (isInside(guard.pluginDir, parentPath)) {
            throw new AppError(
              CAP_IMPORT,
              `插件 ${guard.pluginId} 直接导入 ${specifier} 越界，请走 ctx.fs/ctx.db/ctx.net`,
            );
          }
        }
      }
      return nextResolve(specifier, context);
    },
  });
}

function clearForbiddenImportGuard(): void {
  activeGuard = null;
}

function argValue(name: string): string {
  const index = process.argv.indexOf(name);
  return index >= 0 ? (process.argv[index + 1] ?? '') : '';
}

function send(message: unknown): void {
  if (typeof process.send === 'function') {
    process.send(message);
  }
}

function reply(requestId: string, pluginId: string, result: unknown): void {
  send({ type: HOST_RESPONSE, pluginId, requestId, ok: true, payload: result });
}

function replyError(requestId: string, pluginId: string, failure: HostFailure): void {
  send({ type: HOST_RESPONSE, pluginId, requestId, ok: false, error: failure });
}

function asFailure(error: unknown): HostFailure {
  if (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    'message' in error &&
    typeof (error as { code: unknown }).code === 'string' &&
    typeof (error as { message: unknown }).message === 'string'
  ) {
    const typed = error as { code: string; message: string };
    return { code: typed.code, message: typed.message };
  }
  return {
    code: 'HOST_INVOKE_FAILED',
    message: error instanceof Error ? error.message : String(error),
  };
}

/** 只放能结构化克隆的值；函数、Symbol、NaN 一律拒绝。 */
function cloneable(value: unknown): boolean {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') {
    return true;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value);
  }
  if (typeof value !== 'object') {
    return false;
  }
  if (Array.isArray(value)) {
    return value.every((item: unknown) => cloneable(item));
  }
  return Object.values(value as Record<string, unknown>).every((item: unknown) => cloneable(item));
}

type ResourceKind = 'timer' | 'listener' | 'child' | 'file' | 'slot' | 'service' | 'port';

interface Counts {
  timer: number;
  listener: number;
  child: number;
  file: number;
  slot: number;
  service: number;
  port: number;
  total: number;
}

function createOutputCollector(stream: NodeJS.ReadableStream): {
  push(chunk: string): void;
  finish(extra?: string): string;
} {
  let text = '';
  let truncated = false;
  stream.setEncoding('utf8');
  stream.on('data', (chunk: string) => {
    if (!truncated) {
      collect.push(chunk);
    }
  });
  const collect = {
    push(chunk: string): void {
      text += chunk;
      const bytes = Buffer.from(text, 'utf8');
      if (bytes.length > EXEC_OUTPUT_LIMIT_BYTES) {
        text = bytes
          .subarray(0, EXEC_OUTPUT_LIMIT_BYTES)
          .toString('utf8')
          .replace(/\uFFFD$/, '');
        truncated = true;
      }
    },
    finish(extra?: string): string {
      const full = extra === undefined ? text : `${text}\n${extra}`;
      return truncated ? `${full}${EXEC_TRUNCATED_MARKER}` : full;
    },
  };
  return collect;
}

interface ExecResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}
interface ExecOptions {
  cwd?: string;
  env?: Readonly<Record<string, string>>;
  timeoutMs?: number;
  input?: string;
}

async function runCommand(
  command: string,
  args: readonly string[],
  options: ExecOptions | undefined,
  register: (abort: () => Promise<void>) => void,
): Promise<ExecResult> {
  const child = spawn(command, [...args], {
    shell: false,
    windowsHide: true,
    ...(options?.cwd === undefined ? {} : { cwd: options.cwd }),
    env: { ...process.env, ...(options?.env ?? {}) },
  });
  const stdout = createOutputCollector(child.stdout);
  const stderr = createOutputCollector(child.stderr);
  let timedOut = false;
  let done = false;
  let timer: NodeJS.Timeout | null = null;

  let finish!: (value: ExecResult) => void;
  const promise = new Promise<ExecResult>((resolve) => {
    finish = resolve;
  });
  const settle = (): void => {
    if (done) return;
    done = true;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    finish({
      code: child.exitCode,
      stdout: stdout.finish(),
      stderr: stderr.finish(),
      timedOut,
    });
  };
  child.on('error', (error: Error) => stderr.push(error.message));
  child.on('close', () => settle());
  const timeoutMs = options?.timeoutMs;
  if (typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0) {
    timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, timeoutMs);
  }
  register(async () => {
    if (done) return;
    child.kill();
    await new Promise<void>((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null) {
        resolve();
        return;
      }
      child.once('exit', () => resolve());
      child.once('error', () => resolve());
    });
  });
  child.stdin.end(options?.input ?? '');
  return promise;
}

function createLedger(): {
  counts: Counts;
  add(kind: ResourceKind): void;
  drop(kind: ResourceKind): void;
} {
  const counts: Counts = {
    timer: 0,
    listener: 0,
    child: 0,
    file: 0,
    slot: 0,
    service: 0,
    port: 0,
    total: 0,
  };
  return {
    counts,
    add(kind: ResourceKind): void {
      counts[kind] += 1;
      counts.total += 1;
    },
    drop(kind: ResourceKind): void {
      counts[kind] = Math.max(0, counts[kind] - 1);
      counts.total = Math.max(0, counts.total - 1);
    },
  };
}

function disposable(drop: () => void): { dispose(): void } {
  let disposed = false;
  return {
    dispose: (): void => {
      if (!disposed) {
        disposed = true;
        drop();
      }
    },
  };
}

function readString(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  return typeof value === 'string' ? value : '';
}

async function main(): Promise<void> {
  await Promise.resolve(); // 入口保持 async，调用方统一走 catch。
  const pluginId = argValue('--plugin-id');
  const pluginDir = argValue('--plugin-dir');
  const serverEntry = argValue('--server-entry');
  const dataDir = argValue('--data-dir');
  const inject = argValue('--inject')
    .split(',')
    .filter((item) => item !== '');
  const provides = argValue('--provides')
    .split(',')
    .filter((item) => item !== '');
  const readonlyAllow = argValue('--readonly-allow')
    .split(',')
    .filter((item) => item !== '');
  const ledger = createLedger();
  const runningCommands = new Set<() => Promise<void>>();
  const listeners = new Map<string, Set<(payload: unknown) => void>>();
  const effects: (() => void | Promise<void>)[] = [];
  let seq = 0;

  // 隔5：stdout 不继承，console.* 一律转成带 pluginId 的 host/event，走基座 log.ts 脱敏出口。
  const forwardLog = (level: string, args: unknown[]): void => {
    seq += 1;
    send({
      type: HOST_EVENT,
      pluginId,
      seq,
      event: 'plugin/log',
      payload: { level, text: format(...args) },
    });
  };
  // 这里不是写日志，是把 console 改造成转发器；ESLint 的 no-console 不理解这种用法。
  // eslint-disable-next-line no-console
  console.log = (...args: unknown[]): void => forwardLog('info', args);
  // eslint-disable-next-line no-console
  console.info = (...args: unknown[]): void => forwardLog('info', args);
  // eslint-disable-next-line no-console
  console.warn = (...args: unknown[]): void => forwardLog('warn', args);
  // eslint-disable-next-line no-console
  console.error = (...args: unknown[]): void => forwardLog('error', args);

  const emit = (event: string, payload: unknown): void => {
    if (!cloneable(payload)) {
      return;
    }
    seq += 1;
    send({ type: HOST_EVENT, pluginId, seq, event, payload });
  };

  const provide = (name: string, value: unknown): { dispose(): void } => {
    if (!cloneable(value)) {
      throw new AppError(
        HOST_ERROR_UNCLONEABLE,
        `插件 ${pluginId} 提供的服务 ${name} 含不可克隆的值`,
      );
    }
    ledger.add('service');
    emit('ctx:provide', { pluginId, name, value });
    return disposable(() => ledger.drop('service'));
  };

  const capabilities = createPluginCapabilities(pluginId, pluginDir, dataDir, readonlyAllow);

  const ctx = {
    ...capabilities,
    effect: (register: () => void | (() => void | Promise<void>)): (() => void | Promise<void>) => {
      const cleanup = register();
      const dispose = (): void | Promise<void> =>
        typeof cleanup === 'function' ? cleanup() : undefined;
      effects.push(dispose);
      return dispose;
    },
    on: (event: string, handler: (payload: unknown) => void): (() => void) => {
      const set = listeners.get(event) ?? new Set<(payload: unknown) => void>();
      listeners.set(event, set);
      set.add(handler);
      ledger.add('listener');
      return disposable(() => {
        set.delete(handler);
        ledger.drop('listener');
      }).dispose;
    },
    emit,
    provide,
  };

  const resources = {
    timer: {
      setInterval: (callback: () => void, ms: number): { dispose(): void } => {
        const id = setInterval(callback, ms);
        ledger.add('timer');
        return disposable(() => {
          clearInterval(id);
          ledger.drop('timer');
        });
      },
      setTimeout: (callback: () => void, ms: number): { dispose(): void } => {
        const id = setTimeout(callback, ms);
        ledger.add('timer');
        return disposable(() => {
          clearTimeout(id);
          ledger.drop('timer');
        });
      },
    },
    listener: {
      on: (
        target: {
          on(event: string, handler: (payload: unknown) => void): void;
          off(event: string, handler: (payload: unknown) => void): void;
        },
        event: string,
        handler: (payload: unknown) => void,
      ): { dispose(): void } => {
        target.on(event, handler);
        ledger.add('listener');
        return disposable(() => {
          target.off(event, handler);
          ledger.drop('listener');
        });
      },
    },
    child: {
      spawn: (command: string, args: readonly string[]): { dispose(): void } => {
        void command;
        void args;
        ledger.add('child');
        return disposable(() => ledger.drop('child'));
      },
    },
    exec: {
      run(command: string, args: readonly string[], options?: ExecOptions): Promise<ExecResult> {
        ledger.add('child');
        let abort: () => Promise<void> = () => Promise.resolve();
        const promise = runCommand(command, args, options, (stop) => {
          abort = stop;
          runningCommands.add(stop);
        });
        return promise.finally(() => {
          runningCommands.delete(abort);
          ledger.drop('child');
        });
      },
    },
    job: {
      spawn: (): Promise<{
        dispose(): void;
        pid: number | null;
        jobId: string;
        stdin: null;
        stdout: null;
        stderr: null;
        killParent(): void;
        isAlive(): Promise<boolean>;
      }> => {
        // 隔离子进程里的插件不直接拉成员进程；ACP 驱动在宿主进程里拿到流才启动。
        ledger.add('child');
        return Promise.resolve({
          dispose: disposable(() => ledger.drop('child')).dispose,
          pid: null,
          jobId: 'isolation-stub',
          stdin: null,
          stdout: null,
          stderr: null,
          killParent: (): void => undefined,
          isAlive: (): Promise<boolean> => Promise.resolve(false),
        });
      },
    },
    file: {
      open: async (
        path: string,
      ): Promise<{ dispose(): void; write(text: string): Promise<void> }> => {
        // 安1：内核代持的文件句柄也按 scope 核对，插件不能直接读隔壁插件目录。
        const scopedPath = assertCapabilityPath(pluginId, path, [dataDir, pluginDir], '文件访问');
        const handle = await open(scopedPath, 'a');
        ledger.add('file');
        return {
          dispose: disposable(() => {
            void handle.close();
            ledger.drop('file');
          }).dispose,
          write: (text: string): Promise<void> => handle.writeFile(text, 'utf8'),
        };
      },
    },
    slot: {
      inject: (slot: string, render: () => void): { dispose(): void } => {
        void slot;
        void render;
        ledger.add('slot');
        return disposable(() => ledger.drop('slot'));
      },
    },
    net: {
      listen: async (host: string, port: number): Promise<{ dispose(): void; port: number }> => {
        // 安1：默认只绑回环，0.0.0.0 一类地址一律拒绝。
        if (host !== '127.0.0.1') {
          throw new AppError(
            'CAPABILITY_NET_NOT_ALLOWED',
            `插件 ${pluginId} 的网络监听越界：只绑 127.0.0.1，收到 ${host}`,
          );
        }
        const server: Server = createServer();
        await new Promise<void>((resolve, reject) => {
          server.once('error', reject);
          server.listen(port, host, () => {
            server.off('error', reject);
            resolve();
          });
        });
        const address = server.address();
        const boundPort = address !== null && typeof address !== 'string' ? address.port : port;
        ledger.add('port');
        return {
          port: boundPort,
          dispose: disposable(() => {
            server.close();
            ledger.drop('port');
          }).dispose,
        };
      },
    },
    provide,
    pluginDir,
    dataDir,
  };

  // 安1：装载前包模块解析器，越权 import 在 import() 时就抛 AppError；入口延到 start 通道再装。
  let apply: ((pluginCtx: unknown, pluginResources: unknown) => unknown) | null = null;
  async function loadApply(): Promise<void> {
    if (serverEntry === '') {
      return;
    }
    installForbiddenImportGuard(pluginId, pluginDir);
    try {
      const moduleUrl = pathToFileURL(join(serverEntry)).href;
      const loaded = (await import(moduleUrl)) as Record<string, unknown>;
      const candidate = loaded['default'] ?? loaded['apply'];
      if (typeof candidate === 'function') {
        apply = candidate as (pluginCtx: unknown, pluginResources: unknown) => unknown;
      }
    } finally {
      clearForbiddenImportGuard();
    }
  }

  // 每个宿主进程只跑一个插件，start 时装载入口并立即执行 apply。
  let started = false;

  const onRequest = (message: unknown): void => {
    if (typeof message !== 'object' || message === null) {
      return;
    }
    const record = message as Record<string, unknown>;
    if (record['type'] !== HOST_REQUEST || record['pluginId'] !== pluginId) {
      return;
    }
    const requestId = readString(record, 'requestId');
    const channel = readString(record, 'channel');
    const payload = record['payload'];

    void (async (): Promise<void> => {
      try {
        if (channel === 'start') {
          if (started) {
            reply(requestId, pluginId, { pluginId, ok: true });
            return;
          }
          await loadApply();
          if (apply === null) {
            throw new Error(`插件 ${pluginId} 的入口没有导出可执行的 apply`);
          }
          // 插件 apply 末尾常 return () => {...} 做总清理：接住它压进 effects 队尾，
          // prepare-dispose 倒序执行时它先于 ctx.effect 登记的清理跑；返回非函数照旧不管。
          const cleanup = await apply(ctx, resources);
          if (typeof cleanup === 'function') {
            effects.push(cleanup as () => void | Promise<void>);
          }
          started = true;
          reply(requestId, pluginId, { pluginId, ok: true });
          return;
        }
        if (channel === 'invoke') {
          const inner: Record<string, unknown> =
            typeof payload === 'object' && payload !== null
              ? (payload as Record<string, unknown>)
              : {};
          const innerChannel = readString(inner, 'channel');
          if (innerChannel === 'ping') {
            reply(requestId, pluginId, { pluginId, ok: true, pid: process.pid });
          } else if (innerChannel === 'resources') {
            reply(requestId, pluginId, { pluginId, counts: ledger.counts });
          } else if (innerChannel === 'effects') {
            reply(requestId, pluginId, effects.length);
          } else if (innerChannel === 'echo') {
            reply(requestId, pluginId, inner['payload']);
          } else if (innerChannel === 'ctx:deliver') {
            const event = readString(inner, 'event');
            for (const handler of listeners.get(event) ?? []) {
              handler(inner['payload']);
            }
            reply(requestId, pluginId, { delivered: true });
          } else {
            replyError(requestId, pluginId, {
              code: HOST_ERROR_NO_SERVICE,
              message: `插件 ${pluginId} 不支持的调用：${innerChannel}`,
            });
          }
          return;
        }
        if (channel === 'ctx:resubscribe') {
          reply(requestId, pluginId, { resubscribed: true, seq });
          return;
        }
        if (channel === 'prepare-dispose') {
          // 隔4：写盘与释放必须在回包前做完，基座拿到 graceful 才不必记「未优雅退出」。
          const failures: string[] = [];
          for (const stop of [...runningCommands]) {
            try {
              await stop();
            } catch (error: unknown) {
              failures.push(String(error));
            }
          }
          for (const cleanup of [...effects].reverse()) {
            try {
              await cleanup();
            } catch (error: unknown) {
              failures.push(String(error));
            }
          }
          effects.length = 0;
          forwardLog('info', [
            `prepare-dispose 完成${failures.length > 0 ? `，${failures.length} 项失败` : ''}`,
          ]);
          reply(requestId, pluginId, { pluginId, graceful: true });
          return;
        }
        replyError(requestId, pluginId, {
          code: HOST_ERROR_NO_SERVICE,
          message: `插件 ${pluginId} 不认识宿主通道：${channel}`,
        });
      } catch (error: unknown) {
        replyError(requestId, pluginId, asFailure(error));
      }
    })();
  };

  process.on('message', onRequest);
  send({ type: HOST_READY, pluginId, pid: process.pid });
  void inject;
  void provides;
}

// 被单测当模块导入时没有父进程通道，不自己起宿主；真被 fork 时照旧起。
if (typeof process.send === 'function') {
  void main().catch((error: unknown) => {
    process.stderr.write(`插件宿主 ${argValue('--plugin-id')} 启动失败：${String(error)}\n`);
    process.exit(1);
  });
}
