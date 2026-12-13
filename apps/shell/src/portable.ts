import * as nodeFs from 'node:fs';
import { dirname, join } from 'node:path';
import { driveOf, type PortableOpenKind } from '@feng/contracts';

/**
 * 免安装文件夹版在壳里的那一半：程序文件夹现算、数据目录先探能不能写、
 * 记下这份数据上次在哪台电脑、哪个盘打开过，判断这次算第一次打开、换了电脑还是同一台电脑。
 */

/** 程序文件夹：打包后是 exe 所在文件夹，开发时是仓库根目录。现算，不落盘。 */
export function resolveProgramRoot(options: {
  readonly isPackaged: boolean;
  readonly execPath: string;
  readonly devRepoRoot: string;
}): string {
  return options.isPackaged ? dirname(options.execPath) : options.devRepoRoot;
}

export interface ProbeFs {
  mkdirSync(path: string, options: { recursive: true }): unknown;
  writeFileSync(path: string, data: string): void;
  readFileSync(path: string, encoding: 'utf8'): string;
  unlinkSync(path: string): void;
}

export type ProbeResult =
  { readonly ok: true } | { readonly ok: false; readonly path: string; readonly reason: string };

/** 系统错误码翻成一句人话；认不得的原样带上错误信息。 */
export function describeWriteError(error: unknown): string {
  const code =
    typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined;
  switch (code) {
    case 'EACCES':
    case 'EPERM':
      return '没有写入权限';
    case 'EROFS':
      return '这块盘是只读的';
    case 'ENOSPC':
      return '盘满了';
    case 'ENOENT':
    case 'ENODEV':
    case 'ENXIO':
      return '找不到这个位置，盘可能没插好';
    case 'EIO':
      return '盘读写出错';
    default:
      return error instanceof Error ? error.message : String(error);
  }
}

const PROBE_FILE_PREFIX = '.写入探测-';

/**
 * 先把各层目录建好，再在数据根目录里真写一个小文件、读回来、删掉：
 * 只读盘、没权限、盘满、盘没插好都在这一步暴露，不等到基座开库时才炸。
 */
export function probeDataDirs(
  root: string,
  dirs: readonly string[],
  fs: ProbeFs = nodeFs,
  pid: number = process.pid,
): ProbeResult {
  for (const dir of [root, ...dirs]) {
    try {
      fs.mkdirSync(dir, { recursive: true });
    } catch (error: unknown) {
      return { ok: false, path: dir, reason: describeWriteError(error) };
    }
  }
  const probe = join(root, `${PROBE_FILE_PREFIX}${pid}`);
  const content = `风 ${pid}`;
  try {
    fs.writeFileSync(probe, content);
    if (fs.readFileSync(probe, 'utf8') !== content) {
      return { ok: false, path: root, reason: '写进去的内容读回来对不上' };
    }
    fs.unlinkSync(probe);
  } catch (error: unknown) {
    return { ok: false, path: root, reason: describeWriteError(error) };
  }
  return { ok: true };
}

/** 记在数据根目录里的打开记录，跟着数据走。 */
export const PORTABLE_RECORD_FILE = '便携状态.json';

export interface PortableRecord {
  readonly version: 1;
  /** 这份数据第一次打开的时间（ISO）。 */
  readonly firstOpenedAt: string;
  /** 上次打开时的电脑名。 */
  readonly computerName: string;
  /** 上次的程序文件夹。 */
  readonly programRoot: string;
  /** 已经建过管家群、说过第一句。 */
  readonly welcomed: boolean;
}

export interface OpenFacts {
  readonly kind: PortableOpenKind;
  readonly computerName: string;
  readonly previousComputerName: string | null;
  readonly programRoot: string;
  readonly driveChange: { readonly from: string; readonly to: string } | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 读打开记录：没有或坏了都给 null，当作这份数据第一次打开。 */
export function parsePortableRecord(text: string | null): PortableRecord | null {
  if (text === null) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    return null;
  }
  if (
    !isRecord(parsed) ||
    parsed['version'] !== 1 ||
    typeof parsed['firstOpenedAt'] !== 'string' ||
    typeof parsed['computerName'] !== 'string' ||
    typeof parsed['programRoot'] !== 'string'
  ) {
    return null;
  }
  return {
    version: 1,
    firstOpenedAt: parsed['firstOpenedAt'],
    computerName: parsed['computerName'],
    programRoot: parsed['programRoot'],
    welcomed: parsed['welcomed'] === true,
  };
}

/** 只看电脑名判断换没换电脑；盘符变了不算换电脑，单独报出来。 */
export function assessOpen(
  previous: PortableRecord | null,
  current: { readonly computerName: string; readonly programRoot: string },
): OpenFacts {
  const from = previous === null ? '' : driveOf(previous.programRoot);
  const to = driveOf(current.programRoot);
  const driveChange = from !== '' && to !== '' && from !== to ? { from, to } : null;
  if (previous === null) {
    return {
      kind: 'first',
      computerName: current.computerName,
      previousComputerName: null,
      programRoot: current.programRoot,
      driveChange: null,
    };
  }
  const sameComputer = previous.computerName.toLowerCase() === current.computerName.toLowerCase();
  return {
    kind: sameComputer ? 'same-computer' : 'new-computer',
    computerName: current.computerName,
    previousComputerName: previous.computerName,
    programRoot: current.programRoot,
    driveChange,
  };
}

export function nextPortableRecord(
  previous: PortableRecord | null,
  facts: OpenFacts,
  welcomed: boolean,
  now: Date,
): PortableRecord {
  return {
    version: 1,
    firstOpenedAt: previous?.firstOpenedAt ?? now.toISOString(),
    computerName: facts.computerName,
    programRoot: facts.programRoot,
    welcomed: welcomed || previous?.welcomed === true,
  };
}

export interface RecordFs {
  readFileSync(path: string, encoding: 'utf8'): string;
  writeFileSync(path: string, data: string): void;
  renameSync(from: string, to: string): void;
}

export function readPortableRecord(root: string, fs: RecordFs = nodeFs): PortableRecord | null {
  try {
    return parsePortableRecord(fs.readFileSync(join(root, PORTABLE_RECORD_FILE), 'utf8'));
  } catch {
    return null;
  }
}

/** 先写同目录临时文件再改名替换，拔盘时最多丢这一次，不会留下写了一半的文件。 */
export function writePortableRecord(
  root: string,
  record: PortableRecord,
  fs: RecordFs = nodeFs,
): void {
  const target = join(root, PORTABLE_RECORD_FILE);
  const temp = `${target}.写入中`;
  fs.writeFileSync(temp, `${JSON.stringify(record, null, 2)}\n`);
  fs.renameSync(temp, target);
}
