/**
 * 便携版一键更新的契约：发布清单（feng-update.json）、「程序」文件夹里的版本文件（版本.json）、
 * 界面看到的更新状态。壳、界面和打包脚本（scripts/build-release.mjs）照的都是这一份。
 */
export type PortableUpdatePhase =
  'idle' | 'checking' | 'downloading' | 'staged' | 'applying' | 'error';

/** 「程序」文件夹里一个文件：相对「程序」的路径（用 / 分隔）、校验值和大小。 */
export interface PortableUpdateFile {
  readonly path: string;
  readonly sha256: string;
  readonly size: number;
}

/**
 * 一个包：名字是发布清单旁边的文件名。完整包是根目录启动器加整个「程序」文件夹，普通用户第一次下载的就是它；
 * 差量包只装「程序」里相对底版改过和新加的文件。
 */
export interface ReleasePackage {
  readonly name: string;
  readonly size: number;
  readonly sha256: string;
}

/** 差量包的底版按版本号加打包时间认：手上这一份两样都对上才用它，否则下完整包。 */
export interface ReleaseDelta extends ReleasePackage {
  readonly from: string;
  readonly fromBuiltAt: string;
}

/** 发布清单：每次出发布写一份，和完整包、差量包放在一起（源码的「发布」文件夹，或 GitHub 发布）。 */
export interface ReleaseManifest {
  readonly product: '风';
  readonly version: string;
  /** 打包时间（ISO）：同一个版本号打了几次，靠它认哪份新。 */
  readonly builtAt: string;
  /** 打包时的提交，读不到是空串。 */
  readonly commit: string;
  /** 「程序」里的主程序。 */
  readonly executable: string;
  /** 「程序」文件夹里的全部文件；拼好后逐个按它核。 */
  readonly files: readonly PortableUpdateFile[];
  readonly full: ReleasePackage;
  readonly delta: ReleaseDelta | null;
  /** 本机测试版纯差量出包：跳过重压完整包，full 沿用底版完整包元数据，仅靠 delta 升级。 */
  readonly deltaOnly?: boolean;
  readonly notes: string;
}

/** 「程序」文件夹里的 版本.json：这一份是哪个版本、什么时候打的。 */
export interface BuildInfo {
  readonly product: '风';
  readonly version: string;
  readonly builtAt: string;
  readonly commit: string;
  readonly dirty: boolean;
}

export const RELEASE_MANIFEST_NAME = 'feng-update.json';
/** 发布文件夹里放旧版的子文件夹：每出一版，打包脚本把上一版的清单和完整包挪进来，「装别的版本」从这里列。 */
export const RELEASE_HISTORY_DIR = '历史';
/** 单个包的上限：超过就当出错，不下。 */
export const MAX_RELEASE_PACKAGE_BYTES = 1024 * 1024 * 1024;

export interface PortableUpdateState {
  readonly phase: PortableUpdatePhase;
  readonly currentVersion: string;
  readonly currentBuiltAt: string;
  readonly latestVersion: string;
  readonly latestBuiltAt: string;
  readonly notes: string;
  readonly message: string;
  /** 状态栏要提示的一句话：新版备好了、上次更新没成；空串不提示。 */
  readonly notice: string;
  /** 从哪取新版，人话：「GitHub 上风的发布」或「本机文件夹 D:\…」。 */
  readonly source: string;
  readonly receivedBytes: number;
  readonly totalBytes: number;
  /** 这次下的是差量包。 */
  readonly delta: boolean;
  /** 上次查新版的时间（ISO），没查过是空串。 */
  readonly checkedAt: string;
  /** 这一份能不能一键更新：只有新结构的打包版能。 */
  readonly canUpdate: boolean;
}

/** 「装别的版本」列表里的一项；id 只有主进程认得，界面原样带回去。 */
export interface PortableReleaseChoice {
  readonly id: string;
  readonly version: string;
  /** 打包时间（ISO）；GitHub 的发布列表里读不到，是空串。 */
  readonly builtAt: string;
  /** 发布时间（ISO）；本机文件夹里的就是打包时间。 */
  readonly date: string;
  /** 就是现在用着的这一份。 */
  readonly current: boolean;
}

export const EMPTY_PORTABLE_UPDATE_STATE: PortableUpdateState = {
  phase: 'idle',
  currentVersion: '',
  currentBuiltAt: '',
  latestVersion: '',
  latestBuiltAt: '',
  notes: '',
  message: '',
  notice: '',
  source: '',
  receivedBytes: 0,
  totalBytes: 0,
  delta: false,
  checkedAt: '',
  canUpdate: false,
};

const VERSION_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const SHA256_RE = /^[a-fA-F0-9]{64}$/;
const COMMIT_RE = /^(?:[0-9a-f]{7,40})?$/;
const PACKAGE_NAME_RE = /^[0-9A-Za-z._-]+\.zip$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 打包时间只认带时区的 ISO 时间，读不出来的当坏。 */
function isIsoTime(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value) &&
    !Number.isNaN(Date.parse(value))
  );
}

