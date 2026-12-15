import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { Readable, Transform, type TransformCallback } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  EMPTY_PORTABLE_UPDATE_STATE,
  isBaseProcessAlive,
  isNewerBuild,
  isSafeUpdatePath,
  parseBuildInfo,
  parseReleaseManifest,
  RELEASE_HISTORY_DIR,
  RELEASE_MANIFEST_NAME,
  readBasePipeAddress,
  START_MODE_ARG_PREFIX,
  TOKEN_HEADER,
  type BuildInfo,
  type PortableReleaseChoice,
  type PortableUpdateFile,
  type PortableUpdateState,
  type ReleaseManifest,
  type ReleasePackage,
} from '@feng/contracts';
import { resolveRuntimeDataDirs } from './data-root';
import { isLoginStartArg } from './login-item';
import { PORTABLE_LAYOUT as L } from './portable-layout';
import { plainFs } from './plain-fs';
import { openZip } from './release-zip';

const { createReadStream, createWriteStream, readFileSync, writeFileSync } = plainFs;
const { copyFile, link, lstat, mkdir, readFile, readdir, realpath, rename, rm, writeFile } =
  plainFs.promises;

/**
 * 便携版一键更新：查新版 → 后台取包、在「程序.新」拼出新版并逐个核 → 用户点「重启完成更新」或下次打开时，
 * 根目录的启动器把整个「程序」换成新版，新版起不来就换回旧版。全程不读写「数据」。
 * 方案见记忆仓库 项目/风/方案/总体方案/16-十四、打包更新和回滚.md。
 */

/** 风在 GitHub 上的仓库：更新来源留空时，从它的最新发布取新版。 */
export const RELEASE_REPOSITORY = 'Gkejin/Feng';
const GITHUB_LATEST_MANIFEST = `https://github.com/${RELEASE_REPOSITORY}/releases/latest/download/${RELEASE_MANIFEST_NAME}`;
const GITHUB_RELEASES_API = `https://api.github.com/repos/${RELEASE_REPOSITORY}/releases?per_page=20`;
/** 退回旧版时写进新拼的「程序」：这一份以前的新版不再自动装，用户点「更新到」照样能装。 */
export const PINNED_FILE = '.不自动更新.json';
/**
 * 装失败过的那一版记在「程序」里：跨重启留着，同一份不再自动装。
 * 和启动器写的「更新结果」分开：那份只是给用户看一次的消息，读完就删。
 */
const FAILED_FILE = '.装失败过.json';
/** 启动器写在「程序」旁边的日志不归这里；这里只认根目录下换启动器时用的两个临时名。 */
const LAUNCHER_NEXT = '.新';
const LAUNCHER_OLD = '.旧';
const MAX_MANIFEST_BYTES = 8 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 30_000;
const DOWNLOAD_IDLE_MS = 60_000;
const FIRST_CHECK_DELAY_MS = 30_000;
const CHECK_INTERVAL_MS = 3 * 60 * 60 * 1000;
const LAUNCHER_REFRESH_DELAY_MS = 20_000;
const USER_AGENT = 'Feng-Updater';
/** 交给启动器前请后台收手：等它退出最多这么久，超了照样换版。 */
export const BASE_SHUTDOWN_TIMEOUT_MS = 60_000;
const BASE_SHUTDOWN_POLL_MS = 200;
const PREPARE_TIMEOUT_MS = 10_000;
/**
 * 命令行动作参数：只对当前这一份启动算数，转给启动器换上的新版后不能带过去，
 * 否则新版带着 --更新 又查一遍、查不到就退出只剩后台，带着 --退出 则一起来就退。
 * --启动档= 同样只对当前这一趟有意义（它们的前缀在 @feng/contracts 统一）。
 */
const UPDATE_ARG = '--更新';
const QUIT_ARG = '--退出';

export type UpdateSource =
  | {
      readonly kind: 'web';
      readonly manifestUrl: string;
      readonly label: string;
      readonly github: boolean;
    }
  | { readonly kind: 'folder'; readonly folder: string; readonly label: string };

/** 设置里的「更新来源」：留空走 GitHub；https:// 开头是清单地址（以 / 结尾当文件夹）；盘符开头是本机文件夹。 */
export function resolveUpdateSource(
  raw: string,
): UpdateSource | { readonly kind: 'invalid'; readonly reason: string } {
  const value = raw.trim();
  if (value === '') {
    return {
      kind: 'web',
      manifestUrl: GITHUB_LATEST_MANIFEST,
      label: 'GitHub 上风的发布',
      github: true,
    };
  }
  if (/^https:\/\//iu.test(value)) {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      return { kind: 'invalid', reason: '更新来源的地址写得不对' };
    }
    if (url.username !== '' || url.password !== '') {
      return { kind: 'invalid', reason: '更新来源的地址里不能带账号密码' };
    }
    const manifest = url.pathname.endsWith('/') ? new URL(RELEASE_MANIFEST_NAME, url) : url;
    return { kind: 'web', manifestUrl: manifest.href, label: manifest.host, github: false };
  }
  if (/^[A-Za-z]:[\\/]/u.test(value)) {
    const folder = resolve(value);
    return { kind: 'folder', folder, label: `本机文件夹 ${folder}` };
  }
  return {
    kind: 'invalid',
    reason: '更新来源只认三种：留空（从 GitHub 取）、https:// 开头的地址、本机文件夹的完整路径',
  };
}

