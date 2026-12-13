import { dirname } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createLauncher } from './index.mjs';

/** 假安装目录：list 一律给一个版本，exists 一律说在，路径由启动器自己拼。 */
function createHarness() {
  const calls = [];
  const notices = [];
  const ctx = {
    emit(event, payload) {
      if (event === 'dispatch/notice' && typeof payload?.message === 'string') {
        notices.push(payload.message);
      }
    },
  };
  const resources = {
    exec: {
      run(command, args, options) {
        calls.push({ command, args, options });
        return Promise.resolve({ code: 0, stdout: '', stderr: '', timedOut: false });
      },
    },
  };
  const fs = {
    list: () => Promise.resolve(['1.0.0']),
    exists: () => Promise.resolve(true),
  };
  return { calls, notices, ctx, resources, fs };
}

describe.runIf(process.platform === 'win32')('Marvis 拉起参数', () => {
  it('工作目录是 Marvis 自己所在目录，不是风的「程序」文件夹', async () => {
    const harness = createHarness();
    const launch = createLauncher(harness.ctx, harness.resources, harness.fs);
    await launch(['--silent']);

    expect(harness.calls).toHaveLength(1);
    const call = harness.calls[0];
    expect(call.command).toBe('cmd.exe');
    expect(call.args.slice(0, 4)).toEqual(['/d', '/s', '/c', 'start']);
    const exePath = call.args[call.args.indexOf('start') + 2];
    expect(exePath.endsWith('Marvis.exe')).toBe(true);

    const cwd = call.options.cwd;
    expect(cwd).toBe(dirname(exePath));
    // 宿主跑在「程序」文件夹里，process.cwd() 就是那个目录；Marvis 不能继承它。
    expect(cwd).not.toBe(process.cwd());
    expect(String(cwd).includes('程序')).toBe(false);
    expect(harness.notices).toEqual([]);
  });
});
