/**
 * 插件服务端能力边界（M4-安1）：服务端不拿全局 fs / child_process / 数据库句柄，
 * 只经 ctx.fs(scope) / ctx.db(scope) / ctx.net(scope) 三个收窄后的接口干活。
 *
 * 三道强制里的两道在这里：装载前包模块解析器，越权 import 立即抛 AppError；
 * 类型层只导出带 scope 的表句柄，不导出 DatabaseSync / ChildProcess 等原始句柄。
 * 第三道在 config/eslint.config.js：插件服务端禁止 import node:fs / node:child_process / node:sqlite。
 *
 * 本文件只依赖 node 内建与 contracts，便于宿主进程（plugins/plugin-host/main.ts）
 * 直接以 .ts 引入，避免依赖构建产物。
 */
import { execFile } from 'node:child_process';
import { existsSync, realpathSync, statSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import {
  access,
  appendFile,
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
import { createRequire, registerHooks } from 'node:module';
import { createServer } from 'node:net';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AppError } from '@feng/contracts';

/** 宿主进程入口复用同一个 AppError，不必在自己的目录里再挂 contracts 链接。 */
export { AppError } from '@feng/contracts';

/** 能力边界错误码表：与宿主 RPC 错误码分开，界面按码取文案。 */
export const CAP_ERROR_FS_OUT_OF_SCOPE = 'CAPABILITY_FS_OUT_OF_SCOPE';
export const CAP_ERROR_FS_TRASH_UNAVAILABLE = 'CAPABILITY_FS_TRASH_UNAVAILABLE';
export const CAP_ERROR_DB_OUT_OF_SCOPE = 'CAPABILITY_DB_OUT_OF_SCOPE';
export const CAP_ERROR_DB_UNAVAILABLE = 'CAPABILITY_DB_UNAVAILABLE';
export const CAP_ERROR_NET_NOT_ALLOWED = 'CAPABILITY_NET_NOT_ALLOWED';
export const CAP_ERROR_FORBIDDEN_IMPORT = 'CAPABILITY_FORBIDDEN_IMPORT';

/** readBytes 的默认上限：64 MB。一次读整个文件的能力都得有顶，不能把宿主内存读爆。 */
export const CAP_FS_READ_LIMIT_BYTES = 64 * 1024 * 1024;

export const CAPABILITY_ERROR_CODES: readonly string[] = [
  CAP_ERROR_FS_OUT_OF_SCOPE,
  CAP_ERROR_FS_TRASH_UNAVAILABLE,
  CAP_ERROR_DB_OUT_OF_SCOPE,
  CAP_ERROR_DB_UNAVAILABLE,
  CAP_ERROR_NET_NOT_ALLOWED,
  CAP_ERROR_FORBIDDEN_IMPORT,
];

/** 插件服务端不许直接导入的模块；裸名与 node: 名都拦。 */
export const FORBIDDEN_PLUGIN_IMPORTS: readonly string[] = [
  'node:fs',
  'fs',
  'node:child_process',
  'child_process',
  'node:sqlite',
  'sqlite',
];

/** 只绑回环：与 request-guard 同一条口径，这里自带一份以免宿主进程跨包引用。 */
const LOOPBACK = '127.0.0.1';

function isInside(root: string, target: string): boolean {
  const rel = relative(resolve(root), resolve(target));
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel));
}

/**
 * Windows 上 fs/promises.realpath 会把 8.3 短目录展开成长路径，和传入的 root 字面量
 * 对不上；核对 scope 时统一用同步口径归一，返回值也保持同一口径，免得插件拿到的
 * 路径下次再被判越界。
 */
function realpathForScope(target: string): string {
  try {
    return realpathSync(target);
  } catch {
    return resolve(target);
  }
}

/**
 * 解析并核对路径：相对路径按插件私有数据目录落，绝对路径也必须落在
 * 私有目录 / 插件目录 / scope 白名单之一，否则抛带插件名与原因的 AppError。
 */