function parsePackage(value: unknown): ReleasePackage | null {
  if (!isRecord(value)) return null;
  const { name, size, sha256 } = value;
  if (
    typeof name !== 'string' ||
    !PACKAGE_NAME_RE.test(name) ||
    typeof size !== 'number' ||
    !Number.isSafeInteger(size) ||
    size <= 0 ||
    size > MAX_RELEASE_PACKAGE_BYTES ||
    typeof sha256 !== 'string' ||
    !SHA256_RE.test(sha256)
  ) {
    return null;
  }
  return { name, size, sha256: sha256.toLowerCase() };
}

function parseFiles(value: unknown): PortableUpdateFile[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > 20000) return null;
  const files: PortableUpdateFile[] = [];
  const seen = new Set<string>();
  let total = 0;
  for (const raw of value) {
    if (!isRecord(raw)) return null;
    const { path, sha256, size } = raw;
    if (
      typeof path !== 'string' ||
      !isSafeUpdatePath(path) ||
      seen.has(path.toLowerCase()) ||
      typeof sha256 !== 'string' ||
      !SHA256_RE.test(sha256) ||
      typeof size !== 'number' ||
      !Number.isSafeInteger(size) ||
      size < 0
    ) {
      return null;
    }
    // Windows 不分大小写：只差大小写的两条会落到同一个文件上。
    seen.add(path.toLowerCase());
    total += size;
    files.push({ path, sha256: sha256.toLowerCase(), size });
  }
  return total > 2 * 1024 * 1024 * 1024 ? null : files;
}

export function parseReleaseManifest(value: unknown): ReleaseManifest | null {
  if (!isRecord(value) || value['product'] !== '风') return null;
  const { version, builtAt, commit, executable, notes } = value;
  if (
    typeof version !== 'string' ||
    !VERSION_RE.test(version) ||
    !isIsoTime(builtAt) ||
    typeof commit !== 'string' ||
    !COMMIT_RE.test(commit) ||
    typeof executable !== 'string' ||
    !isSafeUpdatePath(executable) ||
    (notes !== undefined && (typeof notes !== 'string' || notes.length > 4000))
  ) {
    return null;
  }
  const files = parseFiles(value['files']);
  if (!files?.some((file) => file.path === executable)) return null;
  const full = parsePackage(value['full']);
  if (full === null) return null;
  let delta: ReleaseDelta | null = null;
  const rawDelta = value['delta'];
  if (rawDelta !== undefined && rawDelta !== null) {
    const base = parsePackage(rawDelta);
    if (
      base === null ||
      !isRecord(rawDelta) ||
      typeof rawDelta['from'] !== 'string' ||
      !VERSION_RE.test(rawDelta['from']) ||
      !isIsoTime(rawDelta['fromBuiltAt']) ||
      base.name === full.name
    ) {
      return null;
    }
    delta = { ...base, from: rawDelta['from'], fromBuiltAt: rawDelta['fromBuiltAt'] };
  }
  const rawDeltaOnly = value['deltaOnly'];
  if (rawDeltaOnly !== undefined && typeof rawDeltaOnly !== 'boolean') {
    return null;
  }
  if (rawDeltaOnly === true && delta === null) {
    return null;
  }
  return {
    product: '风',
    version,
    builtAt,
    commit,
    executable,
    files,
    full,
    delta,
    ...(rawDeltaOnly === true ? { deltaOnly: true } : {}),
    notes: notes ?? '',
  };
}

export function parseBuildInfo(value: unknown): BuildInfo | null {
  if (!isRecord(value) || value['product'] !== '风') return null;
  const { version, builtAt, commit, dirty } = value;
  if (
    typeof version !== 'string' ||
    !VERSION_RE.test(version) ||
    !isIsoTime(builtAt) ||
    typeof commit !== 'string' ||
    !COMMIT_RE.test(commit) ||
    typeof dirty !== 'boolean'
  ) {
    return null;
  }
  return { product: '风', version, builtAt, commit, dirty };
}

const FORBIDDEN_UPDATE_ROOTS = new Set(['数据', '更新', '.数据-打包时挪开', '数据-打包时挪开']);
const WINDOWS_DEVICE_STEMS = new Set(['CON', 'PRN', 'AUX', 'NUL', 'CONIN$', 'CONOUT$', 'CLOCK$']);

/** Windows 认设备名时连扩展一起算：CON.txt、com1.log 都还是设备；主名尾部的点空格也会被吃掉。 */
function isWindowsDeviceName(part: string): boolean {
  const stem = (part.split('.', 1)[0] ?? '').replace(/[. ]+$/u, '').toUpperCase();
  return WINDOWS_DEVICE_STEMS.has(stem) || /^(?:COM|LPT)[1-9¹²³]$/u.test(stem);
}

