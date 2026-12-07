// 批量结束进程防护：拦下按名字 / 命令行 / 通配 / 先筛再杀的写法，
// 只放行「明确进程号 + 确认是自己拉起的子孙」。用假判定函数，不碰真实进程。
import { describe, expect, it, vi } from 'vitest';
import { createBashToolDefinition } from './bash.ts';
import {
  checkProcessKillCommand,
  KILL_GUARD_MESSAGE,
  isOwnDescendantPid,
} from './process-kill-guard.ts';

const OWN_PID = 4242;
const isOwn = (pid: number): boolean => pid === OWN_PID;

describe('checkProcessKillCommand', () => {
  it.each([
    ['pkill node', 'pkill node'],
    ['taskkill /IM 不带 /F', 'taskkill /IM node.exe'],
    ['Get-Process 管道 Stop-Process', 'Get-Process | Stop-Process'],
    ['kill 传信号', 'kill -9 1'],
    ['taskkill /IM', 'taskkill /IM node.exe /F'],
    ['taskkill 带 /FI', 'taskkill /FI "imagename eq electron.exe"'],
    ['Stop-Process -Name', 'Stop-Process -Name node -Force'],
    ['管道里先筛再 Stop-Process', 'Get-Process node | Stop-Process'],
    ['pkill', 'pkill -f 风'],
    ['killall', 'killall node'],
    ['wmic process delete', 'wmic process where "name=\'node.exe\'" delete'],
    [
      '证据里的先筛再杀写法',
      "Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'node.exe' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }",
    ],
  ])('拦下 %s', (_label, command) => {
    const result = checkProcessKillCommand(command, isOwn);
    expect(result.verdict).toBe('block');
  });

  it.each([
    ['Stop-Process -Id', `Stop-Process -Id ${OWN_PID} -Force`],
    ['taskkill /PID', `taskkill /PID ${OWN_PID} /F /T`],
    ['kill 进程号', `kill ${OWN_PID}`],
  ])('按自己子进程号结束放行：%s', (_label, command) => {
    expect(checkProcessKillCommand(command, isOwn).verdict).toBe('allow');
  });

  it('明确进程号但不是自己的子孙时拦下', () => {
    expect(checkProcessKillCommand(`Stop-Process -Id ${OWN_PID + 1}`, isOwn).verdict).toBe('block');
    expect(checkProcessKillCommand(`taskkill /PID ${OWN_PID + 1} /F`, isOwn).verdict).toBe('block');
    expect(checkProcessKillCommand(`kill ${OWN_PID + 1}`, isOwn).verdict).toBe('block');
  });

  it('多个进程号里有一个不是自己的，整体拦下', () => {
    expect(
      checkProcessKillCommand(`Stop-Process -Id ${OWN_PID},${OWN_PID + 1}`, isOwn).verdict,
    ).toBe('block');
  });

  it.each([
    'ls -la',
    'git status --short',
    'node --version',
    'Get-Process node',
    'npx vitest run tests/unit/dispatch-hung-kill.test.ts',
    'npx vitest run tests/unit/dispatch-hung-kill.test.ts 2>&1 | tail -5',
    `echo "Stop-Process -Id ${OWN_PID}"`,
  ])('普通命令不受影响：%s', (command) => {
    expect(checkProcessKillCommand(command, isOwn).verdict).toBe('allow');
  });

  it('结束进程意图识别不出安全写法时拦下', () => {
    expect(checkProcessKillCommand('Stop-Process -Id $targetPid', isOwn).verdict).toBe('block');
    expect(checkProcessKillCommand('kill -9 1234', isOwn).verdict).toBe('block');
    expect(checkProcessKillCommand('xargs kill', isOwn).verdict).toBe('block');
  });

  it.each([
    ['引号里全路径的 taskkill /IM', '"C:\\Windows\\System32\\taskkill.exe" /IM node.exe'],
    ['& 加引号全路径的 taskkill /IM', '& "C:\\Windows\\System32\\taskkill.exe" /IM node.exe'],
    ['%SystemRoot% 路径的 taskkill /IM', '%SystemRoot%\\System32\\taskkill.exe /IM node.exe'],
    ['powershell -Command 里 Stop-Process -Name', 'powershell -Command "Stop-Process -Name node"'],
    ['powershell -c 里 taskkill /IM', 'powershell -c "taskkill /IM node.exe"'],
    ['cmd /c 里 taskkill /IM', 'cmd /c taskkill /IM node.exe'],
    ['(Get-Process node).Kill()', '(Get-Process node).Kill()'],
    ['ForEach-Object 里 $_.Kill()', 'Get-Process -Name node | ForEach-Object { $_.Kill() }'],
    ['tskill 进程号', 'tskill 1234'],
    ['npx kill-port 端口', 'npx kill-port 3000'],
    [
      '带路径的 taskkill /PID 别人进程号',
      `C:\\Windows\\System32\\taskkill.exe /PID ${OWN_PID + 1} /F`,
    ],
    [
      '& 加引号路径的 taskkill /PID 别人进程号',
      `& "C:\\Windows\\System32\\taskkill.exe" /PID ${OWN_PID + 1} /F`,
    ],
  ])('拦下带路径、套壳、方法、tskill 的写法：%s', (_label, command) => {
    expect(checkProcessKillCommand(command, isOwn).verdict).toBe('block');
  });

  it.each([
    ['带路径的 taskkill /PID 自己进程号', `C:\\Windows\\System32\\taskkill.exe /PID ${OWN_PID} /F`],
    ['不带前缀的 Stop-Process -Id 自己进程号', `Stop-Process -Id ${OWN_PID} -Force`],
  ])('明确进程号且是本会话子进程时放行：%s', (_label, command) => {
    expect(checkProcessKillCommand(command, isOwn).verdict).toBe('allow');
  });
});

describe('isOwnDescendantPid', () => {
  it('拒绝非法进程号', () => {
    expect(isOwnDescendantPid(0)).toBe(false);
    expect(isOwnDescendantPid(-1)).toBe(false);
    expect(isOwnDescendantPid(1.5)).toBe(false);
  });

  it('认自己进程为子孙（链的起点）', () => {
    expect(isOwnDescendantPid(process.pid)).toBe(true);
  });
});

describe('工具层集成', () => {
  it('拦下时不执行任何命令，并把提示回给模型', async () => {
    const exec = vi.fn(() => Promise.resolve({ exitCode: 0 }));
    const tool = createBashToolDefinition('/tmp', { operations: { exec } });
    const result = await tool.execute(
      'call-1',
      { command: 'taskkill /IM node.exe /F' },
      undefined,
      undefined,
    );
    expect(exec).not.toHaveBeenCalled();
    expect(result.isError).toBe(true);
    expect(result.content).toEqual([{ type: 'text', text: KILL_GUARD_MESSAGE }]);
  });

  it('普通命令照常走到执行后端', async () => {
    const exec = vi.fn(() => Promise.resolve({ exitCode: 0 }));
    const tool = createBashToolDefinition('/tmp', { operations: { exec } });
    const result = await tool.execute('call-2', { command: 'echo ok' }, undefined, undefined);
    expect(exec).toHaveBeenCalledTimes(1);
    expect(result.isError).toBeUndefined();
  });
});
