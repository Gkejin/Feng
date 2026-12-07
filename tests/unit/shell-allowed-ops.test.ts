import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * 界面发给主进程的命令，逐个对上外壳的放行名单（apps/shell/main.ts 里各命令通道的 allowedOps）。
 * 插件走哪个命令方法由 apps/ui/src/host/runtime.ts 的 BACKEND_CHANNELS 定；界面直接调的几条
 * 按 preload 的方法名收。以后界面加了命令没在外壳放行，这里当场报。
 */
const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const shellSource = readFileSync(join(repoRoot, 'apps/shell/main.ts'), 'utf8');
const runtimeSource = readFileSync(join(repoRoot, 'apps/ui/src/host/runtime.ts'), 'utf8');

function readText(path: string): string {
  return readFileSync(join(repoRoot, path), 'utf8');
}

/** runtime.ts 的 BACKEND_CHANNELS：插件后端编号 → 预加载里给它发的命令方法。 */
function backendChannels(): ReadonlyMap<string, string> {
  const start = runtimeSource.indexOf('const BACKEND_CHANNELS');
  const open = runtimeSource.indexOf('= {', start);
  const end = runtimeSource.indexOf('};', open);
  if (start < 0 || open < 0 || end < 0) {
    throw new Error('runtime.ts 里找不到 BACKEND_CHANNELS');
  }
  const map = new Map<string, string>();
  const block = runtimeSource.slice(open, end);
  for (const match of block.matchAll(/(?:'([\w-]+)'|([\w-]+))\s*:\s*'(\w+)'/g)) {
    map.set(match[1] ?? match[2]!, match[3]!);
  }
  return map;
}

/** 命令方法对应的插件后端编号，据此去 plugins/<编号>/client 找它发的命令。 */
function backendOf(method: string): string {
  for (const [backend, channel] of backendChannels()) {
    if (channel === method) {
      return backend;
    }
  }
  throw new Error('runtime.ts 的 BACKEND_CHANNELS 里没有发往 ' + method + ' 的后端');
}

function pluginClient(backend: string): string {
  return 'plugins/' + backend + '/client';
}

/** 外壳里某个命令通道的 allowedOps。 */
function shellAllowedOps(handlerConstant: string): readonly string[] {
  const handlerAt = shellSource.indexOf('ipcMain.handle(' + handlerConstant);
  if (handlerAt < 0) {
    throw new Error('外壳里找不到 ' + handlerConstant + ' 的 ipcMain.handle');
  }
  const arrayAt = shellSource.indexOf('const allowedOps = [', handlerAt);
  if (arrayAt < 0) {
    throw new Error(handlerConstant + ' 的 allowedOps 没找到');
  }
  const arrayEnd = shellSource.indexOf('];', arrayAt);
  if (arrayEnd < 0) {
    throw new Error(handlerConstant + ' 的 allowedOps 没有收尾');
  }
  return [...shellSource.slice(arrayAt, arrayEnd).matchAll(/'([^']+)'/g)].map((match) => match[1]!);
}

function sourceFiles(dir: string): readonly string[] {
  const found: string[] = [];
  for (const entry of readdirSync(join(repoRoot, dir), { withFileTypes: true })) {
    const relative = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules') {
        found.push(...sourceFiles(relative));
      }
    } else if (
      /\.tsx?$/.test(entry.name) &&
      !/\.test\.tsx?$/.test(entry.name) &&
      !entry.name.endsWith('.d.ts')
    ) {
      found.push(relative);
    }
  }
  return found;
}

/** 从调用参数里取 op：写死的 op: 'x' 要，三元 op: a ? 'x' : 'y' 两个臂也要。 */
function opsInBlock(block: string): readonly string[] {
  const ops: string[] = [];
  for (const line of block.split('\n')) {
    if (!/(?:^|[\s{])op:/.test(line)) {
      continue;
    }
    for (const match of line.matchAll(/'([^']+)'/g)) {
      ops.push(match[1]!);
    }
  }
  return ops;
}

type Scan =
  | { readonly dir: string; readonly kind: 'object'; readonly call: RegExp }
  | { readonly dir: string; readonly kind: 'op'; readonly call: RegExp };

interface Channel {
  readonly name: string;
  readonly handler: string;
  readonly scans: readonly Scan[];
}

