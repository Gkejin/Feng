/* global process, Buffer, setTimeout, clearTimeout */
/** Windows 作业对象封装（M5）。常驻 PowerShell helper 调 kernel32，不新增 npm 依赖。 */
import { spawn, spawnSync } from 'node:child_process';

const HELPER_SCRIPT = String.raw`$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class PaJobNative {
  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern IntPtr CreateJobObject(IntPtr lpJobAttributes, string lpName);
  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern bool SetInformationJobObject(IntPtr hJob, int JobObjectInfoClass, byte[] lpJobObjectInfo, uint cbJobObjectInfoLength);
  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern bool AssignProcessToJobObject(IntPtr hJob, IntPtr hProcess);
  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern bool TerminateJobObject(IntPtr hJob, uint uExitCode);
  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern bool CloseHandle(IntPtr hObject);
  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern IntPtr OpenProcess(uint dwDesiredAccess, bool bInheritHandle, uint dwProcessId);
}
"@
$jobs = @{}
function Write-Reply([object]$value) {
  [Console]::Out.WriteLine(($value | ConvertTo-Json -Compress))
}
[Console]::Out.WriteLine('{"ready":true}')
while (($line = [Console]::In.ReadLine()) -ne $null) {
  $id = 0
  try {
    $command = $line | ConvertFrom-Json
    $id = [int]$command.id
    switch ([string]$command.op) {
      'new' {
        $job = [PaJobNative]::CreateJobObject([IntPtr]::Zero, $null)
        if ($job -eq [IntPtr]::Zero) { throw 'CreateJobObject 失败' }
        $info = New-Object byte[] 144
        $flags = [BitConverter]::GetBytes([uint32]0x2000)
        [Array]::Copy($flags, 0, $info, 16, 4)
        $ok = [PaJobNative]::SetInformationJobObject($job, 9, $info, [uint32]144)
        if (-not $ok) { throw ('SetInformationJobObject 失败：' + [Runtime.InteropServices.Marshal]::GetLastWin32Error()) }
        $key = $job.ToInt64().ToString()
        $jobs[$key] = $job
        Write-Reply @{ id = $id; ok = $true; jobId = $key }
      }
      'assign' {
        $key = [string]$command.jobId
        if (-not $jobs.ContainsKey($key)) { throw ('未知作业：' + $key) }
        $access = [uint32](0x0001 -bor 0x0020 -bor 0x0100)
        $process = [PaJobNative]::OpenProcess($access, $false, [uint32]$command.pid)
        if ($process -eq [IntPtr]::Zero) { throw ('OpenProcess 失败：' + [Runtime.InteropServices.Marshal]::GetLastWin32Error()) }
        try {
          $ok = [PaJobNative]::AssignProcessToJobObject($jobs[$key], $process)
          if (-not $ok) { throw ('AssignProcessToJobObject 失败：' + [Runtime.InteropServices.Marshal]::GetLastWin32Error()) }
        } finally {
          [void][PaJobNative]::CloseHandle($process)
        }
        Write-Reply @{ id = $id; ok = $true }
      }
      'close' {
        $key = [string]$command.jobId
        if ($jobs.ContainsKey($key)) {
          [void][PaJobNative]::TerminateJobObject($jobs[$key], [uint32]1)
          [void][PaJobNative]::CloseHandle($jobs[$key])
          $jobs.Remove($key)
        }
        Write-Reply @{ id = $id; ok = $true }
      }
      default { throw ('未知命令：' + [string]$command.op) }
    }
  } catch {
    Write-Reply @{ id = $id; ok = $false; error = $_.Exception.Message }
  }
}`;

let helper = null;
let nextId = 0;
let buffer = '';
const pending = new Map();

function encoded(script) {
  return Buffer.from(script, 'utf16le').toString('base64');
}

function ensureHelper() {
  if (helper !== null) {
    return helper.ready;
  }
  const child = spawn(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded(HELPER_SCRIPT)],
    {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    },
  );
  let resolveReady;
  let rejectReady;
  const ready = new Promise((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });
  helper = { child, ready, failed: null };
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      if (line.trim() === '') {
        continue;
      }
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      if (message.ready === true) {
        resolveReady();
        continue;
      }
      const waiter = pending.get(message.id);
      if (waiter === undefined) {
        continue;
      }
      pending.delete(message.id);
      if (message.ok === true) {
        waiter.resolve(message);
      } else {
        waiter.reject(new Error(String(message.error ?? '作业对象 helper 报错')));
      }
    }
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', () => undefined);
  child.once('error', (error) => {
    if (helper?.ready === ready) {
      helper.failed = error;
      rejectReady(error);
    }
  });
  child.once('exit', () => {
    for (const waiter of pending.values()) {
      waiter.reject(new Error('作业对象 helper 已退出'));
    }
    pending.clear();
    if (helper?.child === child) {
      helper = null;
      buffer = '';
    }
  });
  return ready;
}