export function assertCapabilityPath(
  pluginId: string,
  path: string,
  roots: readonly string[],
  what: string,
): string {
  const base = roots[0] ?? resolve('.');
  const resolved = isAbsolute(path) ? resolve(path) : resolve(base, path);
  if (!roots.some((root: string) => isInside(root, resolved))) {
    throw new AppError(
      CAP_ERROR_FS_OUT_OF_SCOPE,
      `插件 ${pluginId} 的${what}越界：${path} 不在插件私有目录或白名单内`,
    );
  }
  return resolved;
}

/**
 * 展开清单里的只读路径：
 * - 裸依赖包名 / `@scope/pkg/path`：从插件目录向上解析 `package.json`；
 * - `%VAR%/suffix`：展开环境变量，变量未设置时跳过并给提示；
 * - 绝对路径原样；其余相对路径按插件目录落。
 * 只在基座做解析，插件拿不到环境变量以外的额外权限。
 */
export function resolveReadonlyPaths(
  pluginId: string,
  pluginDir: string,
  readonlyPaths: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): { readonly paths: string[]; readonly notices: string[] } {
  const base = resolve(pluginDir);
  const paths: string[] = [];
  const notices: string[] = [];
  for (const declaration of readonlyPaths) {
    if (declaration.trim() === '') {
      continue;
    }
    if (isAbsolute(declaration)) {
      paths.push(resolve(declaration));
      continue;
    }
    const envMatch = /^%([A-Za-z_][A-Za-z0-9_()]*)%(.*)$/.exec(declaration);
    if (envMatch !== null) {
      const name = envMatch[1] ?? '';
      // Windows 环境变量名不区分大小写；显式传入的 env 也按同口径查找。
      const matchedName = Object.keys(env).find((key) => key.toLowerCase() === name.toLowerCase());
      const value = matchedName === undefined ? undefined : env[matchedName];
      if (value === undefined || value.trim() === '') {
        notices.push(`插件 ${pluginId} 的只读路径「${declaration}」跳过：环境变量 ${name} 未设置`);
        continue;
      }
      const suffix = (envMatch[2] ?? '').replace(/^[/\\]+/, '');
      paths.push(isAbsolute(suffix) ? resolve(suffix) : resolve(value, suffix));
      continue;
    }
    const dependencyMatch = /^((?:@[^/\\]+[/\\])?[^/\\]+)(?:[/\\](.*))?$/.exec(declaration);
    if (dependencyMatch !== null) {
      const name = dependencyMatch[1] ?? '';
      const suffix = dependencyMatch[2] ?? '';
      try {
        const packageJson = createRequire(join(base, '__resolve__.cjs')).resolve(
          `${name}/package.json`,
        );
        paths.push(isAbsolute(suffix) ? resolve(suffix) : resolve(dirname(packageJson), suffix));
      } catch {
        notices.push(`插件 ${pluginId} 的只读路径「${declaration}」跳过：依赖 ${name} 未找到`);
      }
      continue;
    }
    paths.push(isAbsolute(declaration) ? resolve(declaration) : resolve(base, declaration));
  }
  return { paths, notices };
}

export interface FsScope {
  /** 额外白名单目录（绝对路径）；默认只有插件私有目录与插件目录。 */
  readonly allow?: readonly string[];
  /** 额外只读路径；只给读方法，不给写/删/改名。 */
  readonly readonlyAllow?: readonly string[];
}

