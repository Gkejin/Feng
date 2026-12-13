import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = (...parts: string[]): string => readFileSync(join(root, ...parts), 'utf8');

/** 每个界面插件在 definePlugin 里写的 backend。 */
function declaredBackends(): { plugin: string; backend: string }[] {
  const plugins = join(root, 'plugins');
  return readdirSync(plugins).flatMap((name) => {
    const file = join(plugins, name, 'client', 'ui', 'index.ts');
    if (statSync(file, { throwIfNoEntry: false }) === undefined) return [];
    const match = /backend:\s*'([^']+)'/u.exec(readFileSync(file, 'utf8'));
    return match === null ? [] : [{ plugin: name, backend: match[1] ?? '' }];
  });
}

// 2026-11-27 查出体检和任务清单写了 backend，宿主却没给命令通道：体检点「重新检测」一直报「体检插件没有回话」，
// 任务清单重新加载后要不回快照。报错被插件自己吞掉，界面上只看得到结果不对，所以在这里按源码对一遍。
describe('界面插件的后端命令通道', () => {
  const runtime = read('apps', 'ui', 'src', 'host', 'runtime.ts');
  const block = /const BACKEND_CHANNELS[\s\S]*?= \{([\s\S]*?)\};/u.exec(runtime)?.[1] ?? '';
  const channels = new Map(
    [...block.matchAll(/'?([\w-]+)'?:\s*'(\w+)'/gu)].map((m) => [m[1] ?? '', m[2] ?? '']),
  );
  const preload = read('apps', 'shell', 'preload.ts');

  it('找得到插件声明和通道表', () => {
    expect(declaredBackends().length).toBeGreaterThan(0);
    expect(channels.size).toBeGreaterThan(0);
  });

  it.each(declaredBackends())('$plugin 写的后端 $backend 有通道，预加载也接上了', ({ backend }) => {
    const method = channels.get(backend);
    expect(method, `宿主 BACKEND_CHANNELS 里没有 ${backend}`).toBeDefined();
    expect(preload).toContain(`${method ?? ''}:`);
  });
});