async function request(op, payload = {}) {
  await ensureHelper();
  if (helper === null || helper.failed !== null) {
    throw new Error('作业对象 helper 不可用');
  }
  const id = (nextId += 1);
  return await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`作业对象 helper 超时：${op}`));
    }, 10000);
    pending.set(id, {
      resolve: (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      reject: (error) => {
        clearTimeout(timer);
        reject(error);
      },
    });
    helper.child.stdin.write(`${JSON.stringify({ id, op, ...payload })}\n`);
  });
}

export async function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  const result = spawnSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `if (Get-Process -Id ${pid} -ErrorAction SilentlyContinue) { 'ALIVE' } else { 'GONE' }`,
    ],
    { encoding: 'utf8', windowsHide: true },
  );
  return result.status === 0 && String(result.stdout ?? '').includes('ALIVE');
}

export async function spawnInJob(command, args = [], options = {}) {
  if (process.platform !== 'win32') {
    throw new Error('Windows 作业对象只能在 Windows 上使用');
  }
  const child = spawn(command, [...args], {
    cwd: options.cwd,
    env: { ...process.env, ...(options.env ?? {}) },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  const jobId = String((await request('new')).jobId);
  try {
    await request('assign', { jobId, pid: child.pid ?? 0 });
  } catch (error) {
    child.kill();
    await request('close', { jobId }).catch(() => undefined);
    throw error;
  }
  let disposed = false;
  return {
    pid: child.pid ?? null,
    jobId,
    stdin: child.stdin,
    stdout: child.stdout,
    stderr: child.stderr,
    killParent() {
      child.kill();
    },
    async isAlive() {
      return await isProcessAlive(child.pid ?? 0);
    },
    async dispose() {
      if (disposed) {
        return;
      }
      disposed = true;
      child.kill();
      await request('close', { jobId });
    },
  };
}

/**
 * 真进程表：创建时刻用 Get-Process 的 FILETIME 时间戳，整树结束用 taskkill /T /F。
 * 单测可传自己的进程表进来：只查表、只记账，不碰真进程。
 */
const realProcessTable = {
  creationTimeOf(pid) {
    if (!Number.isInteger(pid) || pid <= 0) return 0;
    const result = spawnSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `$p = Get-Process -Id ${pid} -ErrorAction SilentlyContinue; if ($p) { $p.StartTime.ToFileTimeUtc() }`,
      ],
      { encoding: 'utf8', windowsHide: true },
    );
    if (result.status !== 0) return 0;
    const value = Number(String(result.stdout ?? '').trim());
    return Number.isInteger(value) && value > 0 ? value : 0;
  },
  killTree(pid) {
    const result = spawnSync('taskkill', ['/T', '/F', '/PID', String(pid)], {
      encoding: 'utf8',
      windowsHide: true,
    });
    return result.status === 0;
  },
};

/** 读进程创建时刻（FILETIME 时间戳），读不到返回 0。processTable 可注入假表。 */
export function readProcessCreationTime(pid, processTable = realProcessTable) {
  if (!Number.isInteger(pid) || pid <= 0) return 0;
  try {
    return processTable.creationTimeOf(pid);
  } catch {
    return 0;
  }
}

/**
 * 按编号结束整棵进程树。先核创建时刻和登记一致，对不上说明编号被复用，不杀并回原因。
 * @returns {{ killed: boolean, reason: string }}
 */
export function killProcessTree(pid, options = {}) {
  const { createdAt, processTable = realProcessTable } = options;
  if (!Number.isInteger(pid) || pid <= 0) {
    return { killed: false, reason: '无效进程编号' };
  }
  let current;
  try {
    current = processTable.creationTimeOf(pid);
  } catch {
    current = 0;
  }
  if (!Number.isFinite(current) || current <= 0) {
    return { killed: false, reason: '进程已不存在，未结束' };
  }
  if (Number.isFinite(createdAt) && createdAt > 0 && current !== createdAt) {
    return { killed: false, reason: '进程编号已被复用（创建时刻不符），未结束' };
  }
  try {
    const ok = processTable.killTree(pid);
    return ok === false
      ? { killed: false, reason: '结束进程树失败' }
      : { killed: true, reason: '' };
  } catch (error) {
    return { killed: false, reason: `结束进程树失败：${String(error?.message ?? error)}` };
  }
}

process.once('exit', () => {
  helper?.child.kill();
});
