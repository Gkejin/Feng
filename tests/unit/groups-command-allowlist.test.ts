import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));

/** 界面往群服务发命令只有两个口子：宿主桥 window.fengApp.groupsCommand，和群插件自己那份 host.backend.command。 */
const SENT_SOURCES: readonly { readonly dir: string; readonly regex: RegExp }[] = [
  { dir: 'apps/ui/src', regex: /\.groupsCommand\(\{([\s\S]*?)\}\)/g },
  // 群插件前端只跟自己的后端说话，文件里写到的每个 op 都算：manageGroup 这种先收参数再
  // command({ ...payload }) 转发的，只扫 command({ … }) 会漏掉（2026-12-14 删小组在真应用里被白名单拦下）。
  { dir: 'plugins/groups/client', regex: /^([\s\S]*)$/g },
];

function readText(path: string): string {
  return readFileSync(join(repoRoot, path), 'utf8');
}

/** 外壳里群命令的白名单：取 ipcMain.handle(HOST_GROUPS_COMMAND_CHANNEL …) 那段里的 allowedOps 数组。 */
function shellAllowedOps(): readonly string[] {
  const source = readText('apps/shell/main.ts');
  const handlerAt = source.indexOf('ipcMain.handle(HOST_GROUPS_COMMAND_CHANNEL');
  if (handlerAt < 0) {
    throw new Error('外壳里找不到群命令的 ipcMain.handle');
  }
  const arrayAt = source.indexOf('const allowedOps = [', handlerAt);
  if (arrayAt < 0) {
    throw new Error('外壳里找不到群命令的 allowedOps');
  }
  const arrayEnd = source.indexOf('];', arrayAt);
  if (arrayEnd < 0) {
    throw new Error('群命令的 allowedOps 没有收尾');
  }
  return [...source.slice(arrayAt, arrayEnd).matchAll(/'([^']+)'/g)].map((match) => match[1]!);
}

function sourceFiles(dir: string): readonly string[] {
  const found: string[] = [];
  for (const entry of readdirSync(join(repoRoot, dir), { withFileTypes: true })) {
    const relative = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules') {
        found.push(...sourceFiles(relative));
      }
    } else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
      found.push(relative);
    }
  }
  return found;
}

/** 扫出界面发往群服务的 op，并记下是哪个文件发的；别的插件的 command({ op }) 是别的通道，不收。 */
function sentOps(): ReadonlyMap<string, ReadonlySet<string>> {
  const sent = new Map<string, Set<string>>();
  for (const { dir, regex } of SENT_SOURCES) {
    for (const file of sourceFiles(dir)) {
      for (const call of readText(file).matchAll(regex)) {
        for (const op of [...call[1]!.matchAll(/op:\s*'([^']+)'/g)].map((match) => match[1]!)) {
          const senders = sent.get(op) ?? new Set<string>();
          senders.add(file);
          sent.set(op, senders);
        }
      }
    }
  }
  return sent;
}

describe('界面发的群命令都在外壳白名单里', () => {
  it('外壳的 allowedOps 收齐了界面发往群服务的每个 op', () => {
    const allowed = new Set(shellAllowedOps());
    const sent = sentOps();
    for (const [op, senders] of [...sent].sort(([a], [b]) => a.localeCompare(b))) {
      expect(
        allowed.has(op),
        `${op} 由 ${[...senders].join('、')} 发给群服务，但 apps/shell/main.ts 的 allowedOps 里没有`,
      ).toBe(true);
    }
  });

  it('扫描没落空：群插件的命令和界面直接调用的命令都扫到了', () => {
    const allowed = new Set(shellAllowedOps());
    const sent = sentOps();
    for (const op of [
      'trashSession',
      'untrashSession',
      'purgeSession',
      'emptyTrash',
      'trashSessions',
      // trashGroupSessions 界面不再发：「全部删除」改按确认框里那批编号走 trashSessions（复审第四节）；后台和白名单仍认它。
      'untrashSessions',
      'deleteGroup',
      'updateGroup',
      'removeMember',
    ]) {
      expect(sent.has(op), `界面里没扫到 ${op}，正则可能失效了`).toBe(true);
      expect(allowed.has(op), `白名单里没有 ${op}`).toBe(true);
    }
    expect(sent.has('preview'), '界面里没扫到 preview').toBe(true);
    expect(sent.has('restoreSession'), '界面里没扫到 restoreSession').toBe(true);
    expect(sent.has('runHealthCheck'), '把别家插件的命令也收进来了').toBe(false);
    expect(sent.size).toBeGreaterThan(20);
    expect(allowed.size).toBeGreaterThan(20);
  });
});