/** 一份清单在哪：网上的按地址，本机的按所在文件夹；包都在清单旁边。 */
type ManifestPlace =
  | { readonly kind: 'web'; readonly url: string }
  | { readonly kind: 'folder'; readonly dir: string };

interface LocatedManifest {
  readonly manifest: ReleaseManifest;
  readonly place: ManifestPlace;
}

interface Build {
  readonly version: string;
  readonly builtAt: string;
}

/** 请后台关停后怎么等它退：默认发 SIGTERM、看 pid 还在不在、每 200 毫秒看一次。 */
export interface BaseShutdownOptions {
  readonly timeoutMs?: number;
  readonly pollMs?: number;
  readonly alive?: (pid: number) => boolean;
  readonly signal?: (pid: number) => void;
  readonly wait?: (ms: number) => Promise<void>;
}

/** 启动器没换成时写的结果：rolledBack 是新版起不来、换回了旧版；notSwapped 是这次没换，备好的新版还在。 */
interface LauncherResult {
  readonly kind: 'rolledBack' | 'notSwapped';
  readonly from: string;
  readonly to: string;
  readonly toBuiltAt: string;
  readonly reason: string;
}

/**
 * 命令行更新等设置的那一扇门：等到了就查新版，没等到只报「设置还没到」，由外壳决定挂起或按失败收场。
 * 这样第二实例只负责转交，不会在查不到设置时让主实例 process.exit(1)。
 */
export interface StartupUpdateSettingsGate {
  /** 设置到了照旧查新版；没到就不查，也不给主实例一个失败结果去退出。 */
  readonly ready: () => boolean;
  readonly check: (manual: boolean) => Promise<PortableUpdateState>;
}

/** 查新版前先看设置到没到；没到就只回一句等待，绝不进会按失败退出主实例的流程。 */
export function checkWithSettingsGate(
  gate: StartupUpdateSettingsGate,
  manual: boolean,
): Promise<PortableUpdateState> {
  return gate.ready() ? gate.check(manual) : Promise.resolve(EMPTY_PORTABLE_UPDATE_STATE);
}

export interface PortableUpdateDeps {
  /** 「程序」文件夹：打包后是主程序所在的文件夹。 */
  readonly programRoot: string;
  /** 便携根目录（「程序」的上一级）；旧的平铺结构和开发时是 null，这时不能一键更新。 */
  readonly portableRoot: string | null;
  readonly packaged: boolean;
  /** 读不到「程序\版本.json」时用的版本号（app.getVersion()）。 */
  readonly fallbackVersion: string;
  /** 设置里的「更新来源」。 */
  readonly source: () => string;
  /** 设置里的「怎么更新」：auto 自己查、查到就备好；manual 只在用户点「检查更新」时查，点「更新到」才备。 */
  readonly mode: () => 'auto' | 'manual';
  /** 下载的包放这里：系统临时目录下的一层，不放进「数据」。 */
  readonly tempRoot: string;
  /** 这次启动的参数（process.argv）：起启动器换版本时原样带过去，见到 --更新完成 就写「启动成功」。 */
  readonly argv: readonly string[];
  /** 设置到了没：没到时命令行更新和自动查新版先等，别按空来源走 GitHub。 */
  readonly settingsReady?: () => boolean;
  readonly fetchImpl?: typeof fetch;
  readonly spawnImpl?: typeof spawn;
  /** 交给启动器前请后台收手：等它退出的上限、判活、发信号和等待，单测替换。 */
  readonly baseShutdown?: BaseShutdownOptions;
  readonly now?: () => Date;
  readonly onState?: (state: PortableUpdateState) => void;
  readonly log?: (message: string, error?: unknown) => void;
}

