import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// 界面按钮靠两处放行：插件 package.json 的 fengApp.dispatchCommands 声明了它发哪条命令，
// 外壳 apps/shell/main.ts 的派活白名单放行了它。漏一处按钮就点了没反应。
// 这里遍历所有插件的声明，逐条核对外壳白名单。

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));

// canvas 插件的 canvasEdit 是历史遗留声明：画布界面走自己专用通道 host.canvasCommand
// （白名单 CANVAS_COMMAND_OPS），从不走派活通道；包里留着这条声明但外壳白名单一直没有它。
const dedicatedChannelCommands = new Set(['@feng/plugin-canvas: canvasEdit']);

// 外壳白名单没导出，从 main.ts 文本取派活处理器的 allowedOps 数组字面量。
// 用含有 resolveDecision 的那份定位（main.ts 里还有别的 allowedOps），取不到就报错，
// 免得格式一变、白名单读成空数组，测试假通过。
function shellDispatchOps(): string[] {
  const mainText = readFileSync(join(repoRoot, 'apps/shell/main.ts'), 'utf8');
  const arrays = [...mainText.matchAll(/const allowedOps = \[([\s\S]*?)\];/g)];
  const dispatch = arrays.find((m) => m[1]?.includes("'resolveDecision'") === true);
  if (!dispatch) {
    throw new Error('apps/shell/main.ts 里找不到派活命令的 allowedOps 白名单数组字面量');
  }
  const body = dispatch[1];
  if (body === undefined) {
    throw new Error('apps/shell/main.ts 的派活 allowedOps 白名单数组字面量读不出内容');
  }
  const ops = [...body.matchAll(/'([^']+)'/g)]
    .map((m) => m[1])
    .filter((op): op is string => op !== undefined);
  if (ops.length === 0) {
    throw new Error('apps/shell/main.ts 的派活 allowedOps 白名单读出来是空的');
  }
  return ops;
}

describe('插件派活命令：声明的每条都在外壳白名单里', () => {
  it('遍历 plugins/*/package.json 的 dispatchCommands，逐条核对外壳放行', () => {
    const allowedOps = shellDispatchOps();
    const pluginsDir = join(repoRoot, 'plugins');
    const missing: string[] = [];

    for (const entry of readdirSync(pluginsDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const pkgPath = join(pluginsDir, entry.name, 'package.json');
      let pkg: { fengApp?: { dispatchCommands?: unknown }; name?: string };
      try {
        pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as {
          fengApp?: { dispatchCommands?: unknown };
          name?: string;
        };
      } catch {
        continue;
      }
      const commands = pkg.fengApp?.dispatchCommands;
      if (!Array.isArray(commands)) continue;

      for (const command of commands as unknown[]) {
        const label = `${pkg.name ?? entry.name}: ${String(command)}`;
        if (
          (typeof command !== 'string' || !allowedOps.includes(command)) &&
          !dedicatedChannelCommands.has(label)
        ) {
          missing.push(label);
        }
      }
    }

    expect(missing).toEqual([]);
  });
});

// 专用通道（项目、画布、我的资源）也是两处放行：界面 ask(host, 'xx.op') 发命令，外壳 main.ts 各自的
// *_COMMAND_OPS 白名单放行。漏一处，界面那头只看到「没准备好」，按钮等于没用（「在这台电脑上找项目」就这样漏过）。
function shellOpsOf(constName: string): string[] {
  const mainText = readFileSync(join(repoRoot, 'apps/shell/main.ts'), 'utf8');
  const match = new RegExp(`const ${constName} = \\[([\\s\\S]*?)\\] as const;`).exec(mainText);
  const body = match?.[1];
  if (body === undefined) {
    throw new Error(`apps/shell/main.ts 里找不到 ${constName} 白名单数组字面量`);
  }
  const ops = [...body.matchAll(/'([^']+)'/g)]
    .map((m) => m[1])
    .filter((op): op is string => op !== undefined);
  if (ops.length === 0) throw new Error(`apps/shell/main.ts 的 ${constName} 读出来是空的`);
  return ops;
}

function clientOpsOf(dir: string, prefix: string): string[] {
  const ops = new Set<string>();
  const walk = (folder: string): void => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (/\.tsx?$/u.test(entry.name) && !/\.test\.tsx?$/u.test(entry.name)) {
        const text = readFileSync(path, 'utf8');
        for (const m of text.matchAll(/\(host, '([a-zA-Z.-]+)'/g)) {
          const op = m[1];
          if (op?.startsWith(`${prefix}.`) === true) ops.add(op);
        }
      }
    }
  };
  walk(join(repoRoot, dir));
  return [...ops].sort();
}

describe('专用通道：界面发的每条命令都在外壳白名单里', () => {
  it.each([
    ['plugins/projects/client', 'projects', 'PROJECTS_COMMAND_OPS'],
    ['plugins/canvas/client', 'canvas', 'CANVAS_COMMAND_OPS'],
    ['plugins/my-resources/client', 'resources', 'MY_RESOURCES_COMMAND_OPS'],
  ])('%s 发的命令外壳都放行', (dir, prefix, constName) => {
    const sent = clientOpsOf(dir, prefix);
    expect(sent.length).toBeGreaterThan(0);
    const allowed = shellOpsOf(constName);
    expect(sent.filter((op) => !allowed.includes(op))).toEqual([]);
  });
});
