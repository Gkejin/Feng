import { describe, expect, it, vi } from 'vitest';
import { createBashToolDefinition } from '../../apps/风/src/tools/bash.ts';
import {
  DETACHED_LAUNCH_COMMAND,
  DETACHED_LAUNCH_GUIDELINE,
  parseDetachedLaunchCommand,
} from '../../apps/风/src/tools/detached-launch.ts';
import { powershellToolSystemPromptContribution } from '../../apps/风/src/tools/powershell.ts';

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

describe('成员起常驻程序的现成命令', () => {
  it('只认一条命令加一个绝对路径的 .exe，不收 Start-Process、相对路径、额外参数', () => {
    expect(parseDetachedLaunchCommand(`${DETACHED_LAUNCH_COMMAND} "${CHROME}"`)).toBe(CHROME);
    expect(parseDetachedLaunchCommand(`${DETACHED_LAUNCH_COMMAND} C:\\Tools\\app.exe`)).toBe(
      'C:\\Tools\\app.exe',
    );
    expect(parseDetachedLaunchCommand(`Start-Process "${CHROME}"`)).toBeUndefined();
    expect(parseDetachedLaunchCommand(`${DETACHED_LAUNCH_COMMAND} app.exe`)).toBeUndefined();
    expect(
      parseDetachedLaunchCommand(`${DETACHED_LAUNCH_COMMAND} "C:\\Tools\\app.txt"`),
    ).toBeUndefined();
    expect(
      parseDetachedLaunchCommand(`${DETACHED_LAUNCH_COMMAND} "${CHROME}" --new-window`),
    ).toBeUndefined();
  });

  it('经资源管理器代起，不把这条命令交给普通 shell 执行', async () => {
    const exec = vi.fn(() => Promise.resolve({ exitCode: 0 }));
    const child = { unref: vi.fn(), once: vi.fn() };
    const spawn = vi.fn(() => child);
    const definition = createBashToolDefinition(process.cwd(), {
      operations: { exec },
      detachedLaunchSpawn: spawn,
    });

    const result = await definition.execute(
      'call-1',
      { command: `${DETACHED_LAUNCH_COMMAND} "${CHROME}"` },
      undefined,
      undefined,
    );

    expect(exec).not.toHaveBeenCalled();
    expect(spawn).toHaveBeenCalledWith('explorer.exe', [CHROME], {
      windowsHide: true,
      stdio: 'ignore',
    });
    expect(child.unref).toHaveBeenCalledOnce();
    const text = result.content.map((item) => ('text' in item ? item.text : '')).join('\n');
    expect(text).toContain(CHROME);
    expect(result.isError).toBeUndefined();
  });

  it('成员的两种 shell 工具提示里都写明这条命令，并点名别用 Start-Process', () => {
    const definition = createBashToolDefinition(process.cwd());
    expect(definition.description).toContain(DETACHED_LAUNCH_COMMAND);
    expect(definition.description).toContain('Start-Process');
    expect(definition.promptGuidelines?.join('\n')).toContain(DETACHED_LAUNCH_GUIDELINE);
    expect(powershellToolSystemPromptContribution.guidelines.join('\n')).toContain(
      DETACHED_LAUNCH_GUIDELINE,
    );
  });
});
