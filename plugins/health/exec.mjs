/**
 * 体检插件的真实依赖：执行器、读环境变量、判文件存在、找 Marvis 安装位置。
 *
 * 这些函数只在体检被调用时才动，模块被 import 时什么也不跑。
 * 真机体检会跑成员命令行（codex --version 之类），必须先经用户同意；
 * 单元测试里一律不 import 这一层，改注入假的执行器。
 * 文件访问和命令执行都从插件入口注入基座受控接口，本模块不直接导入 fs / child_process。
 */
import { join } from 'node:path';
import { env as processEnv, platform as processPlatform } from 'node:process';

import { VERSION_TIMEOUT_MS } from './check.mjs';

/** 插件入口绑定后，所有默认 fs 读取都走基座受控接口；绑定前只服务旧单测的纯函数入口。 */
let controlledFsForHelpers = null;

/** 供插件入口在 apply 时绑定：之后本模块的默认 fs 读取一律走它，不再碰内建 fs。 */
export function bindControlledFs(fs) {
  controlledFsForHelpers = fs ?? null;
}

function boundFs() {
  return controlledFsForHelpers;
}

/** 只是读 PATH / PATHEXT，不读任何登录文件或配置。 */
export function readEnvironmentFromProcess() {
  const read = (name) => (typeof processEnv[name] === 'string' ? processEnv[name] : '');
  return {
    PATH: read('PATH'),
    PATHEXT: read('PATHEXT'),
    LOCALAPPDATA: read('LOCALAPPDATA'),
    PROGRAMFILES: read('PROGRAMFILES'),
    'PROGRAMFILES(X86)': read('PROGRAMFILES(X86)'),
  };
}

/** 判文件存在：敏感路径只读取自注入的 `fs.exists`。 */
export function fileExists(path, fs = null) {
  const scopedFs = fs ?? boundFs();
  if (typeof scopedFs?.exists === 'function') {
    try {
      return Promise.resolve(scopedFs.exists(path));
    } catch {
      return false;
    }
  }
  if (typeof scopedFs?.statSync === 'function') {
    try {
      return scopedFs.statSync(path).isFile();
    } catch {
      return false;
    }
  }
  return false;
}

/** 没读到 PATHEXT 时按 Windows 默认顺序找。 */
const DEFAULT_PATHEXT = '.COM;.EXE;.BAT;.CMD';

/** 这两种脚本必须经 cmd.exe 跑：execFile 直接拉会报 ENOENT。 */
const SHELL_SCRIPT_EXTENSIONS = ['.cmd', '.bat'];

/** 取小写扩展名；没有扩展名返回空串（`C:\a.b\claude` 不算有扩展名）。 */
function extensionOf(path) {
  const base = String(path).split(/[\\/]/u).pop() ?? '';
  const index = base.lastIndexOf('.');
  return index <= 0 ? '' : base.slice(index).toLowerCase();
}

function pathextList(env) {
  const raw = typeof env.PATHEXT === 'string' && env.PATHEXT !== '' ? env.PATHEXT : DEFAULT_PATHEXT;
  return raw
    .split(';')
    .map((piece) => piece.trim().toLowerCase())
    .filter((piece) => piece.startsWith('.'));
}

/** PATH 按分号切（Windows），只给冒号时按冒号切；条目自带的引号去掉。 */
function searchDirs(env) {
  const raw = typeof env.PATH === 'string' ? env.PATH : '';
  const separator = raw.includes(';') || /^[A-Za-z]:[\\/]/u.test(raw) ? ';' : ':';
  return raw
    .split(separator)
    .map((dir) => dir.trim().replace(/^"(.*)"$/u, '$1'))
    .filter((dir) => dir !== '');
}

/**
 * 把命令名换成磁盘上的真文件：裸名按 PATH × PATHEXT 找（`codex` → `...\codex.cmd`），
 * 带路径的按 PATHEXT 补扩展名；找不到原样返回，交给执行器照常报「没装」。
 * isFile 可以是同步或异步判定，保留原有 PATH 匹配行为。
 */
export async function resolveWindowsExecutable(command, env = {}, isFile = fileExists) {
  if (typeof command !== 'string' || command === '') {
    return command;
  }
  const extensions = pathextList(env);
  const lookup = async (base) => {
    if (await isFile(base)) {
      return base;
    }
    // 自己写了扩展名就只认这一个，别拿 .COM 之类去拼 claude.exe。
    if (extensionOf(base) !== '') {
      return null;
    }
    for (const extension of extensions) {
      const candidate = `${base}${extension}`;
      if (await isFile(candidate)) {
        return candidate;
      }
    }
    return null;
  };
  if (/[\\/]/u.test(command)) {
    return (await lookup(command)) ?? command;
  }
  for (const dir of searchDirs(env)) {
    const found = await lookup(join(dir, command));
    if (found !== null) {
      return found;
    }
  }
  return command;
}