export interface PortableUpdateService {
  readonly state: () => PortableUpdateState;
  /** 查新版；有新版、能一键更新、又不在跳过的那几份里，就接着在后台备好。manual 是用户点的「检查更新」。 */
  check(manual?: boolean): Promise<PortableUpdateState>;
  /** 装某一份：'latest' 是最新版（跳过的也装），别的是「装别的版本」列表里的 id。 */
  install(id: string): Promise<PortableUpdateState>;
  /** 「装别的版本」列表：本机文件夹列「历史」里的，GitHub 列最近的发布；别的来源没有。 */
  releases(): Promise<readonly PortableReleaseChoice[]>;
  /** 新版备好了：先请后台收手，再起启动器去换，调用方随后退出风。 */
  apply(): Promise<PortableUpdateState>;
  /** 连上基座后收拾：读启动器留下的结果、认出备好没换的新版、换根目录的启动器。 */
  afterStart(): Promise<void>;
  /** 新版连上基座：带着 --更新完成 起来的，写「启动成功」让启动器收工。 */
  markHealthy(): void;
  startAutoCheck(): void;
  dispose(): void;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isInside(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function sameBuild(a: Build, b: Build): boolean {
  return a.version === b.version && Date.parse(a.builtAt) === Date.parse(b.builtAt);
}

/** 清单里的时间给人看：11-29 19:40。 */
function shortTime(iso: string): string {
  const time = new Date(iso);
  if (Number.isNaN(time.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(time.getMonth() + 1)}-${pad(time.getDate())} ${pad(time.getHours())}:${pad(time.getMinutes())}`;
}

function describeBuild(build: Build): string {
  const at = shortTime(build.builtAt);
  return at === '' ? build.version : `${build.version}（${at} 打包）`;
}

async function sha256Of(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path) as AsyncIterable<Buffer>) hash.update(chunk);
  return hash.digest('hex');
}

/** 本机文件夹里的文件：必须是普通文件、真实位置不越出那个文件夹。 */
async function checkedFolderFile(dir: string, path: string): Promise<number> {
  const info = await lstat(path);
  if (info.isSymbolicLink() || !info.isFile()) throw new Error(`不是普通文件：${path}`);
  if (!isInside(await realpath(dir), await realpath(path)))
    throw new Error(`文件越出了发布文件夹：${path}`);
  return info.size;
}

function readJsonFile(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/u, '')) as unknown;
}

function readLauncherResult(path: string): LauncherResult | null {
  try {
    const value = readJsonFile(path) as Record<string, unknown>;
    const kind = value['kind'];
    if (kind !== 'rolledBack' && kind !== 'notSwapped') return null;
    const text = (key: string): string => {
      const field = value[key];
      return typeof field === 'string' ? field : '';
    };
    return {
      kind,
      from: text('from'),
      to: text('to'),
      toBuiltAt: text('toBuiltAt'),
      reason: text('reason'),
    };
  } catch {
    return null;
  }
}

function readBuild(path: string): Build | null {
  try {
    const value = readJsonFile(path) as Record<string, unknown>;
    return typeof value['version'] === 'string' && typeof value['builtAt'] === 'string'
      ? { version: value['version'], builtAt: value['builtAt'] }
      : null;
  } catch {
    return null;
  }
}

class BaseMismatch extends Error {}

export function createPortableUpdateService(deps: PortableUpdateDeps): PortableUpdateService {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const spawnImpl = deps.spawnImpl ?? spawn;
  const now = deps.now ?? (() => new Date());
  const log =
    deps.log ?? ((message: string, error?: unknown) => console.error(message, error ?? ''));
  const programRoot = resolve(deps.programRoot);
  const portableRoot = deps.portableRoot === null ? null : resolve(deps.portableRoot);
  const stagedDir = portableRoot === null ? null : join(portableRoot, L.stagedDir);
  const resultPath = join(programRoot, L.resultFile);
  const failedPath = join(programRoot, FAILED_FILE);

  let buildInfo: BuildInfo | null = null;
  if (deps.packaged) {
    try {
      buildInfo = parseBuildInfo(readJsonFile(join(programRoot, L.versionFile)));
    } catch {
      buildInfo = null;
    }
  }
  const current: Build = buildInfo ?? { version: deps.fallbackVersion, builtAt: '' };
  const canUpdate = deps.packaged && portableRoot !== null && buildInfo !== null;
  const cannotReason = !deps.packaged
    ? '开发时不更新：打包出来的风才会自己更新'
    : portableRoot === null
      ? '这一份是旧的摆法，没法一键更新：到 GitHub 下载新版解压到新文件夹，再把「数据」挪过去'
      : '读不到这一份的版本文件，没法一键更新：到 GitHub 下载新版解压到新文件夹，再把「数据」挪过去';

  let state: PortableUpdateState = {
    ...EMPTY_PORTABLE_UPDATE_STATE,
    currentVersion: current.version,
    currentBuiltAt: current.builtAt,
    latestVersion: current.version,
    latestBuiltAt: current.builtAt,
    canUpdate,
    message: canUpdate ? '' : cannotReason,
  };
  let busy = false;
  let disposed = false;
  let failed: Build | null = readBuild(failedPath);
  let latestKnown: LocatedManifest | null = null;
  let choices = new Map<string, ManifestPlace>();
  const timers: ReturnType<typeof setTimeout>[] = [];
  const controller = new AbortController();

  const update = (patch: Partial<PortableUpdateState>): PortableUpdateState => {
    state = { ...state, ...patch };
    const view = { ...state, source: sourceLabel() };
    deps.onState?.(view);
    return view;
  };

  async function fetchOk(url: string, init: RequestInit = {}): Promise<Response> {
    const response = await fetchImpl(url, {
      ...init,
      headers: {
        'user-agent': USER_AGENT,
        ...(init.headers as Record<string, string> | undefined),
      },
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(FETCH_TIMEOUT_MS)]),
    });
    if (!response.ok) throw new Error(`${new URL(url).host} 返回 ${response.status}`);
    return response;
  }

  async function readManifest(place: ManifestPlace): Promise<ReleaseManifest> {
    let raw: string;
    if (place.kind === 'web') {
      const response = await fetchOk(place.url);
      raw = await response.text();
    } else {
      const path = join(place.dir, RELEASE_MANIFEST_NAME);
      if ((await checkedFolderFile(place.dir, path)) > MAX_MANIFEST_BYTES)
        throw new Error('更新清单太大');
      raw = await readFile(path, 'utf8');
    }
    if (raw.length > MAX_MANIFEST_BYTES) throw new Error('更新清单太大');
    const manifest = parseReleaseManifest(JSON.parse(raw.replace(/^\uFEFF/u, '')) as unknown);
    if (manifest === null) throw new Error('更新清单的格式不对');
    return manifest;
  }

  function latestPlace(source: UpdateSource): ManifestPlace {
    return source.kind === 'web'
      ? { kind: 'web', url: source.manifestUrl }
      : { kind: 'folder', dir: source.folder };
  }

  /** 取一个包到本机：本机文件夹里的就地用，网上的下到临时目录；大小和校验值都对上才交出去。 */
  async function packageFile(place: ManifestPlace, pkg: ReleasePackage): Promise<string> {
    if (place.kind === 'folder') {
      const path = join(place.dir, pkg.name);
      if ((await checkedFolderFile(place.dir, path)) !== pkg.size)
        throw new Error(`${pkg.name} 的大小和清单对不上`);
      update({ message: `正在核对 ${pkg.name}…`, receivedBytes: 0, totalBytes: 0 });
      if ((await sha256Of(path)) !== pkg.sha256)
        throw new Error(`${pkg.name} 的校验值和清单对不上`);
      return path;
    }
    await mkdir(deps.tempRoot, { recursive: true });
    const target = join(deps.tempRoot, pkg.name);
    try {
      const info = await lstat(target);
      if (info.isFile() && info.size === pkg.size && (await sha256Of(target)) === pkg.sha256)
        return target;
    } catch {
      // 没下过
    }
    await rm(target, { force: true });
    const partial = `${target}.下载中`;
    await rm(partial, { force: true });
    const url = new URL(pkg.name, place.url).href;
    const idle = new AbortController();
    let timer = setTimeout(() => idle.abort(new Error('下载一分钟没动静')), DOWNLOAD_IDLE_MS);
    try {
      const response = await fetchImpl(url, {
        headers: { 'user-agent': USER_AGENT },
        signal: AbortSignal.any([controller.signal, idle.signal]),
      });
      if (!response.ok)
        throw new Error(`下载 ${pkg.name} 时 ${new URL(url).host} 返回 ${response.status}`);
      if (response.body === null) throw new Error(`${pkg.name} 下下来是空的`);
      let received = 0;
      const hash = createHash('sha256');
      const counter = new Transform({
        transform(chunk: Buffer, _encoding: BufferEncoding, callback: TransformCallback) {
          clearTimeout(timer);
          timer = setTimeout(() => idle.abort(new Error('下载一分钟没动静')), DOWNLOAD_IDLE_MS);
          received += chunk.length;
          if (received > pkg.size) {
            callback(new Error(`${pkg.name} 比清单写的大，停了`));
            return;
          }
          hash.update(chunk);
          update({ receivedBytes: received, totalBytes: pkg.size });
          callback(null, chunk);
        },
      });
      await pipeline(
        Readable.from(response.body as unknown as AsyncIterable<Uint8Array>),
        counter,
        createWriteStream(partial, { flags: 'wx' }),
      );
      if (received !== pkg.size || hash.digest('hex') !== pkg.sha256) {
        throw new Error(`${pkg.name} 下得不完整或被改过`);
      }
      await rename(partial, target);
      return target;
    } catch (error: unknown) {
      await rm(partial, { force: true }).catch(() => undefined);
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * 把包解进「程序.新」：完整包解全；差量包只解改过的，其余从 sourceRoot（默认「程序」）里拿
   * （同一块盘上先建硬链接，不行再复制），每个都按清单核过。
   */
  async function assemble(
    manifest: ReleaseManifest,
    zipPath: string,
    kind: 'full' | 'delta',
    target: string,
    sourceRoot: string = programRoot,
  ): Promise<void> {
    const wanted = new Map<string, PortableUpdateFile>(
      manifest.files.map((file) => [file.path, file]),
    );
    const done = new Set<string>();
    const zip = await openZip(zipPath);
    try {
      const rawEntries = zip.entries.filter((entry) => !entry.name.endsWith('/'));
      const fullRoot = '风';
      const fullPrefix = `${fullRoot}/`;
      const wrapped =
        kind === 'full' &&
        rawEntries.length > 0 &&
        rawEntries.every((entry) => entry.name.startsWith(fullPrefix));
      if (
        kind === 'full' &&
        rawEntries.some((entry) => entry.name.startsWith(fullPrefix)) &&
        !wrapped
      ) {
        throw new Error('完整包里有的文件不在「风」文件夹里');
      }
      // 新完整包外面套「风」，旧完整包是平铺的；去掉这一层后走同一套核对和解开规则。
      const entries = rawEntries.map((entry) => ({
        ...entry,
        name: wrapped ? entry.name.slice(fullPrefix.length) : entry.name,
      }));
      const prefix = `${L.programDir}/`;
      let total = 0;
      for (const entry of entries) {
        if (entry.name === L.launcher) continue;
        if (!entry.name.startsWith(prefix)) throw new Error(`包里有不该有的东西：${entry.name}`);
        total += entry.size;
      }
      let extracted = 0;
      update({
        message: `正在拼新版 ${describeBuild(manifest)}…`,
        receivedBytes: 0,
        totalBytes: total,
      });
      for (const entry of entries) {
        if (entry.name === L.launcher) continue;
        const path = entry.name.slice(prefix.length);
        const file = wanted.get(path);
        if (!isSafeUpdatePath(path) || file === undefined)
          throw new Error(`包里多了清单里没有的文件：${path}`);
        if (done.has(path.toLowerCase())) throw new Error(`包里同一个文件出现了两次：${path}`);
        const destination = join(target, ...path.split('/'));
        await mkdir(dirname(destination), { recursive: true });
        const result = await zip.extract(entry, destination, (bytes) => {
          extracted += bytes;
          update({ receivedBytes: extracted });
        });
        if (result.size !== file.size || result.sha256 !== file.sha256) {
          throw new Error(`包里的文件和清单对不上：${path}`);
        }
        done.add(path.toLowerCase());
      }
    } finally {
      await zip.close();
    }
    const missing = manifest.files.filter((file) => !done.has(file.path.toLowerCase()));
    if (kind === 'full') {
      if (missing.length > 0) throw new Error(`完整包里缺了文件：${missing[0]?.path ?? ''}`);
      return;
    }
    update({ message: `正在核对没变的文件…`, receivedBytes: 0, totalBytes: 0 });
    for (const file of missing) {
      const source = join(sourceRoot, ...file.path.split('/'));
      const destination = join(target, ...file.path.split('/'));
      let info;
      try {
        info = await lstat(source);
      } catch {
        throw new BaseMismatch(`现在的程序里缺了 ${file.path}`);
      }
      if (info.isSymbolicLink() || !info.isFile() || info.size !== file.size) {
        throw new BaseMismatch(`现在的程序里 ${file.path} 变了`);
      }
      if ((await sha256Of(source)) !== file.sha256)
        throw new BaseMismatch(`现在的程序里 ${file.path} 变了`);
      await mkdir(dirname(destination), { recursive: true });
      try {
        await link(source, destination);
      } catch {
        await copyFile(source, destination);
        if ((await sha256Of(destination)) !== file.sha256)
          throw new Error(`复制 ${file.path} 时出了错`);
      }
    }
  }

  /** 把底版完整包里「程序」下的文件原样解到 target，不对清单：纯差量测试版的完整包是底版，拿它补差量包没带的文件。 */
  async function unpackBase(zipPath: string, target: string): Promise<void> {
    const zip = await openZip(zipPath);
    try {
      for (const entry of zip.entries) {
        if (entry.name.endsWith('/')) continue;
        const name = entry.name.startsWith('风/') ? entry.name.slice('风/'.length) : entry.name;
        const prefix = `${L.programDir}/`;
        if (!name.startsWith(prefix)) continue;
        const path = name.slice(prefix.length);
        if (!isSafeUpdatePath(path)) throw new Error(`底版包里有不该有的路径：${path}`);
        const destination = join(target, ...path.split('/'));
        await mkdir(dirname(destination), { recursive: true });
        await zip.extract(entry, destination, () => undefined);
      }
    } finally {
      await zip.close();
    }
  }

  /** 在「程序.新」拼好一份并写就绪标记；pin 是退回旧版时记下的最新一份，之后它以前的不再自动装。 */
  async function stage(
    located: LocatedManifest,
    allowDelta: boolean,
    pin: Build | null,
  ): Promise<PortableUpdateState> {
    if (stagedDir === null || portableRoot === null) throw new Error(cannotReason);
    const { manifest, place } = located;
    // 不要求现装的就是差量包的底版：没变的文件逐个按清单核，对不上再退到完整包。
    const delta = allowDelta && manifest.delta !== null ? manifest.delta : null;
    const label = describeBuild(manifest);
    const attempt = async (kind: 'full' | 'delta') => {
      // 纯差量测试版的完整包是底版：先把底版解到旁边，再拿差量包补成新版。
      if (kind === 'full' && manifest.deltaOnly === true && manifest.delta !== null) {
        const baseZip = await packageFile(place, manifest.full);
        const baseDir = `${stagedDir}.底版`;
        await rm(baseDir, { recursive: true, force: true });
        try {
          await unpackBase(baseZip, baseDir);
          const deltaZip = await packageFile(place, manifest.delta);
          await rm(stagedDir, { recursive: true, force: true });
          await mkdir(stagedDir);
          await assemble(manifest, deltaZip, 'delta', stagedDir, baseDir);
        } finally {
          await rm(baseDir, { recursive: true, force: true }).catch(() => undefined);
        }
        return;
      }
      const pkg = kind === 'delta' && delta !== null ? delta : manifest.full;
      update({
        phase: 'downloading',
        delta: kind === 'delta',
        notice: '',
        message: place.kind === 'web' ? `正在下载 ${label}…` : `正在准备 ${label}…`,
        receivedBytes: 0,
        totalBytes: place.kind === 'web' ? pkg.size : 0,
      });
      const zipPath = await packageFile(place, pkg);
      await rm(stagedDir, { recursive: true, force: true });
      await mkdir(stagedDir);
      await assemble(manifest, zipPath, kind, stagedDir);
    };
    try {
      if (delta !== null) {
        try {
          await attempt('delta');
        } catch (error: unknown) {
          if (!(error instanceof BaseMismatch)) throw error;
          log(`差量包用不上，改下完整包：${error.message}`);
          await attempt('full');
        }
      } else {
        await attempt('full');
      }
      if (pin !== null)
        await writeFile(join(stagedDir, PINNED_FILE), `${JSON.stringify(pin)}\n`, 'utf8');
      await writeFile(
        join(stagedDir, L.readyMarker),
        `${JSON.stringify({ version: manifest.version, builtAt: manifest.builtAt, stagedAt: now().toISOString() })}\n`,
        'utf8',
      );
    } catch (error: unknown) {
      await rm(stagedDir, { recursive: true, force: true }).catch(() => undefined);
      throw error;
    }
    // 换成了别的一份：上次没装成的那份不再拦着；下好的包用完就删。
    if (failed !== null && !sameBuild(failed, manifest)) {
      await rememberFailed(null);
      await rm(resultPath, { force: true }).catch(() => undefined);
    }
    if (place.kind === 'web')
      await rm(deps.tempRoot, { recursive: true, force: true }).catch(() => undefined);
    return update({
      phase: 'staged',
      latestVersion: manifest.version,
      latestBuiltAt: manifest.builtAt,
      notes: manifest.notes,
      receivedBytes: 0,
      totalBytes: 0,
      message: `新版 ${label} 已备好，重启风就换上`,
      notice: `新版 ${label} 已备好`,
    });
  }

  function stagedBuild(): Build | null {
    return stagedDir === null ? null : readBuild(join(stagedDir, L.readyMarker));
  }

  function pinned(): Build | null {
    return readBuild(join(programRoot, PINNED_FILE));
  }

  /** 记下这一版装失败过，跨重启不再自动装；传 null 是这份不拦着了，把记录删掉。 */
  async function rememberFailed(build: Build | null): Promise<void> {
    failed = build;
    try {
      if (build === null) await rm(failedPath, { force: true });
      else await writeFile(failedPath, `${JSON.stringify(build)}\n`, 'utf8');
    } catch (error: unknown) {
      log('记下装失败的那一版没成', error);
    }
  }

  async function run(task: () => Promise<PortableUpdateState>): Promise<PortableUpdateState> {
    if (busy || disposed) return state;
    busy = true;
    try {
      return await task();
    } finally {
      busy = false;
    }
  }

  async function checkNow(manual: boolean): Promise<PortableUpdateState> {
    // 设置还没到：来源只是一张空牌，先不查，等到了再按本机文件夹或网址取清单。
    if (deps.settingsReady && !deps.settingsReady()) {
      return update({ phase: 'idle', message: '设置还没到，等设置到了再查新版' });
    }
    const source = resolveUpdateSource(deps.source());
    if (source.kind === 'invalid') return update({ phase: 'error', message: source.reason });
    // 用户自己点了检查：上次没装成的提示看过了，状态栏不再挂着。
    if (manual && state.phase !== 'staged') update({ notice: '' });
    update({ phase: 'checking', message: '正在查新版…' });
    let located: LocatedManifest;
    try {
      const place = latestPlace(source);
      located = { manifest: await readManifest(place), place };
    } catch (error: unknown) {
      return update({
        phase: 'error',
        checkedAt: now().toISOString(),
        message: `查新版没成：${messageOf(error)}`,
      });
    }
    latestKnown = located;
    const { manifest } = located;
    update({
      checkedAt: now().toISOString(),
      latestVersion: manifest.version,
      latestBuiltAt: manifest.builtAt,
      notes: manifest.notes,
    });
    const staged = stagedBuild();
    if (!isNewerBuild(manifest, current)) {
      return update({
        phase: staged === null ? 'idle' : 'staged',
        message: staged === null ? `已经是最新版 ${describeBuild(current)}` : state.message,
      });
    }
    if (!canUpdate)
      return update({
        phase: 'idle',
        message: `有新版 ${describeBuild(manifest)}。${cannotReason}`,
      });
    if (staged !== null && sameBuild(staged, manifest)) {
      return update({
        phase: 'staged',
        message: `新版 ${describeBuild(manifest)} 已备好，重启风就换上`,
        notice: `新版 ${describeBuild(manifest)} 已备好`,
      });
    }
    if (deps.mode() === 'manual') {
      return update({
        phase: 'idle',
        message: `有新版 ${describeBuild(manifest)}：点「更新到 ${manifest.version}」先在后台备好，备好后重启风就换上`,
      });
    }
    if (!manual && failed !== null && sameBuild(failed, manifest)) {
      return update({
        phase: 'error',
        message: `有新版 ${describeBuild(manifest)}；这一版装过没成，不自动装，要装就点「更新到 ${manifest.version}」`,
      });
    }
    const pin = pinned();
    if (!manual && pin !== null && !isNewerBuild(manifest, pin)) {
      return update({
        phase: 'idle',
        message: `有新版 ${describeBuild(manifest)}；你退回过旧版，这一版不自动装，要装就点「更新到」`,
      });
    }
    try {
      return await stage(located, true, null);
    } catch (error: unknown) {
      log('准备新版没成', error);
      return update({ phase: 'error', message: `准备新版没成：${messageOf(error)}` });
    }
  }

  /** 更新来源现读设置：设置没到就不提前查，免得按空来源走 GitHub。 */
  function sourceLabel(): string {
    const source = resolveUpdateSource(deps.source());
    return source.kind === 'invalid' ? '' : source.label;
  }

  /** 这一趟的数据文件夹：地址文件在它下面的「运行」里，和窗口壳用同一套算法。 */
  function dataRoot(): string {
    return resolveRuntimeDataDirs(
      process.env,
      { isPackaged: deps.packaged, exeDir: programRoot, devRepoRoot: programRoot },
      deps.argv,
    ).folder;
  }

  /**
   * 交给启动器之前先请后台收手：读「数据\运行\基座地址.json」，带令牌调 /shutdown/prepare 让它停派新活，
   * 再照 daemon.ts 请旧后台退出的写法发 SIGTERM，等它退出最多 60 秒。
   * 读不到地址、调不通就照旧交给启动器：启动器换版前还会再请一次。
   */
  async function quietBaseBeforeUpdate(): Promise<void> {
    const address = await readBasePipeAddress(dataRoot()).catch(() => null);
    if (address === null) return;
    update({ message: '等后台把手上的活收好' });
    try {
      const response = await fetchImpl(
        `http://127.0.0.1:${String(address.port)}/shutdown/prepare`,
        {
          method: 'POST',
          headers: { [TOKEN_HEADER]: address.token },
          signal: AbortSignal.timeout(PREPARE_TIMEOUT_MS),
        },
      );
      if (!response.ok) throw new Error(`基座没答应收手：HTTP ${String(response.status)}`);
    } catch (error: unknown) {
      log('请后台收手没成，照旧交给启动器', error);
      return;
    }
    await waitForBaseExit(address.pid);
  }