export interface ScopedFs {
  resolve(path: string): string;
  readText(path: string): Promise<string>;
  /**
   * 读二进制内容（图片、素材一类）。作用域与 readText 同一套：只读白名单里的路径也能读；
   * 软链落出 scope 按越界拒绝；上限默认 64 MB，可用 maxBytes 收窄，超了抛错。
   */
  readBytes(path: string, options?: { readonly maxBytes?: number }): Promise<Uint8Array>;
  /**
   * 写二进制内容（向量文件、素材一类）。作用域与 readText/readBytes 同一套：
   * 只读白名单里的路径不能写；软链/junction 落出可写根按越界拒绝；不跟随链接写。
   */
  writeBytes(path: string, bytes: Uint8Array): Promise<void>;
  /** 返回文件字节数；只读白名单里的路径也能看。目录、链接或读不到时抛错。 */
  size(path: string): Promise<number>;
  /** 返回文件最后改动的时刻（毫秒）；只读白名单里的路径也能看。目录、链接或读不到时抛错。 */
  modifiedAt(path: string): Promise<number>;
  writeText(path: string, text: string): Promise<void>;
  /** 在文件末尾追加文本；作用域与 writeText 同一套，不读原文件、不整份写回。 */
  appendText(path: string, text: string): Promise<void>;
  /** 独占创建随机临时文件，核对不是链接后原子替换；插件不能预置临时名。 */
  writeTextAtomic(path: string, text: string): Promise<void>;
  /** 从作用域内只读源复制文件到可写目标；两端分别校验，不跟随越界链接。 */
  copyFile(source: string, target: string): Promise<void>;
  list(path: string): Promise<string[]>;
  /** 路径存在返回 true；不存在（或读不到）返回 false；越界照样抛 AppError。 */
  exists(path: string): Promise<boolean>;
  /** 建目录；默认 recursive=true，方便一次建出多层父目录。 */
  mkdir(path: string, options?: { readonly recursive?: boolean }): Promise<void>;
  /**
   * 删插件自己生成的文件/目录；默认 recursive=true、force=false。
   * 目标必须在 scope 内，越界一律拒绝，不做任何静默跳过。
   */
  remove(
    path: string,
    options?: { readonly recursive?: boolean; readonly force?: boolean },
  ): Promise<void>;
  /**
   * 删进系统回收站，用户能自己还原；范围检查与 remove 同一套（越界、只读根都拒）。
   * 回收站用不了时抛错写明原因，文件原样保留，不悄悄永久删除。
   */
  trash(path: string): Promise<void>;
  /** 作用域内改名并原子覆盖目标；两端都必须可写（只读声明不算），跨盘拒绝。 */
  rename(from: string, to: string): Promise<void>;
  /** 在插件私有目录内链到只读白名单目录；不覆盖已有路径。 */
  linkDirectory(path: string, target: string): Promise<void>;
  /** 解析真实路径；软链指到 scope 外时按越界拒绝，不把外部路径回给插件。 */
  realpath(path: string): Promise<string>;
}

export interface DbBackend {
  all<T>(sql: string, params: readonly unknown[]): Promise<T[]>;
  run(sql: string, params: readonly unknown[]): Promise<unknown>;
}

export interface DbScope {
  /** 默认 `${pluginId}_`；别家的前缀与无前缀的共用表一律拒绝。 */
  readonly tablePrefix?: string;
}

export interface ScopedDb {
  readonly table: string;
  all<T>(sql: string, params?: readonly unknown[]): Promise<T[]>;
  run(sql: string, params?: readonly unknown[]): Promise<unknown>;
}

export interface NetScope {
  /** 默认空：没有任何放行地址就没有网络能力；只认 127.0.0.1。 */
  readonly allow?: readonly string[];
}

export interface ScopedNet {
  listen(host: string, port: number): Promise<{ port: number; dispose(): Promise<void> }>;
}

export interface PluginCapabilities {
  readonly fs: (scope?: FsScope) => ScopedFs;
  readonly db: (scope?: DbScope) => ScopedDb;
  readonly net: (scope?: NetScope) => ScopedNet;
}

/** 送回收站的实现签名；可注入，测试用假的，真实现见 trashToRecycleBin。 */
export type TrashFn = (path: string) => Promise<void>;

/**
 * 测试专用的改道开关：设了绝对路径时，默认回收站实现把这个路径移进该目录，不碰系统回收站；
 * 端到端造出来的会话文件因此不会落进用户真的回收站。没设、空串或相对路径一律当没设。
 */
