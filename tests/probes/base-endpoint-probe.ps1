# 基座接口来源/体量/限流的外侧探针（第 21 步验收用）。
# 在应用进程之外：先起真正的基座 HTTP 服务（node 子进程，带设置路由），再从 PowerShell 这一侧打它。
# 断言四件事必须失败：无口令、错口令、错 Origin、超限请求体；再断言同一条连接上第 31 个请求回 429。
param(
  [string]$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path,
  [int]$OversizeBytes = 70 * 1024
)

$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }
$tokenHeader = 'x-assistant-token'
$token = -join ((1..64) | ForEach-Object { '0123456789abcdef'[(Get-Random -Maximum 16)] })

function Send-ProbeRequest {
  param(
    [int]$Port,
    [string]$Path,
    [string]$Method = 'GET',
    [hashtable]$Headers = @{},
    [string]$Body = ''
  )
  $client = New-Object System.Net.Sockets.TcpClient
  $client.Connect('127.0.0.1', $Port)
  $stream = $client.GetStream()
  $stream.ReadTimeout = 15000
  try {
    $head = @("$Method $Path HTTP/1.1")
    if (-not $Headers.ContainsKey('Host')) { $head += "Host: 127.0.0.1:$Port" }
    foreach ($key in $Headers.Keys) { $head += "$($key): $($Headers[$key])" }
    $bodyBytes = [System.Text.Encoding]::UTF8.GetBytes($Body)
    $head += "Content-Length: $($bodyBytes.Length)"
    $head += 'Connection: close'
    $text = ($head -join "`r`n") + "`r`n`r`n"
    $bytes = [System.Text.Encoding]::UTF8.GetBytes($text)
    $stream.Write($bytes, 0, $bytes.Length)
    if ($bodyBytes.Length -gt 0) {
      try { $stream.Write($bodyBytes, 0, $bodyBytes.Length) } catch { }
    }
    $stream.Flush()
    $buffer = New-Object byte[] 8192
    $sb = New-Object System.Text.StringBuilder
    while ($true) {
      try { $read = $stream.Read($buffer, 0, $buffer.Length) } catch { break }
      if ($read -le 0) { break }
      [void]$sb.Append([System.Text.Encoding]::UTF8.GetString($buffer, 0, $read))
      if ($sb.ToString() -match "`r`n`r`n") { break }
    }
    $statusLine = ($sb.ToString() -split "`r`n")[0]
    return [int](($statusLine -split ' ')[1])
  } finally {
    $client.Close()
  }
}

function Send-KeepAliveBurst {
  param([int]$Port, [string]$Path, [hashtable]$Headers, [int]$Count)
  # 只允许一条连接：ServicePoint 复用同一条 TCP，才测得到「每个连接一个令牌桶」。
  [System.Net.ServicePointManager]::DefaultConnectionLimit = 1
  $statuses = New-Object System.Collections.ArrayList
  for ($index = 1; $index -le $Count; $index++) {
    $request = [System.Net.HttpWebRequest]::Create("http://127.0.0.1:$Port$Path")
    $request.Method = 'GET'
    $request.KeepAlive = $true
    $request.Proxy = $null
    foreach ($key in $Headers.Keys) { $request.Headers.Add($key, $Headers[$key]) }
    try {
      $response = $request.GetResponse()
      [void]$statuses.Add([int]$response.StatusCode)
      $response.Close()
    } catch [System.Net.WebException] {
      $failed = $_.Exception.Response
      if ($null -ne $failed) {
        [void]$statuses.Add([int]$failed.StatusCode)
        $failed.Close()
      } else {
        [void]$statuses.Add(-1)
      }
    }
  }
  return $statuses
}

$startInfo = New-Object System.Diagnostics.ProcessStartInfo
$startInfo.FileName = 'node'
$startInfo.Arguments = 'tests/probes/base-probe-server.mjs'
$startInfo.WorkingDirectory = $RepoRoot
$startInfo.RedirectStandardOutput = $true
$startInfo.RedirectStandardError = $true
$startInfo.UseShellExecute = $false
$startInfo.EnvironmentVariables['PROBE_TOKEN'] = $token
$server = [System.Diagnostics.Process]::Start($startInfo)

$failures = New-Object System.Collections.ArrayList
try {
  $line = $server.StandardOutput.ReadLine()
  if ($line -notmatch '^PORT=(\d+)$') {
    $stderr = $server.StandardError.ReadToEnd()
    throw "探针服务没起来：$line $stderr"
  }
  $port = [int]$Matches[1]
  Write-Output "PROBE 目标基座端口 $port（进程 $($server.Id)）"

  $noToken = Send-ProbeRequest -Port $port -Path '/version'
  Write-Output "无口令 GET /version -> $noToken（期望 401）"
  if ($noToken -ne 401) { [void]$failures.Add("无口令应为 401，实际 $noToken") }

  $wrongToken = Send-ProbeRequest -Port $port -Path '/version' -Headers @{ $tokenHeader = ('f' * 64) }
  Write-Output "错口令 GET /version -> $wrongToken（期望 401）"
  if ($wrongToken -ne 401) { [void]$failures.Add("错口令应为 401，实际 $wrongToken") }

  $badOrigin = Send-ProbeRequest -Port $port -Path '/version' -Headers @{
    $tokenHeader = $token
    'Origin' = 'https://evil.example'
  }
  Write-Output "错 Origin GET /version -> $badOrigin（期望 403）"
  if ($badOrigin -ne 403) { [void]$failures.Add("错 Origin 应为 403，实际 $badOrigin") }

  $oversizeBody = '{"x":"' + ('a' * $OversizeBytes) + '"}'
  $oversize = Send-ProbeRequest -Port $port -Path '/settings' -Method 'PATCH' -Body $oversizeBody -Headers @{
    $tokenHeader = $token
    'Content-Type' = 'application/json'
  }
  Write-Output "超限请求体 PATCH /settings（$($oversizeBody.Length) 字节）-> $oversize（期望 413）"
  if ($oversize -ne 413) { [void]$failures.Add("超限请求体应为 413，实际 $oversize") }

  $burst = Send-KeepAliveBurst -Port $port -Path '/version' -Headers @{ $tokenHeader = $token } -Count 31
  $firstThirty = ($burst[0..29] | Where-Object { $_ -ne 200 }).Count
  Write-Output "同连接连发 31 次：前 30 个状态 $($burst[0])…$($burst[29])（非 200 的有 $firstThirty 个），第 31 个 -> $($burst[30])（期望 429）"
  if ($firstThirty -ne 0) { [void]$failures.Add("前 30 个请求应全为 200，实际有 $firstThirty 个不是") }
  if ($burst[30] -ne 429) { [void]$failures.Add("第 31 个请求应为 429，实际 $($burst[30])") }
} finally {
  if (-not $server.HasExited) { $server.Kill() }
}

if ($failures.Count -gt 0) {
  Write-Output 'PROBE 结果：失败'
  foreach ($item in $failures) { Write-Output " - $item" }
  exit 1
}
Write-Output 'PROBE 结果：全部符合预期（四类来源/体量均被拒，限流第 31 个回 429）'
exit 0