  /** 请后台正常关停，等它真的退了；等到上限照样往下走，别把换版卡在这里。 */
  async function waitForBaseExit(pid: number): Promise<void> {
    const options = deps.baseShutdown ?? {};
    const timeoutMs = options.timeoutMs ?? BASE_SHUTDOWN_TIMEOUT_MS;
    const pollMs = options.pollMs ?? BASE_SHUTDOWN_POLL_MS;
    const alive = options.alive ?? isBaseProcessAlive;
    const wait =
      options.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    const signal =
      options.signal ??
      ((target: number): void => {
        process.kill(target, 'SIGTERM');
      });
    try {
      signal(pid);
    } catch {
      // 信号发不出去（进程已经退了、或者没权限）：照 pid 判断就行，不必再等。
      return;
    }
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (!alive(pid)) return;
      await wait(pollMs);
    }
    if (alive(pid)) log('后台没在上限内退出，照旧交给启动器换版');
  }

  return {
    state: () => ({ ...state, source: sourceLabel() }),

    check: (manual = false) => {
      if (!deps.packaged) return Promise.resolve(update({ phase: 'idle', message: cannotReason }));
      return run(() => checkNow(manual));
    },

    install: (id) =>
      run(async () => {
        if (!canUpdate) return update({ phase: 'error', message: cannotReason });
        try {
          if (id === 'latest') {
            const source = resolveUpdateSource(deps.source());
            if (source.kind === 'invalid')
              return update({ phase: 'error', message: source.reason });
            const place = latestPlace(source);
            const located = { manifest: await readManifest(place), place };
            latestKnown = located;
            if (!isNewerBuild(located.manifest, current)) {
              return update({ phase: 'idle', message: `已经是最新版 ${describeBuild(current)}` });
            }
            await rememberFailed(null);
            await rm(resultPath, { force: true }).catch(() => undefined);
            return await stage(located, true, null);
          }
          const place = choices.get(id);
          if (place === undefined)
            return update({ phase: 'error', message: '这个版本不在列表里了，重新打开列表再选' });
          const manifest = await readManifest(place);
          const newest = latestKnown?.manifest ?? null;
          const older = newest !== null && isNewerBuild(newest, manifest);
          return await stage({ manifest, place }, false, older && newest !== null ? newest : null);
        } catch (error: unknown) {
          log('装这一版没成', error);
          return update({ phase: 'error', message: `装这一版没成：${messageOf(error)}` });
        }
      }),

    async releases() {
      const source = resolveUpdateSource(deps.source());
      const found = new Map<string, ManifestPlace>();
      const list: PortableReleaseChoice[] = [];
      const add = (id: string, place: ManifestPlace, build: Build, date: string) => {
        found.set(id, place);
        list.push({
          id,
          version: build.version,
          builtAt: build.builtAt,
          date,
          current:
            build.builtAt === '' ? build.version === current.version : sameBuild(build, current),
        });
      };
      if (source.kind === 'folder') {
        const dirs = [source.folder];
        try {
          const history = join(source.folder, RELEASE_HISTORY_DIR);
          for (const name of await readdir(history)) dirs.push(join(history, name));
        } catch {
          // 还没有旧版
        }
        for (const dir of dirs) {
          try {
            const manifest = await readManifest({ kind: 'folder', dir });
            add(`folder:${dir}`, { kind: 'folder', dir }, manifest, manifest.builtAt);
          } catch {
            // 坏的、不完整的跳过
          }
        }
      } else if (source.kind === 'web' && source.github) {
        const response = await fetchOk(GITHUB_RELEASES_API, {
          headers: { accept: 'application/vnd.github+json' },
        });
        const releases = (await response.json()) as unknown;
        if (Array.isArray(releases)) {
          for (const release of releases as Record<string, unknown>[]) {
            if (release['draft'] === true || release['prerelease'] === true) continue;
            const tag = typeof release['tag_name'] === 'string' ? release['tag_name'] : '';
            const assets = Array.isArray(release['assets'])
              ? (release['assets'] as Record<string, unknown>[])
              : [];
            const asset = assets.find((item) => item['name'] === RELEASE_MANIFEST_NAME);
            const url = asset?.['browser_download_url'];
            const version = tag.replace(/^v/u, '');
            if (
              typeof url !== 'string' ||
              !url.startsWith('https://') ||
              !/^\d+\.\d+\.\d+/u.test(version)
            )
              continue;
            const date = typeof release['published_at'] === 'string' ? release['published_at'] : '';
            add(`web:${url}`, { kind: 'web', url }, { version, builtAt: '' }, date);
          }
        }
      }
      choices = found;
      return list.sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
    },

    async apply() {
      if (!canUpdate || portableRoot === null)
        return update({ phase: 'error', message: cannotReason });
      if (stagedBuild() === null) return update({ phase: 'error', message: '还没有备好的新版' });
      const launcher = join(portableRoot, L.launcher);
      try {
        await lstat(launcher);
      } catch {
        return update({ phase: 'error', message: `根目录的启动器不见了：${launcher}` });
      }
      await quietBaseBeforeUpdate();
      const pass = deps.argv.slice(1).filter(
        (arg) =>
          arg !== L.finishArg &&
          arg !== L.verifyArg &&
          arg !== UPDATE_ARG &&
          arg !== QUIT_ARG &&
          !arg.startsWith(START_MODE_ARG_PREFIX) &&
          // 换版是用户点的（按钮或 风.exe --更新），新版要把窗口打开：开机自启那两个参数不带过去。
          // 带过去新版就照「开机只起后台」起来，任务栏和窗口都没有（2026-12-15 换 d093998 时就这样，
          // 主会话按规矩用 --开机启动 --background 起的风）。
          !isLoginStartArg(arg),
      );
      spawnImpl(launcher, [L.finishArg, ...pass], {
        cwd: portableRoot,
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      }).unref();
      return update({ phase: 'applying', notice: '', message: '风正在退出，换上新版后会自己打开' });
    },

    async afterStart() {
      if (!canUpdate || portableRoot === null || stagedDir === null) return;
      const result = readLauncherResult(resultPath);
      // 结果只报一次：读过就删；「这一版装失败过、不再自动装」另记一份，跨重启留着。
      if (result !== null) await rm(resultPath, { force: true }).catch(() => undefined);
      if (result?.kind === 'rolledBack') {
        await rememberFailed({ version: result.to, builtAt: result.toBuiltAt });
        update({
          phase: 'error',
          message: `上次更新到 ${result.to} 没成：${result.reason}。已换回 ${result.from}，这一版不再自动装。`,
          notice: `更新没成，已换回 ${result.from}`,
        });
      } else if (result?.kind === 'notSwapped') {
        update({ phase: 'error', message: `上次没换成：${result.reason}` });
      }
      const staged = stagedBuild();
      if (staged !== null) {
        update({
          phase: 'staged',
          latestVersion: staged.version,
          latestBuiltAt: staged.builtAt,
          message: `新版 ${describeBuild(staged)} 已备好，重启风就换上`,
          notice: `新版 ${describeBuild(staged)} 已备好`,
        });
      } else {
        // 没写就绪标记的是上次没拼完的，留着只会占地方。
        await rm(stagedDir, { recursive: true, force: true }).catch(() => undefined);
      }
      const timer = setTimeout(() => {
        void refreshLauncher(portableRoot, programRoot).catch((error: unknown) =>
          log('换根目录的启动器没成', error),
        );
      }, LAUNCHER_REFRESH_DELAY_MS);
      timer.unref?.();
      timers.push(timer);
    },

    markHealthy() {
      if (!canUpdate || !deps.argv.includes(L.verifyArg)) return;
      try {
        writeFileSync(join(programRoot, L.healthyMarker), `${now().toISOString()}\n`, 'utf8');
      } catch (error: unknown) {
        log('新版已连上基座，但「启动成功」没写成，启动器会当新版没起来', error);
      }
    },

    startAutoCheck() {
      if (!canUpdate || disposed) return;
      // 到点再看设置：设置没到不查，中途改成手动下一次也不查。
      const tick = () => {
        if (deps.settingsReady && !deps.settingsReady()) return;
        if (deps.mode() === 'auto') void this.check(false);
      };
      const first = setTimeout(tick, FIRST_CHECK_DELAY_MS);
      const every = setInterval(tick, CHECK_INTERVAL_MS);
      first.unref?.();
      every.unref?.();
      timers.push(first, every);
    },

    dispose() {
      disposed = true;
      controller.abort(new Error('风正在退出'));
      for (const timer of timers.splice(0)) {
        clearTimeout(timer);
        clearInterval(timer);
      }
    },
  };
}

/**
 * 「程序」里带的启动器和根目录那份不一样，就换上：先写到旁边，再改名顶替；旧的还开着删不掉，下次再删。
 * 换了返回 true。
 */
export async function refreshLauncher(portableRoot: string, programRoot: string): Promise<boolean> {
  const target = join(portableRoot, L.launcher);
  const next = `${target}${LAUNCHER_NEXT}`;
  const old = `${target}${LAUNCHER_OLD}`;
  await rm(old, { force: true }).catch(() => undefined);
  let fresh: Buffer;
  try {
    fresh = await readFile(join(programRoot, ...L.bundledLauncher.split('/')));
  } catch {
    return false;
  }
  let existing: Buffer | null;
  try {
    existing = await readFile(target);
  } catch {
    existing = null;
  }
  if (existing?.equals(fresh) === true) return false;
  await rm(next, { force: true });
  await writeFile(next, fresh, { flag: 'wx' });
  if (existing !== null) await rename(target, old);
  try {
    await rename(next, target);
  } catch (error: unknown) {
    if (existing !== null) await rename(old, target).catch(() => undefined);
    throw error;
  }
  await rm(old, { force: true }).catch(() => undefined);
  return true;
}
