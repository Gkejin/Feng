import { mkdir, open, readFile, unlink } from 'node:fs/promises';
import { freemem, tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { parseShellCommand, type ShellStatement } from './shell-words.ts';

/**
 * 吃处理器的命令识别与跨进程并发名额。
 * 名额是系统临时目录里的锁文件：一个文件一个槽，内容写持有者进程号；
 * 进程不在了文件就算作废，下次申请时清掉重占。全机按同一套槽位算，不靠进程内计数。
 */

const HEAVY_BINARIES = new Set(['vitest', 'playwright', 'tsc', 'eslint']);
const HEAVY_SCRIPTS = new Set(['test', 'verify', 'typecheck', 'lint', 'build']);
const SLOT_DIR_NAME = 'feng-heavy-slots';
const SLOT_PREFIX = 'slot-';
const SLOT_SUFFIX = '.lock';

export const DEFAULT_HEAVY_SLOTS = 2;
export const DEFAULT_HEAVY_SILENT_MINUTES = 3;

const GB = 1024 ** 3;
// 本机 15GB、16 核，八个会话同时开着时空闲常在 2.5GB 上下：内存紧时多放重活会把机器拖死，
// 宽裕时只放 2 个又白等，所以按申请那一刻的空闲内存分档。
// 空闲不到 1GB 时一个也不放，重活先排队等内存回来（见 acquireHeavySlot）。
const STARVED_MEMORY_GB = 1 * GB;
const LOW_MEMORY_GB = 1.5 * GB;
const MID_MEMORY_GB = 5 * GB;
const HIGH_MEMORY_GB = 8 * GB;

/** 名额为 0 是在等内存：onWaiting 收到的哨兵值。 */
export const HEAVY_MEMORY_WAIT = -1;
/** 等内存时每隔多久经命令输出报一次。 */
export const HEAVY_MEMORY_WAIT_REPORT_MS = 3 * 60_000;

/** 排队时写进命令输出的一行，免得看着像卡住。 */
export function formatHeavyWaitMessage(ahead: number): string {
  if (ahead === HEAVY_MEMORY_WAIT) return '重活在等内存：空闲内存不到 1GB，回来再放行';
  return `等重活名额：前面还有 ${ahead} 个`;
}

function cleanToken(token: string): string {
  const unquoted = token.replace(/^["']|["']$/g, '');
  return basename(unquoted).replace(/\.(cmd|exe|bat|js|mjs|cjs|ts)$/i, '');
}

function isHeavyScriptName(name: string): boolean {
  const root = name.split(':')[0] ?? '';
  return HEAVY_SCRIPTS.has(root);
}

function isHeavyStatement(statement: ShellStatement): boolean {
  const tokens = statement.words.map(cleanToken);
  // 跳过 FOO=bar 这类前置环境变量。
  while (tokens.length > 0 && /^[^=]+=/.test(tokens[0] ?? '')) tokens.shift();
  if (tokens.length === 0) return false;
  const first = cleanToken(statement.words[0] ?? '');
  if (HEAVY_BINARIES.has(first)) return true;
  // pnpm / npm / npx / yarn 这类入口：后面跟的脚本名或可执行文件才算重活。
  if (first === 'pnpm' || first === 'npm' || first === 'npx' || first === 'yarn') {
    for (let i = 1; i < tokens.length; i += 1) {
      const token = tokens[i] ?? '';
      if (token.startsWith('-')) continue;
      if (HEAVY_BINARIES.has(token) || isHeavyScriptName(token)) return true;
    }
  }
  return false;
}

/** vitest/playwright/tsc/eslint，以及 pnpm、npm 跑 test/verify/typecheck/lint/build 这类脚本。
 * 折语句、分词并递归展开套壳后对每一句判：bash -c、sh -c、powershell -Command、cmd /c
 * 里包着的命令照样算重活；看不透的写法按重活处理，宁可排队、上看门狗。 */
export function isHeavyCommand(command: string): boolean {
  const parse = parseShellCommand(command);
  if (parse.ambiguous) return true;
  return parse.statements.some((statement) => isHeavyStatement(statement));
}

export function heavySlots(
  env: NodeJS.ProcessEnv = process.env,
  freeBytes: number = freemem(),
): number {
  const raw = env['PA_HEAVY_SLOTS'];
  if (raw !== undefined && raw !== '') {
    const value = Number(raw);
    if (Number.isFinite(value) && value >= 1) return Math.floor(value);
  }
  if (freeBytes < STARVED_MEMORY_GB) return 0;
  if (freeBytes < LOW_MEMORY_GB) return 1;
  if (freeBytes < MID_MEMORY_GB) return 2;
  if (freeBytes < HIGH_MEMORY_GB) return 3;
  return 4;
}

export function heavySilentMinutes(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env['PA_HEAVY_SILENT_MINUTES'];
  if (raw === undefined || raw === '') return DEFAULT_HEAVY_SILENT_MINUTES;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : DEFAULT_HEAVY_SILENT_MINUTES;
}

/** 默认用系统临时目录；PA_HEAVY_SLOT_DIR 是给测试隔离用的接缝。 */
export function getHeavySlotDir(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env['PA_HEAVY_SLOT_DIR']?.trim();
  return (configured === '' ? undefined : configured) ?? join(tmpdir(), SLOT_DIR_NAME);
}

function slotPath(dir: string, index: number): string {
  return join(dir, `${SLOT_PREFIX}${index}${SLOT_SUFFIX}`);
}

function isAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM 是有这个进程但没权限发信号，仍算占着。
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

async function readOwnerPid(file: string): Promise<number | undefined> {
  try {
    const pid = Number((await readFile(file, 'utf8')).trim());
    return Number.isInteger(pid) ? pid : undefined;
  } catch {
    return undefined;
  }
}

async function remove(file: string): Promise<void> {
  try {
    await unlink(file);
  } catch {
    // 已经被别人清掉了，没关系。
  }
}

export interface HeavySlotLease {
  release: () => Promise<void>;
}

/** 原子地抢一个槽：文件建成功了才算拿到，写进自己的进程号。 */
export async function tryAcquireHeavySlot(options: {
  slots: number;
  dir: string;
  pid?: number;
}): Promise<HeavySlotLease | undefined> {
  await mkdir(options.dir, { recursive: true });
  const pid = options.pid ?? process.pid;
  for (let index = 0; index < options.slots; index += 1) {
    const file = slotPath(options.dir, index);
    let handle = await open(file, 'wx').catch(() => undefined);
    if (!handle) {
      const owner = await readOwnerPid(file);
      if (owner === undefined || !isAlive(owner)) {
        await remove(file);
        handle = await open(file, 'wx').catch(() => undefined);
      }
    }
    if (handle) {
      try {
        await handle.writeFile(String(pid), 'utf8');
      } finally {
        await handle.close();
      }
      let released = false;
      return {
        release: async () => {
          if (released) return;
          released = true;
          await remove(file);
        },
      };
    }
  }
  return undefined;
}

/** 目前活着的占位数；顺手把进程已死的锁文件清掉。 */
export async function aliveHeavySlotCount(options: {
  slots: number;
  dir: string;
}): Promise<number> {
  let alive = 0;
  for (let index = 0; index < options.slots; index += 1) {
    const file = slotPath(options.dir, index);
    const owner = await readOwnerPid(file);
    if (owner === undefined || !isAlive(owner)) {
      await remove(file);
      continue;
    }
    alive += 1;
  }
  return alive;
}

export interface AcquireHeavySlotOptions {
  slots: number;
  dir: string;
  onWaiting?: (ahead: number) => void;
  signal?: AbortSignal;
  pollMs?: number;
  /** 测试接缝：当前空闲内存；默认 freemem。 */
  freeBytes?: () => number;
}

/** 名额满了就排队；每次前面的人数变化时回调一次，命令输出里能看见等待进度。
 * slots 为 0 是内存紧、先不放行：每次轮询按当时的空闲内存重算，内存回到 1GB 以上就放行；
 * 等内存期间每 3 分钟经同一个 onWaiting 报一次「重活在等内存」。设了 PA_HEAVY_SLOTS 时
 * slots 不会是 0，照设的不变。 */
export async function acquireHeavySlot(options: AcquireHeavySlotOptions): Promise<HeavySlotLease> {
  const pollMs = options.pollMs ?? 200;
  const freeBytes = options.freeBytes ?? freemem;
  let lastAhead = -1;
  let lastMemoryReportAt = 0;
  for (;;) {
    if (options.signal?.aborted) throw new Error('aborted');
    // 名额为 0 只在内存紧时出现：每一轮都按现在的空闲内存重算，回到 1GB 以上就放行。
    const slots = options.slots === 0 ? heavySlots(process.env, freeBytes()) : options.slots;
    if (slots > 0) {
      const lease = await tryAcquireHeavySlot({ slots, dir: options.dir });
      if (lease) return lease;
    }
    if (slots === 0) {
      const now = Date.now();
      if (now - lastMemoryReportAt >= HEAVY_MEMORY_WAIT_REPORT_MS) {
        lastMemoryReportAt = now;
        options.onWaiting?.(HEAVY_MEMORY_WAIT);
      }
    } else {
      const ahead = await aliveHeavySlotCount({ slots, dir: options.dir });
      if (ahead !== lastAhead) {
        lastAhead = ahead;
        options.onWaiting?.(ahead);
      }
    }
    await new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        clearTimeout(timer);
        reject(new Error('aborted'));
      };
      const timer = setTimeout(() => {
        options.signal?.removeEventListener('abort', onAbort);
        resolve();
      }, pollMs);
      options.signal?.addEventListener('abort', onAbort, { once: true });
    });
  }
}