/** Windows 文件名里不能有控制字符，出现了也一律当成不可信路径。 */
function hasControlCharacter(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/** 包里和清单里的路径：相对「程序」、用 / 分隔，不许越出去、不许碰数据目录、不许是设备名。 */
export function isSafeUpdatePath(path: string): boolean {
  if (
    path === '' ||
    /[\\<>:"|?*]/u.test(path) ||
    path.startsWith('/') ||
    hasControlCharacter(path)
  ) {
    return false;
  }
  if (/^[A-Za-z]:/u.test(path)) return false;
  const parts = path.split('/');
  // Windows 会把段尾的点和空格规范化掉：数据./x 会落到 数据/x，必须先挡住。
  if (parts.some((part) => part === '' || part === '.' || part === '..' || /[. ]$/u.test(part))) {
    return false;
  }
  if (parts.some(isWindowsDeviceName)) return false;
  const root = parts[0]?.replace(/[. ]+$/u, '').toLowerCase() ?? '';
  return !FORBIDDEN_UPDATE_ROOTS.has(root);
}

/** 预发布号按 . 拆段逐段比：纯数字段按数值，数字段小于文本段，前面都相同时段多的大。 */
function comparePrerelease(left: string, right: string): number {
  const aParts = left.split('.');
  const bParts = right.split('.');
  const count = Math.max(aParts.length, bParts.length);
  for (let index = 0; index < count; index += 1) {
    const aPart = aParts[index];
    const bPart = bParts[index];
    if (aPart === undefined && bPart === undefined) continue;
    if (aPart === undefined) return -1;
    if (bPart === undefined) return 1;
    const aNumeric = /^\d+$/u.test(aPart);
    const bNumeric = /^\d+$/u.test(bPart);
    if (aNumeric && bNumeric) {
      const difference = Number(aPart) - Number(bPart);
      if (difference !== 0) return difference > 0 ? 1 : -1;
      continue;
    }
    if (aNumeric) return -1;
    if (bNumeric) return 1;
    if (aPart < bPart) return -1;
    if (aPart > bPart) return 1;
  }
  return 0;
}

export function comparePortableVersions(left: string, right: string): number {
  const parse = (value: string) => {
    const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/.exec(value);
    if (match === null) return null;
    return {
      numbers: [Number(match[1]), Number(match[2]), Number(match[3])] as const,
      pre: match[4] ?? '',
    };
  };
  const a = parse(left);
  const b = parse(right);
  if (a === null || b === null) return 0;
  for (let index = 0; index < a.numbers.length; index += 1) {
    const difference = (a.numbers[index] ?? 0) - (b.numbers[index] ?? 0);
    if (difference !== 0) return difference;
  }
  if (a.pre === b.pre) return 0;
  if (a.pre === '') return 1;
  if (b.pre === '') return -1;
  return comparePrerelease(a.pre, b.pre);
}

/**
 * 发布的这一份比手上这一份新吗：版本号大就新；版本号一样再比打包时间，开发者本机每打一次包都认得出。
 * 手上这一份读不出打包时间时，只按版本号比。
 */
export function isNewerBuild(
  latest: { readonly version: string; readonly builtAt: string },
  current: { readonly version: string; readonly builtAt: string },
): boolean {
  const byVersion = comparePortableVersions(latest.version, current.version);
  if (byVersion !== 0) return byVersion > 0;
  const latestTime = Date.parse(latest.builtAt);
  const currentTime = Date.parse(current.builtAt);
  if (Number.isNaN(latestTime) || Number.isNaN(currentTime)) return false;
  return latestTime > currentTime;
}

export function isPortableUpdateState(value: unknown): value is PortableUpdateState {
  if (!isRecord(value)) return false;
  return (
    ['idle', 'checking', 'downloading', 'staged', 'applying', 'error'].includes(
      String(value['phase']),
    ) &&
    typeof value['currentVersion'] === 'string' &&
    typeof value['currentBuiltAt'] === 'string' &&
    typeof value['latestVersion'] === 'string' &&
    typeof value['latestBuiltAt'] === 'string' &&
    typeof value['notes'] === 'string' &&
    typeof value['message'] === 'string' &&
    typeof value['notice'] === 'string' &&
    typeof value['source'] === 'string' &&
    typeof value['receivedBytes'] === 'number' &&
    typeof value['totalBytes'] === 'number' &&
    typeof value['delta'] === 'boolean' &&
    typeof value['checkedAt'] === 'string' &&
    typeof value['canUpdate'] === 'boolean'
  );
}

export function isPortableReleaseChoices(
  value: unknown,
): value is readonly PortableReleaseChoice[] {
  return (
    Array.isArray(value) &&
    value.every(
      (item: unknown) =>
        isRecord(item) &&
        typeof item['id'] === 'string' &&
        typeof item['version'] === 'string' &&
        typeof item['builtAt'] === 'string' &&
        typeof item['date'] === 'string' &&
        typeof item['current'] === 'boolean',
    )
  );
}
