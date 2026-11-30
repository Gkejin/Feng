// 照用户双击的样子打开 exe：经资源管理器起，普通权限、没有控制台；看窗口出没出来、出来后还在不在。
// 测试和开发都从终端或管道起，带着标准输入输出，双击没有；2026-11-27 体验版一双击就崩，测试一条都没拦住。
// 用法：node scripts/check-double-click-launch.mjs <exe 路径>
// 退出码：0 打开了；1 没打开或打开后又没了；2 用法不对，或这个 exe 已经开着（不碰开着的那个）。
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const exe = process.argv[2] === undefined ? '' : resolve(process.argv[2]);
if (exe === '' || !existsSync(exe)) {
  console.error(`没有这个 exe：${exe}`);
  process.exit(2);
}

/** 跑一段 PowerShell；exe 路径走环境变量，免得中文和引号出岔子。 */
function powershell(script) {
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  return spawnSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
    { env: { ...process.env, DOUBLE_CLICK_EXE: exe }, encoding: 'utf8' },
  );
}

const running = powershell(
  '@(Get-Process | Where-Object { $_.Path -eq $env:DOUBLE_CLICK_EXE }).Count',
);
if (Number(running.stdout.trim()) > 0) {
  console.error(`这个 exe 已经开着，不碰它：${exe}`);
  process.exit(2);
}

spawnSync('explorer.exe', [exe]);

const watch = powershell(`
$exe = $env:DOUBLE_CLICK_EXE
$deadline = (Get-Date).AddSeconds(40)
$shown = $false
while ((Get-Date) -lt $deadline) {
  if (@(Get-Process | Where-Object { $_.Path -eq $exe -and $_.MainWindowTitle }).Count -gt 0) { $shown = $true; break }
  Start-Sleep -Milliseconds 500
}
if ($shown) { Start-Sleep -Seconds 5 }
$alive = @(Get-Process | Where-Object { $_.Path -eq $exe -and $_.MainWindowTitle }).Count -gt 0
Get-Process | Where-Object { $_.Path -eq $exe } | ForEach-Object { [void]$_.CloseMainWindow() }
Start-Sleep -Seconds 3
Get-Process | Where-Object { $_.Path -eq $exe } | Stop-Process -Force
if ($shown -and $alive) { 'ok' } elseif ($shown) { 'gone' } else { 'never' }
`);
const verdict = watch.stdout.trim().split(/\r?\n/u).pop();
if (verdict === 'ok') {
  console.log(`双击打开正常：窗口出来了，5 秒后还在。${exe}`);
  process.exit(0);
}
console.error(
  verdict === 'gone'
    ? `双击打开后窗口出来了又没了：${exe}`
    : `双击打开 40 秒内窗口没出来，多半一启动就崩了（系统「应用程序」日志里找 APPCRASH）：${exe}`,
);
process.exit(1);
