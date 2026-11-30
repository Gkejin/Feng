// 覆盖：全部
import { execFileSync } from 'node:child_process';
import { expect, test } from '@playwright/test';
import { launchApp } from './helpers/appWindow';

interface ProcessRow {
  ProcessId: number;
  ParentProcessId: number;
}

interface ListenRow {
  local: string;
  pid: number;
  raw: string;
}

function powershell(script: string): string {
  return execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
  });
}

/** 只认回环：127.0.0.1 与 [::1]，别的都算不合格。 */
function isLoopbackEndpoint(local: string): boolean {
  const address = local.slice(0, local.lastIndexOf(':'));
  return address === '127.0.0.1' || address === '[::1]';
}

function listeningRows(): ListenRow[] {
  const output = powershell("netstat -ano -p TCP | Select-String 'LISTENING'");
  return output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.startsWith('TCP'))
    .map((line) => {
      const parts = line.split(/\s+/);
      return { local: parts[1] ?? '', pid: Number(parts[4] ?? '0'), raw: line };
    })
    .filter((row) => Number.isFinite(row.pid) && row.pid > 0);
}

/** 进程树：Electron 主进程、utility 进程（基座与插件都在这类子进程里）一并算上。 */
function processTree(rootPid: number): Set<number> {
  const rows = JSON.parse(
    powershell(
      'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId | ConvertTo-Json -Compress',
    ),
  ) as ProcessRow[] | ProcessRow;
  const list = Array.isArray(rows) ? rows : [rows];
  const tree = new Set<number>([rootPid]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const row of list) {
      if (tree.has(row.ParentProcessId) && !tree.has(row.ProcessId)) {
        tree.add(row.ProcessId);
        grew = true;
      }
    }
  }
  return tree;
}

function appListeningRows(rootPid: number): ListenRow[] {
  const tree = processTree(rootPid);
  return listeningRows().filter((row) => tree.has(row.pid));
}

test('基座与插件端口只监听回环地址', async () => {
  const { electronApp } = await launchApp();
  const rootPid = electronApp.process().pid;
  expect(typeof rootPid).toBe('number');
  try {
    // 等到至少两个端口在听：基座 HTTP 一个、插件面板一个，少于两个说明没起来，断言会失去意义。
    await expect
      .poll(() => appListeningRows(rootPid!).length, { timeout: 45_000, intervals: [500] })
      .toBeGreaterThanOrEqual(2);

    const rows = appListeningRows(rootPid!);
    // 打印出来留存：报告里要能看到基座与插件各自的端点长什么样。
    console.log(`监听端点 ${rows.length} 条：\n${rows.map((row) => row.raw).join('\n')}`);
    const offenders = rows.filter((row) => !isLoopbackEndpoint(row.local));
    expect(
      offenders.map((row) => row.raw),
      `有端口没绑回环：\n${offenders.map((row) => row.raw).join('\n')}`,
    ).toEqual([]);

    const ports = rows.map((row) => row.local);
    for (const port of ports) {
      expect(port, `本地地址不是回环：${port}`).toMatch(/^(\[::1\]|127\.0\.0\.1):\d+$/);
      expect(port).not.toContain('0.0.0.0');
    }
  } finally {
    await electronApp.close();
  }
});