/** 五个命令通道：插件后端的目录来 runtime.ts，界面直接调的按 preload 方法名收。 */
function channels(): readonly Channel[] {
  const renderRun = pluginClient(backendOf('renderRunCommand'));
  const approvals = pluginClient(backendOf('approvalCommand'));
  const groups = pluginClient(backendOf('groupsCommand'));
  return [
    {
      name: '执行条',
      handler: 'HOST_RENDER_RUN_COMMAND_CHANNEL',
      scans: [
        { dir: renderRun, kind: 'object', call: /backend\.command\(\{([\s\S]*?)\}\)/g },
        { dir: renderRun, kind: 'op', call: /\bcommand\('([^']+)'/g },
        // rerun-sender.ts 把发送挪进客户端后写成 command({ op: 'rerunAll', ... })，
        // 也是界面发的执行条命令，照对象形式把 op 扫出来（只扫 render-run 界面目录）。
        { dir: renderRun, kind: 'object', call: /\bcommand\(\{([\s\S]*?)\}\)/g },
      ],
    },
    {
      name: '协作',
      handler: 'HOST_ACP_COMMAND_CHANNEL',
      scans: [
        { dir: 'apps/ui/src', kind: 'object', call: /\bacpCommand\(\{([\s\S]*?)\}\)/g },
        { dir: 'plugins', kind: 'object', call: /\bacpCommand\(\{([\s\S]*?)\}\)/g },
      ],
    },
    {
      name: '审批',
      handler: 'HOST_APPROVAL_COMMAND_CHANNEL',
      scans: [{ dir: approvals, kind: 'object', call: /backend\.command\(\{([\s\S]*?)\}\)/g }],
    },
    {
      name: '群',
      handler: 'HOST_GROUPS_COMMAND_CHANNEL',
      scans: [
        { dir: 'apps/ui/src', kind: 'object', call: /\bgroupsCommand\(\{([\s\S]*?)\}\)/g },
        { dir: 'plugins', kind: 'object', call: /\bgroupsCommand\(\{([\s\S]*?)\}\)/g },
        { dir: groups, kind: 'object', call: /\bcommand\(\{([\s\S]*?)\}\)/g },
      ],
    },
    {
      name: '工作副本',
      handler: 'HOST_WORKTREES_COMMAND_CHANNEL',
      scans: [
        { dir: 'apps/ui/src', kind: 'object', call: /\bworktreesCommand\(\{([\s\S]*?)\}\)/g },
        { dir: 'plugins', kind: 'object', call: /\bworktreesCommand\(\{([\s\S]*?)\}\)/g },
      ],
    },
  ];
}

/** 扫出某个通道界面发送的 op，并记下是哪个文件发的。 */
function sentOps(channel: Channel): ReadonlyMap<string, ReadonlySet<string>> {
  const sent = new Map<string, Set<string>>();
  const add = (op: string, file: string): void => {
    const senders = sent.get(op) ?? new Set<string>();
    senders.add(file);
    sent.set(op, senders);
  };
  for (const scan of channel.scans) {
    for (const file of sourceFiles(scan.dir)) {
      for (const call of readText(file).matchAll(scan.call)) {
        if (scan.kind === 'op') {
          add(call[1]!, file);
        } else {
          for (const op of opsInBlock(call[1]!)) {
            add(op, file);
          }
        }
      }
    }
  }
  return sent;
}

describe('界面发给主进程的命令都在外壳放行名单里', () => {
  for (const channel of channels()) {
    it(channel.name + '通道：外壳 allowedOps 收齐界面发的每个 op', () => {
      const allowed = new Set(shellAllowedOps(channel.handler));
      const sent = sentOps(channel);
      expect(sent.size, channel.handler + ' 一个 op 都没扫到，扫描正则可能失效了').toBeGreaterThan(
        0,
      );
      for (const [op, senders] of [...sent].sort(([a], [b]) => a.localeCompare(b))) {
        expect(
          allowed.has(op),
          op +
            ' 由 ' +
            [...senders].join('、') +
            ' 发往' +
            channel.name +
            '，但外壳 ' +
            channel.handler +
            ' 的 allowedOps 里没有',
        ).toBe(true);
      }
    });
  }

  it('扫描没落空：每个通道都扫到了该扫的 op，也没把别家通道的收进来', () => {
    const byName = new Map(channels().map((channel) => [channel.name, sentOps(channel)]));
    expect(byName.get('执行条')!.has('restore'), '执行条没扫到 restore').toBe(true);
    expect(byName.get('执行条')!.has('rerunAll'), '执行条没扫到 rerunAll').toBe(true);
    expect(byName.get('执行条')!.has('runHealthCheck'), '把健康检查的命令也收进执行条了').toBe(
      false,
    );
    expect(byName.get('协作')!.has('close'), '协作没扫到 close').toBe(true);
    expect(byName.get('审批')!.has('revisePlan'), '审批没扫到 revisePlan').toBe(true);
    expect(byName.get('审批')!.has('approve'), '审批没扫到 approve（三元那处）').toBe(true);
    expect(byName.get('群')!.has('trashSession'), '群没扫到 trashSession').toBe(true);
    expect(byName.get('群')!.has('preview'), '群没扫到 preview').toBe(true);
    expect(byName.get('群')!.has('runHealthCheck'), '把健康检查的命令也收进群了').toBe(false);
    expect(byName.get('工作副本')!.has('undoHistory'), '工作副本没扫到 undoHistory').toBe(true);
  });
});
