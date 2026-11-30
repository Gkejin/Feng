/**
 * 找界面插件：构建时把 plugins/<编号>/client/ui/index.ts 都打进来，编号和目录名对不上的不装。
 * 只有 main.tsx 引这个文件；宿主别处不认识任何具体插件。
 */
import type { UiPluginDefinition } from './define';

const MODULES = import.meta.glob<UiPluginDefinition | undefined>(
  '../../../../plugins/*/client/ui/index.ts',
  { eager: true, import: 'default' },
);
const MANIFESTS = import.meta.glob<{
  fengApp?: { dispatchCommands?: readonly string[] };
}>('../../../../plugins/*/package.json', { eager: true, import: 'default' });

export function discoverPlugins(): readonly UiPluginDefinition[] {
  const found: UiPluginDefinition[] = [];
  for (const [path, definition] of Object.entries(MODULES)) {
    const folder = /plugins\/([^/]+)\/client\/ui\/index\.ts$/.exec(path)?.[1];
    if (definition === undefined || definition.id !== folder) {
      console.error(`[界面插件] ${path} 没有默认导出定义，或编号和目录名对不上，没装`);
      continue;
    }
    const manifest = MANIFESTS[`../../../../plugins/${folder}/package.json`];
    const commands = manifest?.fengApp?.dispatchCommands;
    found.push({
      ...definition,
      dispatchCommands: Array.isArray(commands)
        ? commands.filter((op): op is string => typeof op === 'string')
        : [],
    });
  }
  return found.sort((left, right) => left.id.localeCompare(right.id));
}
