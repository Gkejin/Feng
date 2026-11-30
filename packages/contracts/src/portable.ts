/**
 * 免安装文件夹版在壳、基座、界面之间共用的约定：
 * 一、用户选的外部路径怎么存成「上次盘符 + 相对路径」两段，换了盘符或挪了程序文件夹怎么解析回来；
 * 二、数据盘读写出错时，基座怎么告诉壳（壳再告诉界面出横幅、停写）。
 * 只用字符串运算，不引 node:path：界面和预加载脚本也要能用。
 */

/** 存进库里的外部路径带这个前缀；没有前缀的是老值（整条绝对路径），照样能解析。 */
export const EXTERNAL_PATH_PREFIX = 'pa-path:';

/** 设置里存外部路径的项：写进库前编码成两段，读出来时按这台电脑解析回绝对路径。 */
export const EXTERNAL_PATH_SETTING_KEYS: readonly string[] = ['memory.rulesPath'];

/** 存的时候在程序文件夹里：只记相对程序文件夹的那一段，整个文件夹挪到哪都跟着走。 */
interface ProgramRelativePath {
  readonly base: 'program';
  readonly rest: string;
}

/** 存的时候在程序文件夹外：记上次的盘符和盘符以下那段，外加当时程序在哪个盘。 */
interface DriveRelativePath {
  readonly base: 'drive';
  readonly drive: string;
  readonly rest: string;
  /** 存的时候程序所在的盘；和 drive 相同说明这个文件跟着移动硬盘走。老值里是空串。 */
  readonly programDrive: string;
}

export type StoredExternalPath = ProgramRelativePath | DriveRelativePath;

export interface ExternalPathContext {
  /** 程序文件夹：打包后是 exe 所在文件夹，开发时是仓库根目录。 */
  readonly programRoot: string;
}

export interface ResolveExternalPathContext extends ExternalPathContext {
  readonly exists: (path: string) => boolean;
}

export interface ResolvedExternalPath {
  /** ok：这台电脑上找到了；missing：哪条候选都不在，界面给「找不到，重新选」。 */
  readonly status: 'ok' | 'missing';
  /** 找到时是实际位置；找不到时是最可能的那条，界面拿它显示。 */
  readonly path: string;
  /** 上次存的完整路径，「重新指定」对话框照它显示。 */
  readonly lastPath: string;
  /** 和上次存的位置不同：盘符变了或程序文件夹挪了，按新位置找到的。 */
  readonly moved: boolean;
}

/** 盘符写成 `E:`；网络路径、相对路径没有盘符，给空串。 */
export function driveOf(path: string): string {
  const match = /^([A-Za-z]):/.exec(path);
  return match === null ? '' : `${(match[1] ?? '').toUpperCase()}:`;
}

