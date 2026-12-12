/* global process */
/**
 * 系统真实可用内存：Windows 用 GlobalMemoryStatusEx 的 ullAvailPhys（含待机缓存，能立刻复用），
 * Linux 用 /proc/meminfo 的 MemAvailable；读不到时退回 os.freemem。
 *
 * PowerShell 只在 Windows 上起一次，结果缓存 30 秒：派活每拍都要算名额，不能每拍等一次进程启动。
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { freemem } from 'node:os';

const CACHE_MS = 30_000;
let cachedAt = 0;
let cachedBytes = 0;

const WINDOWS_SCRIPT = `
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public class FengMemoryStatus {
  [StructLayout(LayoutKind.Sequential)]
  public class MEMORYSTATUSEX {
    public uint dwLength = (uint)Marshal.SizeOf(typeof(MEMORYSTATUSEX));
    public uint dwMemoryLoad;
    public ulong ullTotalPhys;
    public ulong ullAvailPhys;
    public ulong ullTotalPageFile;
    public ulong ullAvailPageFile;
    public ulong ullTotalVirtual;
    public ulong ullAvailVirtual;
    public ulong ullAvailExtendedVirtual;
  }
  [DllImport("kernel32.dll", SetLastError=true)]
  public static extern bool GlobalMemoryStatusEx([In,Out] MEMORYSTATUSEX lpBuffer);
}
'@
$m = New-Object FengMemoryStatus+MEMORYSTATUSEX
if (-not [FengMemoryStatus]::GlobalMemoryStatusEx($m)) { exit 1 }
[Console]::Out.Write($m.ullAvailPhys)
`;

function runPowerShell(command) {
  return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], {
    encoding: 'utf8',
    timeout: 5_000,
    windowsHide: true,
  });
}

function windowsAvailableBytes(run = runPowerShell) {
  const output = String(run(WINDOWS_SCRIPT) ?? '').trim();
  const bytes = Number(output);
  return Number.isFinite(bytes) && bytes > 0 ? bytes : undefined;
}

function linuxAvailableBytes(read = readFileSync) {
  try {
    const text = String(read('/proc/meminfo', 'utf8'));
    const match = /^MemAvailable:\s+(\d+)\s+kB/im.exec(text);
    if (match === null) return undefined;
    const bytes = Number(match[1]) * 1024;
    return Number.isFinite(bytes) && bytes > 0 ? bytes : undefined;
  } catch {
    return undefined;
  }
}

/**
 * 读一次可用内存（字节）。platform、runPowerShell、readFile、fallback、now 都可注入，测试不碰真系统。
 */
export function availableMemoryBytes({
  platform = process.platform,
  runPowerShell: run = runPowerShell,
  readFile = readFileSync,
  fallback = freemem,
  now = Date.now,
} = {}) {
  if (now() - cachedAt < CACHE_MS && cachedBytes > 0) return cachedBytes;
  let bytes;
  if (platform === 'win32') bytes = windowsAvailableBytes(run);
  else if (platform === 'linux') bytes = linuxAvailableBytes(readFile);
  bytes ??= Number(fallback());
  if (!Number.isFinite(bytes) || bytes <= 0) return 0;
  cachedAt = now();
  cachedBytes = bytes;
  return bytes;
}

/** 测试用：清掉缓存，换一份注入的读数。 */
export function clearAvailableMemoryCache() {
  cachedAt = 0;
  cachedBytes = 0;
}