/** 含空白且没自带引号才加引号。 */
function quoteCommandPart(value) {
  const text = String(value);
  return /\s/.test(text) && !text.startsWith('"') ? `"${text}"` : text;
}

/**
 * 纯函数：算出真正要交给执行器的命令形态。
 * 找到的是 .cmd/.bat 就走 `cmd.exe /d /s /c "<路径>" <参数>`，参数按 quoteCommandPart 加引号。
 * 最外层那对引号是 /s 的硬要求（cmd 去掉首尾引号后才是真命令行），
 * 少了会报「'C:\Program' 不是内部或外部命令」——真机实测过。
 */
export async function planWindowsCommand(argv, options = {}) {
  const env = options.env ?? readEnvironmentFromProcess();
  const isFile = options.isFile ?? fileExists;
  const resolved = await resolveWindowsExecutable(argv[0], env, isFile);
  if (!SHELL_SCRIPT_EXTENSIONS.includes(extensionOf(resolved))) {
    return { argv: [resolved, ...argv.slice(1)], windowsVerbatimArguments: false };
  }
  const inner = [resolved, ...argv.slice(1)].map(quoteCommandPart).join(' ');
  return {
    argv: ['cmd.exe', '/d', '/s', '/c', `"${inner}"`],
    windowsVerbatimArguments: true,
  };
}

/**
 * 执行器：不经过 shell（.cmd/.bat 例外，按 planWindowsCommand 套 cmd.exe），
 * 超时到点终止，超时与退出码都如实回报。只在体检被调用时执行命令，且不追加任何写操作参数。
 * 真机走基座 exec.run；只有测试显式传 spawn 时保留旧适配，不在本模块顶层导入子进程模块。
 */
export function createProcessExecutor(options = {}) {
  const exec = options.exec ?? null;
  const spawn = options.spawn ?? null;
  const platform = options.platform ?? processPlatform;
  return async function executor(argv, executorOptions = {}) {
    const timeout =
      typeof executorOptions.timeoutMs === 'number'
        ? executorOptions.timeoutMs
        : VERSION_TIMEOUT_MS;
    const plan =
      platform === 'win32'
        ? await planWindowsCommand(argv, { env: options.env, isFile: options.isFile })
        : { argv, windowsVerbatimArguments: false };
    if (typeof exec?.run === 'function') {
      try {
        // exec.run 不接 windowsVerbatimArguments；.cmd/.bat 的 /s 引号已在 plan 里拼进参数。
        const result = await exec.run(plan.argv[0], plan.argv.slice(1), { timeoutMs: timeout });
        return {
          stdout: typeof result?.stdout === 'string' ? result.stdout : '',
          stderr: typeof result?.stderr === 'string' ? result.stderr : '',
          exitCode: typeof result?.code === 'number' ? result.code : -1,
          timedOut: result?.timedOut === true,
        };
      } catch (error) {
        return {
          stdout: '',
          stderr: error instanceof Error ? error.message : String(error),
          exitCode: -1,
          timedOut: false,
        };
      }
    }
    if (typeof spawn !== 'function') {
      return {
        stdout: '',
        stderr: '体检缺少受控命令执行接口 resources.exec',
        exitCode: -1,
        timedOut: false,
      };
    }
    return new Promise((resolve) => {
      const settle = (error, stdout, stderr) => {
        const timedOut = error !== null && (error.killed === true || error.code === 'ETIMEDOUT');
        const exitCode =
          error === null
            ? 0
            : typeof error.code === 'number'
              ? error.code
              : typeof error.status === 'number'
                ? error.status
                : -1;
        resolve({
          stdout: typeof stdout === 'string' ? stdout : '',
          stderr: typeof stderr === 'string' ? stderr : String(error ?? ''),
          exitCode,
          timedOut,
        });
      };
      try {
        spawn(
          plan.argv[0],
          plan.argv.slice(1),
          {
            timeout,
            windowsHide: true,
            maxBuffer: 1024 * 1024,
            windowsVerbatimArguments: plan.windowsVerbatimArguments,
          },
          settle,
        );
      } catch (error) {
        // 测试注入或 Node 同步抛（例如 Windows 上直接拉 .cmd 会 spawn EINVAL）时，
        // 当成这一条跑不通回报，别让整份体检崩掉。
        settle(error instanceof Error ? error : new Error(String(error)), '', '');
      }
    });
  };
}

/** 版本号文件夹名比较：按数字段比，1.10.0 排在 1.2.0 后面（不按字符串比）。 */
export function compareVersionNames(left, right) {
  const a = left.split('.').map((piece) => Number(piece));
  const b = right.split('.').map((piece) => Number(piece));
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    const diff = (a[index] ?? 0) - (b[index] ?? 0);
    if (diff !== 0) {
      return diff;
    }
  }
  return 0;
}

