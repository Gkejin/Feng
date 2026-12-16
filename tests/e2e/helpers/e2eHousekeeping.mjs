/**
 * 端到端开跑前收拾本机（全局准备 e2eGlobalSetup.mjs 调）：
 * 1. 上次没退的 风副本、feng-e2e-product-* 里的 Electron 结束掉，打出可用内存。
 *    它们白占 1GB 以上内存，把可用内存压到 1.5GB 以下，派活的内存闸门就把名额算成 0（2026-12-12）。
 *    只在握着机器级 e2e 锁之后调：别的端到端这时不在跑，这两类目录里还活着的 Electron 只会是孤儿。
 * 2. 运行数据/ 第一层只认 我的、设置、缓存、运行（外加维护者的 私人词.txt、换版用完的空 临时/），
 *    多出来的报名字、停下：data-layout 端到端查的就是这条，放错了它一直红（2026-12-11 t2139）。
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { freemem } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';

/** 孤儿 Electron 所在目录的特征：路径里有这一段就算。 */
const ORPHAN_DIR_RE = /[\\/](风副本|feng-e2e-product-[^\\/]*)[\\/]/iu;
const ELECTRON_NAME_RE = /^(electron|风)\.exe$/iu;

/** 一个进程是不是上次端到端没退的 Electron：按进程名，再看可执行文件或命令行落在两类副本目录里。 */
export function isOrphanElectron(proc) {
  if (!ELECTRON_NAME_RE.test(String(proc?.name ?? ''))) return false;
  return (
    ORPHAN_DIR_RE.test(String(proc?.path ?? '')) ||
    ORPHAN_DIR_RE.test(String(proc?.commandLine ?? ''))
  );
}

/** 列本机的 Electron 进程（只 Windows；别的系统回空，不挡开跑）。 */
export function listElectronProcesses() {
  if (process.platform !== 'win32') return [];
  const script =
    "Get-CimInstance Win32_Process -Filter \"Name='electron.exe' or Name='风.exe'\" | " +
    'Select-Object ProcessId,ParentProcessId,Name,ExecutablePath,CommandLine | ConvertTo-Json -Compress';
  let text;
  try {
    text = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 30_000,
    }).trim();
  } catch {
    return [];
  }
  if (text === '') return [];
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return [];
  }
  return (Array.isArray(parsed) ? parsed : [parsed]).map((row) => ({
    pid: Number(row?.ProcessId) || 0,
    parentPid: Number(row?.ParentProcessId) || 0,
    name: String(row?.Name ?? ''),
    path: String(row?.ExecutablePath ?? ''),
    commandLine: String(row?.CommandLine ?? ''),
  }));
}

/** 孤儿里只留最上面那一层（父进程不是孤儿的），按进程树结束，子进程跟着走。 */
export function orphanRoots(processes) {
  const orphans = processes.filter(isOrphanElectron);
  const ids = new Set(orphans.map((proc) => proc.pid));
  return orphans.filter((proc) => !ids.has(proc.parentPid));
}

/** 结束孤儿、回结束掉的进程和收拾后的可用内存。deps 只给单测换。 */
export function killOrphanElectrons(deps = {}) {
  const list = deps.list ?? listElectronProcesses;
  const kill =
    deps.kill ??
    ((pid) =>
      execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
      }));
  const killed = [];
  for (const proc of orphanRoots(list())) {
    try {
      kill(proc.pid);
      killed.push(proc);
    } catch {
      // 进程刚好自己退了，或没权限：不挡开跑。
    }
  }
  return { killed, freeBytes: (deps.freemem ?? freemem)() };
}

/** 运行数据/ 第一层放错的东西：回名字列表，没有回空。目录不在（副本、云端）回空。 */
export function misplacedRunData(dataRoot) {
  if (!existsSync(dataRoot)) return [];
  return readdirSync(dataRoot).filter((name) => {
    if (['我的', '设置', '缓存', '运行', '私人词.txt'].includes(name)) return false;
    // 用户数据仓库的根在这一层（走查 104）：Git 自己的文件夹和根上的 .gitignore 属于它。
    if (name === '.git' || name === '.gitignore') return false;
    if (name === '临时') return readdirSync(join(dataRoot, name)).length > 0;
    return true;
  });
}

export function misplacedRunDataMessage(names) {
  return (
    '运行数据/ 第一层只能有 我的、缓存、设置、运行 四个文件夹（加上数据仓库的 .git、.gitignore），多了：' +
    names.join('、') +
    '。一次性文件挪到 运行数据/缓存/临时/<编号>/ 再跑（data-layout 端到端查的就是这条）'
  );
}
