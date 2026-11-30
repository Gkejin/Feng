import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { isMemoryCommandOp } from '../../packages/contracts/src/index';

/**
 * 界面直接发给外壳的命令（window.fengApp.xxxCommand({ op: '…' })）都要在外壳那条通道的白名单里。
 * 2026-11-30 查到撤回中心「看撤回点会改什么」「撤到这个撤回点」两条命令一直被白名单挡着，记忆页的 listSkills
 * 也差点漏加：插件加了命令、界面也调了，就是外壳那份名单没跟上，单测和类型检查都看不出来。
 */
const root = fileURLToPath(new URL('../..', import.meta.url));

function read(path: string): string {
  return readFileSync(join(root, path), 'utf8');
}

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(join(root, dir))) {
    if (name === 'node_modules' || name === 'dist') continue;
    const path = join(dir, name);
    if (statSync(join(root, path)).isDirectory()) sourceFiles(path, out);
    else if (/\.(?:ts|tsx|mjs)$/u.test(name) && !name.includes('.test.')) out.push(path);
  }
  return out;
}

/** 预加载里每个 xxxCommand 方法发到哪条通道。 */
function preloadChannels(): Map<string, string> {
  const text = read('apps/shell/preload.ts');
  const map = new Map<string, string>();
  for (const match of text.matchAll(
    /^ {2}(\w+Command): [\s\S]*?ipcRenderer\.invoke\('([^']+)'/gmu,
  )) {
    map.set(match[1]!, match[2]!);
  }
  return map;
}

/** 外壳每条通道放行哪些命令：照 ipcMain.handle 那段里写的 allowedOps。 */
function shellAllowedOps(): Map<string, readonly string[]> {
  const text = read('apps/shell/main.ts');
  const constants = new Map<string, string>();
  for (const match of text.matchAll(/const (HOST_\w+_CHANNEL) = '([^']+)';/gu)) {
    constants.set(match[1]!, match[2]!);
  }
  const map = new Map<string, readonly string[]>();
  for (const match of text.matchAll(/ipcMain\.handle\((HOST_\w+_CHANNEL),([\s\S]*?)\n\}\);/gu)) {
    const channel = constants.get(match[1]!);
    const list = /const allowedOps(?:: [^=]+)? = \[([\s\S]*?)\];/u.exec(match[2]!);
    if (channel === undefined || list === null) continue;
    map.set(
      channel,
      [...list[1]!.matchAll(/'(\w+)'/gu)].map((item) => item[1]!),
    );
  }
  return map;
}

describe('界面发给外壳的命令都在白名单里', () => {
  it('每一处 window.fengApp.xxxCommand({ op }) 的 op，外壳那条通道都放行', () => {
    const channels = preloadChannels();
    const allowed = shellAllowedOps();
    expect(channels.get('worktreesCommand')).toBe('host:worktrees-command');
    expect(allowed.get('host:worktrees-command')).toContain('undoCheckpoint');

    const blocked: string[] = [];
    let checked = 0;
    for (const file of [...sourceFiles('apps/ui/src'), ...sourceFiles('plugins')]) {
      // 插件只看界面那半（client），服务端不经这条路发命令。
      const parts = file.split(sep);
      if (parts[0] === 'plugins' && !parts.includes('client')) continue;
      const text = read(file);
      for (const match of text.matchAll(/fengApp\.(\w+Command)\(\{\s*op:\s*'(\w+)'/gu)) {
        const [, method, op] = match;
        const channel = channels.get(method!);
        if (channel === undefined) continue;
        checked += 1;
        const ok =
          channel === 'host:memory-command'
            ? op === 'openCitation' || isMemoryCommandOp(op)
            : (allowed.get(channel)?.includes(op!) ?? true);
        if (!ok) blocked.push(`${relative(root, join(root, file))}：${method}({ op: '${op}' })`);
      }
    }
    expect(checked).toBeGreaterThan(10);
    expect(blocked).toEqual([]);
  });
});