/** 列目录里的子文件夹名；目录不存在或读不了都当空。 */
export function readDirectoryNames(path, options = {}) {
  const readDirectory = options.readDirectory ?? options.fs?.list ?? null;
  if (typeof readDirectory === 'function') {
    try {
      const entries = readDirectory(path);
      if (entries === undefined || entries === null) {
        return [];
      }
      if (Array.isArray(entries)) {
        return entries
          .filter((entry) => typeof entry === 'string')
          .filter((name) => options.isDirectory?.(name) !== false);
      }
      return Promise.resolve(entries).then((values) =>
        (Array.isArray(values) ? values : [])
          .filter((entry) => typeof entry === 'string')
          .filter((name) => options.isDirectory?.(name) !== false),
      );
    } catch {
      return [];
    }
  }
  const fs = boundFs();
  if (fs === null || typeof fs.readdirSync !== 'function') {
    return [];
  }
  try {
    return fs
      .readdirSync(path, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
  } catch {
    return [];
  }
}

/**
 * Marvis 本体装在哪：`%ProgramFiles%\Tencent\Marvis\Application\<版本号>\Marvis.exe`
 * （真机核实位置，版本号是 Application 下的子文件夹名，`PROGRAMFILES(X86)` 也试一遍）。
 * 版本号从大到小排，调用方取第一个存在的那份就是最新版本。
 */
export function marvisInstallCandidates(env, options = {}) {
  const readDirectory = options.readDirectory ?? readDirectoryNames;
  const roots = [env.PROGRAMFILES, env['PROGRAMFILES(X86)']].filter(
    (root) => typeof root === 'string' && root !== '',
  );
  const candidates = [];
  for (const root of roots) {
    const application = join(root, 'Tencent', 'Marvis', 'Application');
    const versions = readDirectory(application)
      .filter((name) => /^\d+(?:\.\d+)+$/.test(name))
      .sort(compareVersionNames)
      .reverse();
    for (const version of versions) {
      candidates.push(join(application, version, 'Marvis.exe'));
    }
  }
  return candidates;
}

/**
 * 找 Marvis.exe：只看 `Application\<版本号>\Marvis.exe`，按版本号从大到小取第一个存在的。
 * 只看文件，不跑 tasklist、不连 9222 端口，也不碰 Marvis 本体。
 */
export function createMarvisFinder(dependencies = {}) {
  const isFile = dependencies.isFile ?? fileExists;
  const readEnvironment = dependencies.readEnvironment ?? readEnvironmentFromProcess;
  const readDirectory = dependencies.readDirectory ?? readDirectoryNames;
  return async function findMarvis() {
    const env = await readEnvironment();
    if (typeof dependencies.listCache === 'function') {
      const roots = [env.PROGRAMFILES, env['PROGRAMFILES(X86)']].filter(
        (root) => typeof root === 'string' && root !== '',
      );
      for (const root of roots) {
        const application = join(root, 'Tencent', 'Marvis', 'Application');
        const entries = await dependencies.listCache(application);
        const versions = (Array.isArray(entries) ? entries : [])
          .filter((name) => /^\d+(?:\.\d+)+$/.test(name))
          .sort(compareVersionNames)
          .reverse();
        for (const version of versions) {
          const candidate = join(application, version, 'Marvis.exe');
          if (await isFile(candidate)) {
            return { found: true, where: candidate, how: 'path' };
          }
        }
      }
      return { found: false, where: null, how: null };
    }
    const allCandidates = marvisInstallCandidates(env, { readDirectory });
    const candidates = Array.isArray(allCandidates) ? allCandidates : await allCandidates;
    for (const candidate of candidates) {
      if (await isFile(candidate)) {
        return { found: true, where: candidate, how: 'path' };
      }
    }
    return { found: false, where: null, how: null };
  };
}

/**
 * 组装体检用的整套真机依赖。插件入口传 fs/exe 时走基座受控接口；
 * 单测仍可只传 executor/readEnvironment/isFile/findMarvis 等假件，不跑真实命令。
 */
export function createHealthDependencies(overrides = {}) {
  const fs = overrides.fs ?? boundFs() ?? null;
  const exec = overrides.exec ?? null;
  const listCache = overrides.listCache ?? null;
  const fileCache = overrides.fileCache ?? null;
  const isFile =
    overrides.isFile ??
    (fileCache === null ? (path) => fileExists(path, fs) : (path) => Boolean(fileCache.get(path)));
  const findMarvis =
    overrides.findMarvis ??
    createMarvisFinder({
      isFile,
      readEnvironment: overrides.readEnvironment ?? readEnvironmentFromProcess,
      readDirectory: (path) =>
        readDirectoryNames(path, {
          fs: listCache === null ? fs : { list: (target) => listCache.get(target) },
        }),
      listCache: listCache === null ? undefined : (path) => listCache.get(path),
    });
  return {
    executor:
      overrides.executor ??
      createProcessExecutor({
        exec,
        env: overrides.env,
        isFile,
        spawn: overrides.spawn,
      }),
    readEnvironment: overrides.readEnvironment ?? readEnvironmentFromProcess,
    isFile,
    findMarvis,
  };
}
