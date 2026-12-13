import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const PACKAGE_PATH = fileURLToPath(new URL('../../package.json', import.meta.url));
const SCRIPT_PATH = fileURLToPath(new URL('../../scripts/check-fuses.mjs', import.meta.url));

/** 不进这几种目录：依赖、构建产物、会话记录都不是我们写的源码，进去要扫几万个文件。 */
const SKIP_DIRS = new Set(['node_modules', 'dist', 'sessions', '运行数据', '.cache', '技能']);

/** 出包会带上的源码目录里，哪些文件起子进程时设了 ELECTRON_RUN_AS_NODE（测试文件不算）。 */
function filesUsingRunAsNode(): string[] {
  const found: string[] = [];
  const walk = (relative: string): void => {
    for (const entry of readdirSync(join(ROOT, relative), { withFileTypes: true })) {
      const path = `${relative}/${entry.name}`;
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) walk(path);
      } else if (
        entry.isFile() &&
        /\.(ts|mts|cts|js|mjs|cjs)$/u.test(entry.name) &&
        !/\.test\.[a-z]+$/u.test(entry.name) &&
        readFileSync(join(ROOT, path), 'utf8').includes('ELECTRON_RUN_AS_NODE')
      ) {
        found.push(path);
      }
    }
  };
  for (const top of ['apps', 'plugins', 'packages']) walk(top);
  return found.sort();
}

describe('Electron fuses 配置与检查脚本', () => {
  it('三项配置只在 package.json 的 build.electronFuses 里写一份', () => {
    const pkg = JSON.parse(readFileSync(PACKAGE_PATH, 'utf8')) as {
      build: { electronFuses: Record<string, boolean> };
    };
    expect(pkg.build.electronFuses).toEqual({
      runAsNode: true,
      enableNodeCliInspectArguments: false,
      onlyLoadAppFromAsar: true,
    });
  });

  // 插件宿主、假成员、会话清理都让应用自己的 exe 按 Node 跑（ELECTRON_RUN_AS_NODE=1）。RunAsNode 熔丝一关，
  // 这几处当场坏：插件宿主 5 秒等不到 ready，所有插件起不来，主界面跟着出不来（2026-11-25 对着代码核过）。
  it('RunAsNode 熔丝关掉前，代码里不能还有靠 ELECTRON_RUN_AS_NODE 起子进程的地方', () => {
    const pkg = JSON.parse(readFileSync(PACKAGE_PATH, 'utf8')) as {
      build: { electronFuses: { runAsNode: boolean } };
    };
    const users = filesUsingRunAsNode();
    // 防这份清单悄悄变空：搜的写法变了也得有人知道，而不是从此放行。
    expect(users).toContain('apps/base/src/kernel/host/utility-process-host.ts');
    expect(
      pkg.build.electronFuses.runAsNode || users.length === 0,
      `RunAsNode 熔丝关了，这几处还靠它起子进程，插件会全部起不来：\n${users.join('\n')}\n` +
        '先把它们换成不靠 Electron 按 Node 跑的起法，再关熔丝。',
    ).toBe(true);
  });

  it('未打包时读出 build.electronFuses 三项当前值并报暂不强制', () => {
    const result = spawnSync(process.execPath, [SCRIPT_PATH], { encoding: 'utf8' });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('RunAsNode=true');
    expect(result.stdout).toContain('EnableNodeCliInspectArguments=false');
    expect(result.stdout).toContain('OnlyLoadAppFromAsar=true');
    expect(result.stdout).toContain('未打包，暂不强制');
  });

  it('--app 指向不存在的产物时以非零退出码失败', () => {
    const result = spawnSync(process.execPath, [SCRIPT_PATH, '--app', '不存在的应用.exe'], {
      encoding: 'utf8',
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('找不到打包应用');
  });
});