function toBackslashes(path: string): string {
  return path.replace(/\//g, '\\');
}

function trimTrailingSlashes(path: string): string {
  // 盘根 E:\ 留着末尾的反斜杠，去掉就成了「E: 盘的当前目录」。
  return /^[A-Za-z]:\\$/.test(path) ? path : path.replace(/\\+$/, '');
}

function joinWindows(root: string, rest: string): string {
  const head = trimTrailingSlashes(toBackslashes(root));
  const tail = toBackslashes(rest).replace(/^\\+/, '');
  if (tail === '') {
    return head;
  }
  return head.endsWith('\\') ? `${head}${tail}` : `${head}\\${tail}`;
}

function isDriveAbsolute(path: string): boolean {
  return /^[A-Za-z]:\\/.test(path);
}

/** 在程序文件夹里就给出相对那一段，不在给 null；Windows 路径不分大小写。 */
function relativeToRoot(path: string, root: string): string | null {
  const normalizedRoot = trimTrailingSlashes(toBackslashes(root));
  if (normalizedRoot === '') {
    return null;
  }
  const prefix = normalizedRoot.endsWith('\\') ? normalizedRoot : `${normalizedRoot}\\`;
  if (path.toLowerCase() === normalizedRoot.toLowerCase()) {
    return '';
  }
  if (!path.toLowerCase().startsWith(prefix.toLowerCase())) {
    return null;
  }
  return path.slice(prefix.length);
}

/** 把用户选的绝对路径编成两段存库；空串、网络路径、相对路径原样存。 */
export function encodeExternalPath(path: string, context: ExternalPathContext): string {
  const normalized = toBackslashes(path.trim());
  if (!isDriveAbsolute(normalized)) {
    return normalized;
  }
  const insideProgram = relativeToRoot(normalized, context.programRoot);
  const stored: StoredExternalPath =
    insideProgram !== null
      ? { base: 'program', rest: insideProgram }
      : {
          base: 'drive',
          drive: driveOf(normalized),
          rest: normalized.slice(3),
          programDrive: driveOf(context.programRoot),
        };
  return `${EXTERNAL_PATH_PREFIX}${JSON.stringify(stored)}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 读回存的值：带前缀的按两段解，老值的绝对路径也拆成两段；解不出来给 null。 */
export function decodeExternalPath(value: string): StoredExternalPath | null {
  if (value.startsWith(EXTERNAL_PATH_PREFIX)) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(value.slice(EXTERNAL_PATH_PREFIX.length)) as unknown;
    } catch {
      return null;
    }
    if (!isRecord(parsed) || typeof parsed['rest'] !== 'string') {
      return null;
    }
    if (parsed['base'] === 'program') {
      return { base: 'program', rest: parsed['rest'] };
    }
    if (parsed['base'] === 'drive' && typeof parsed['drive'] === 'string') {
      return {
        base: 'drive',
        drive: driveOf(parsed['drive']),
        rest: parsed['rest'],
        programDrive:
          typeof parsed['programDrive'] === 'string' ? driveOf(parsed['programDrive']) : '',
      };
    }
    return null;
  }
  const normalized = toBackslashes(value.trim());
  if (!isDriveAbsolute(normalized)) {
    return null;
  }
  return { base: 'drive', drive: driveOf(normalized), rest: normalized.slice(3), programDrive: '' };
}

/**
 * 按这台电脑解析存的外部路径，依次试：
 * 程序文件夹里的 → 现在的程序文件夹；跟着移动硬盘走的 → 现在程序所在的盘；最后才试上次的原位置。
 * 老值不知道当时程序在哪个盘，原位置找不到时再试一次现在程序所在的盘。
 * 都不在就给 missing，不抛错：调用方据此提示「找不到，重新选」。
 */
export function resolveExternalPath(
  value: string,
  context: ResolveExternalPathContext,
): ResolvedExternalPath {
  const stored = decodeExternalPath(value);
  if (stored === null) {
    // 空串、网络路径、相对路径、坏值：原样交回，不猜。
    const plain = value.startsWith(EXTERNAL_PATH_PREFIX) ? '' : value;
    const status = plain === '' || context.exists(plain) ? 'ok' : 'missing';
    return { status, path: plain, lastPath: plain, moved: false };
  }
  if (stored.base === 'program') {
    const path = joinWindows(context.programRoot, stored.rest);
    return {
      status: context.exists(path) ? 'ok' : 'missing',
      path,
      lastPath: path,
      moved: false,
    };
  }
  const original = joinWindows(`${stored.drive}\\`, stored.rest);
  const currentDrive = driveOf(context.programRoot);
  const followProgram = joinWindows(`${currentDrive}\\`, stored.rest);
  const candidates: string[] = [];
  const followsDrive = stored.programDrive !== '' && stored.programDrive === stored.drive;
  if (followsDrive && currentDrive !== '') {
    candidates.push(followProgram);
  }
  candidates.push(original);
  if (stored.programDrive === '' && currentDrive !== '' && currentDrive !== stored.drive) {
    candidates.push(followProgram);
  }
  for (const candidate of candidates) {
    if (context.exists(candidate)) {
      return {
        status: 'ok',
        path: candidate,
        lastPath: original,
        moved: candidate.toLowerCase() !== original.toLowerCase(),
      };
    }
  }
  return { status: 'missing', path: candidates[0] ?? original, lastPath: original, moved: false };
}

/** 体检插件的命令事件：首次启动、换电脑、「去登录」的窗口关掉后，壳叫它重跑一遍。 */
export const HEALTH_COMMAND_EVENT = 'health/command';

/** 基座经 parentPort 报给壳：数据盘读写出错，已经停下写入。 */
export const STORE_FAULT_MESSAGE_TYPE = 'store/fault';

export interface StoreFaultMessage {
  readonly type: typeof STORE_FAULT_MESSAGE_TYPE;
  /** SQLite 或系统给的错误码，原样留给日志和「看原始输出」。 */
  readonly code: string;
  /** 一句原因，给日志和横幅的「看原因」。 */
  readonly reason: string;
  readonly at: number;
}

export function parseStoreFaultMessage(value: unknown): StoreFaultMessage | null {
  if (!isRecord(value) || value['type'] !== STORE_FAULT_MESSAGE_TYPE) {
    return null;
  }
  const code = value['code'];
  const reason = value['reason'];
  const at = value['at'];
  if (typeof code !== 'string' || typeof reason !== 'string' || typeof at !== 'number') {
    return null;
  }
  return { type: STORE_FAULT_MESSAGE_TYPE, code, reason, at };
}

/** 这次打开算哪一种：这份数据第一次打开、换了一台电脑、同一台电脑再打开。 */
export type PortableOpenKind = 'first' | 'new-computer' | 'same-computer';

/** 开始菜单入口：在且是自己的、没有、在但指向旧位置或不是自己建的、这个平台没有开始菜单。 */
export type StartMenuState = 'present' | 'missing' | 'stale' | 'unsupported';

/** 壳报给界面的便携运行状态：体检卡多出的几行、拔盘横幅、数据存不进去的挡板都从这里取。 */
export interface PortableStateView {
  /** 数据文件夹：用户的「我的」和程序的「缓存」都在它下面。 */
  readonly dataRoot: string;
  /** 这次运行实际写日志的文件夹；挡板时是临时目录。 */
  readonly logsDir: string;
  readonly programRoot: string;
  readonly computerName: string;
  readonly openKind: PortableOpenKind;
  /** 上次打开时的电脑名；第一次打开是 null。 */
  readonly previousComputerName: string | null;
  /** 程序所在的盘和上次不同，比如移动硬盘从 F 盘变成 E 盘。 */
  readonly driveChange: { readonly from: string; readonly to: string } | null;
  readonly startMenu: StartMenuState;
  /** 数据盘读写出错、已停写；点「重新连上」成功后回到 null。 */
  readonly storageFault: StoreFaultMessage | null;
  /** 数据目录写不进去，三栏不出、只出挡板；能写时是 null。 */
  readonly dataBlock: { readonly path: string; readonly reason: string } | null;
}

export interface PortableActionResult {
  readonly ok: boolean;
  /** 没成时的一句原因。 */
  readonly reason?: string;
}