export const TEST_TRASH_DIR_ENV_KEY = 'FENG_TEST_TRASH_DIR';

/** 认出测试专用的改道目录：没设、空串、相对路径都算没设，返回 undefined。 */
function testTrashDirOf(env: NodeJS.ProcessEnv): string | undefined {
  const value = (env[TEST_TRASH_DIR_ENV_KEY] ?? '').trim();
  return value !== '' && isAbsolute(value) ? resolve(value) : undefined;
}

/**
 * 移进测试目录：文件名、目录名都保留（端到端靠文件名认是哪条会话），重名依次加 .1、.2 后缀，绝不覆盖已有东西；
 * 目标目录不存在时先建出来。名字被占满（极少见）才抛 AppError，原文件留着不删。
 */
export async function moveIntoTestTrashDir(path: string, trashDir: string): Promise<void> {
  await mkdirFs(trashDir, { recursive: true });
  let candidate = join(trashDir, basename(path));
  for (let suffix = 1; existsSync(candidate); suffix += 1) {
    if (suffix > 10000) {
      throw new AppError(
        CAP_ERROR_FS_TRASH_UNAVAILABLE,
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
      CAP_ERROR_FS_TRASH_UNAVAILABLE,
      `回收站不可用，文件保留：${path}（${error instanceof Error ? error.message : String(error)}）`,
    );
  }
}

/**
 * 默认回收站实现（基座进程与插件宿主进程共用同一份口径）：
 * 测试设了 FENG_TEST_TRASH_DIR（绝对路径）时，文件或目录移进这个目录，不碰系统回收站；
 * 否则 Windows 调 PowerShell 的 Microsoft.VisualBasic.FileIO.FileSystem，把文件/目录
 * 经 SendToRecycleBin 送进系统回收站，用户能自己还原。
 * 非 Windows 没有系统回收站、或 PowerShell 送不进去时抛 AppError 写明原因，
 * 文件原样保留，绝不悄悄永久删除。
 */
export async function trashToRecycleBin(path: string): Promise<void> {
  const testTrashDir = testTrashDirOf(process.env);
  if (testTrashDir !== undefined) {
    await moveIntoTestTrashDir(path, testTrashDir);
    return;
  }
  if (process.platform !== 'win32') {
    throw new AppError(
      CAP_ERROR_FS_TRASH_UNAVAILABLE,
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
              CAP_ERROR_FS_TRASH_UNAVAILABLE,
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

export interface CapabilityOptions {
  readonly pluginDir: string;
  readonly dataDir: string;
  /** 额外放行的 fs 白名单目录（可写）。 */
  readonly allow?: readonly string[];
  /** 清单 fengApp.readonlyPaths 展开后的绝对路径，只读。 */
  readonly readonlyAllow?: readonly string[];
  /** 送回收站的实现（可注入，测试用假）；未注入时用 trashToRecycleBin。 */
  readonly trash?: TrashFn;
  /** 可选数据库后端；未注入时表句柄只做前缀校验，不假装能读写。 */
  readonly db?: DbBackend;
}

/** 生成一插件一套的 scope 能力；插件拿不到这里面的原生句柄。 */
export function createPluginCapabilities(
  pluginId: string,
  options: CapabilityOptions,
): PluginCapabilities {
  const roots: readonly string[] = [options.dataDir, options.pluginDir, ...(options.allow ?? [])];
  const readonlyRoots: readonly string[] = options.readonlyAllow ?? [];
  const ownPrefix = `${pluginId}_`;
  const trashFn = options.trash ?? trashToRecycleBin;

  return {
    fs(scope) {
      const scopedRoots = [...roots, ...(scope?.allow ?? [])];
      const scopedReadonlyRoots = [...readonlyRoots, ...(scope?.readonlyAllow ?? [])];
      const scopedAll = [...scopedRoots, ...scopedReadonlyRoots];
      /** 只读方法用：可写根 + 只读根。 */
      const resolveRead = (path: string): string =>
        assertCapabilityPath(pluginId, path, scopedAll, '文件访问');
      /** 写/删/改名用：只读根不参与，越界与只读都给 CAPABILITY_FS_OUT_OF_SCOPE。 */
      const resolveWrite = (path: string): string => {
        const resolved = assertCapabilityPath(pluginId, path, scopedAll, '文件访问');
        if (!scopedRoots.some((root: string) => isInside(root, resolved))) {
          throw new AppError(
            CAP_ERROR_FS_OUT_OF_SCOPE,
            `插件 ${pluginId} 的文件访问越界：${path} 在只读路径内，不能写、删或改名`,
          );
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
          const limit = options?.maxBytes ?? CAP_FS_READ_LIMIT_BYTES;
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
              CAP_ERROR_FS_OUT_OF_SCOPE,
              `插件 ${pluginId} 的 readBytes 越界：${path} 指向 scope 外的 ${real}`,
            );
          }
          // 先看大小再读：不给「读完再判」留空子，也不为超大文件占内存。
          const info = await lstat(real);
          if (!info.isFile()) {
            throw new AppError(
              CAP_ERROR_FS_OUT_OF_SCOPE,
              `插件 ${pluginId} 的 readBytes 只能读普通文件：${path}`,
            );
          }
          if (info.size > limit) {
            throw new AppError(
              CAP_ERROR_FS_OUT_OF_SCOPE,
              `插件 ${pluginId} 的 readBytes 超过上限 ${limit} 字节：${path}（${info.size} 字节）`,
            );
          }
          const bytes = await readFile(real);
          // 读的过程中被写大也不放行。
          if (bytes.byteLength > limit) {
            throw new AppError(
              CAP_ERROR_FS_OUT_OF_SCOPE,
              `插件 ${pluginId} 的 readBytes 超过上限 ${limit} 字节：${path}`,
            );
          }
          return bytes;
        },
        async writeBytes(path: string, bytes: Uint8Array): Promise<void> {
          const target = resolveWrite(path);
          // 与 readBytes 同一条口径：已存在的文件（包括链接）先看真实路径，不让软链/junction 把写带到 scope 外。
          let real = target;
          try {
            real = realpathSync(target);
          } catch {
            // 目标还不存在：只核对父目录，剩下交给写盘报原始错误。
            try {
              real = join(realpathSync(dirname(target)), basename(target));
            } catch {
              // 父目录也不存在时保留原路径，让下面的写盘报错。
            }
          }
          if (
            !scopedRoots.some((root: string) =>
              isInside(realpathForScope(root), realpathForScope(real)),
            )
          ) {
            throw new AppError(
              CAP_ERROR_FS_OUT_OF_SCOPE,
              `插件 ${pluginId} 的 writeBytes 越界：${path} 指向 scope 外的 ${real}`,
            );
          }
          // 已存在路径只认普通文件，目录、链接都不写。
          try {
            const info = await lstat(real);
            if (!info.isFile()) {
              throw new AppError(
                CAP_ERROR_FS_OUT_OF_SCOPE,
                `插件 ${pluginId} 的 writeBytes 只能写普通文件：${path}`,
              );
            }
          } catch (error: unknown) {
            if (error instanceof AppError) throw error;
            // ENOENT：新文件由 writeFile 直接建；其他读不开的错误继续抛给调用方。
            if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
              throw error;
            }
          }
          await writeFile(real, bytes);
        },
        async size(path: string): Promise<number> {
          // lstat 不跟随链接：目录与链接都不算普通文件；越界已由 resolveRead 拒掉。
          const info = await lstat(resolveRead(path));
          if (!info.isFile()) {
            throw new AppError(
              CAP_ERROR_FS_OUT_OF_SCOPE,
              `插件 ${pluginId} 的 size 只能看普通文件：${path}`,
            );
          }
          return info.size;
        },
        async modifiedAt(path: string): Promise<number> {
          // 和 size 同一口径：lstat 不跟随链接，只认普通文件。
          const info = await lstat(resolveRead(path));
          if (!info.isFile()) {
            throw new AppError(
              CAP_ERROR_FS_OUT_OF_SCOPE,
              `插件 ${pluginId} 的 modifiedAt 只能看普通文件：${path}`,
            );
          }
          return info.mtimeMs;
        },
        async writeText(path: string, text: string): Promise<void> {
          await writeFile(resolveWrite(path), text, 'utf8');
        },
        async appendText(path: string, text: string): Promise<void> {
          await appendFile(resolveWrite(path), text, 'utf8');
        },
        async writeTextAtomic(path: string, text: string): Promise<void> {
          const target = resolveWrite(path);
          const temp = `${target}.${randomUUID()}.tmp`;
          let handle: Awaited<ReturnType<typeof open>> | undefined;
          try {
            handle = await open(temp, 'wx', 0o600);
            await handle.writeFile(text, 'utf8');
            await handle.sync();
            await handle.close();
            handle = undefined;
            const info = await lstat(temp);
            const realParent = realpathSync.native(dirname(target));
            const expected = resolve(realParent, basename(temp));
            const realTemp = await realpathFs(temp);
            if (
              !info.isFile() ||
              info.isSymbolicLink() ||
              info.nlink > 1 ||
              !scopedRoots.some((root: string) =>
                isInside(realpathSync.native(realpathForScope(root)), realParent),
              ) ||
              realTemp.toLocaleLowerCase() !== expected.toLocaleLowerCase()
            ) {
              throw new AppError(
                CAP_ERROR_FS_OUT_OF_SCOPE,
                `插件 ${pluginId} 的原子写目标不是普通文件`,
              );
            }
            await renameFs(temp, target);
          } finally {
            await handle?.close().catch(() => undefined);
            await rmFs(temp, { force: true }).catch(() => undefined);
          }
        },
        async copyFile(source: string, target: string): Promise<void> {
          await copyFileFs(resolveRead(source), resolveWrite(target));
        },
        async list(path: string): Promise<string[]> {
          return readdir(resolveRead(path));
        },
        async exists(path: string): Promise<boolean> {
          // 先过 scope 再碰盘：越界必须抛，不能被下面的 catch 吞成 false。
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
          await trashFn(target);
        },
        async rename(from: string, to: string): Promise<void> {
          const source = resolveWrite(from);
          const target = resolveWrite(to);
          try {
            // Node fs.rename 同盘覆盖是原子的（对应 rename(2)）；跨盘 EXDEV 按越界拒绝。
            await renameFs(source, target);
          } catch (error: unknown) {
            if (error instanceof Error && 'code' in error && error.code === 'EXDEV') {
              throw new AppError(
                CAP_ERROR_FS_OUT_OF_SCOPE,
                `插件 ${pluginId} 的 rename 跨盘拒绝：${from} → ${to}`,
              );
            }
            throw error;
          }
        },
        async linkDirectory(path: string, target: string): Promise<void> {
          const link = resolveWrite(path);
          if (!isInside(options.dataDir, link) || resolve(link) === resolve(options.dataDir)) {
            throw new AppError(
              CAP_ERROR_FS_OUT_OF_SCOPE,
              `插件 ${pluginId} 的目录链接越界：链接只能建在插件私有目录内`,
            );
          }
          const source = resolveRead(target);
          const realSource = realpathForScope(source);
          if (
            !scopedReadonlyRoots.some((root: string) =>
              isInside(realpathForScope(root), realSource),
            )
          ) {
            throw new AppError(
              CAP_ERROR_FS_OUT_OF_SCOPE,
              `插件 ${pluginId} 的目录链接越界：目标 ${target} 不在只读白名单内`,
            );
          }
          if (!(await stat(realSource)).isDirectory()) {
            throw new AppError(CAP_ERROR_FS_OUT_OF_SCOPE, `插件 ${pluginId} 的链接目标不是目录`);
          }
          try {
            await lstat(link);
            throw new AppError(
              CAP_ERROR_FS_OUT_OF_SCOPE,
              `插件 ${pluginId} 的目录链接已存在，不能覆盖：${path}`,
            );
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
              CAP_ERROR_FS_OUT_OF_SCOPE,
              `插件 ${pluginId} 的 realpath 越界：${path} 指向 scope 外的 ${real}`,
            );
          }
          return real;
        },
      };
    },
    db(scope) {
      const table = scope?.tablePrefix ?? ownPrefix;
      if (!table.startsWith(ownPrefix)) {
        throw new AppError(
          CAP_ERROR_DB_OUT_OF_SCOPE,
          `插件 ${pluginId} 不能打开共用表「${table}」，只能用 ${ownPrefix} 前缀`,
        );
      }
      const backend = options.db;
      const params = (values: readonly unknown[] | undefined): readonly unknown[] => values ?? [];
      return {
        table,
        async all<T>(sql: string, values?: readonly unknown[]): Promise<T[]> {
          if (backend === undefined) {
            throw new AppError(CAP_ERROR_DB_UNAVAILABLE, `插件 ${pluginId} 的数据库后端未配置`);
          }
          return backend.all<T>(sql, params(values));
        },
        async run(sql: string, values?: readonly unknown[]): Promise<unknown> {
          if (backend === undefined) {
            throw new AppError(CAP_ERROR_DB_UNAVAILABLE, `插件 ${pluginId} 的数据库后端未配置`);
          }
          return backend.run(sql, params(values));
        },
      };
    },
    net(scope) {
      const allow = scope?.allow ?? [];
      return {
        async listen(host: string, port: number) {
          if (host !== LOOPBACK || !allow.includes(LOOPBACK)) {
            throw new AppError(
              CAP_ERROR_NET_NOT_ALLOWED,
              `插件 ${pluginId} 的网络监听越界：只绑 ${LOOPBACK}，且当前 scope 未放行（收到 ${host}）`,
            );
          }
          const server = createServer();
          await new Promise<void>((resolveReady, rejectReady) => {
            server.once('error', rejectReady);
            server.listen(port, LOOPBACK, () => {
              server.off('error', rejectReady);
              resolveReady();
            });
          });
          const address = server.address();
          const boundPort = address !== null && typeof address !== 'string' ? address.port : port;
          let closed = false;
          return {
            port: boundPort,
            async dispose(): Promise<void> {
              if (closed) {
                return;
              }
              closed = true;
              await new Promise<void>((resolveClose, rejectClose) => {
                server.close((error) => (error ? rejectClose(error) : resolveClose()));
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

/**
 * 装载前包一层模块解析器：插件目录内的文件 import 禁模块时立即抛 AppError，
 * 不对其它模块生效，也不静默降级。进程内只需装一次，guard 按当前装载的插件切换。
 */
export function installForbiddenImportGuard(pluginId: string, pluginDir: string): void {
  activeGuard = { pluginId, pluginDir };
  if (hooksInstalled) {
    return;
  }
  hooksInstalled = true;
  registerHooks({
    resolve(specifier, context, nextResolve) {
      const guard = activeGuard;
      if (guard !== null && FORBIDDEN_PLUGIN_IMPORTS.includes(specifier)) {
        const parent = context.parentURL;
        if (parent?.startsWith('file:') === true) {
          const parentPath = fileURLToPath(parent);
          if (isInside(guard.pluginDir, parentPath)) {
            throw new AppError(
              CAP_ERROR_FORBIDDEN_IMPORT,
              `插件 ${guard.pluginId} 直接导入 ${specifier} 越界，请走 ctx.fs/ctx.db/ctx.net`,
            );
          }
        }
      }
      return nextResolve(specifier, context);
    },
  });
}

/** 装载结束后撤销 guard，避免影响宿主自己的后续 import。 */
export function clearForbiddenImportGuard(): void {
  activeGuard = null;
}
