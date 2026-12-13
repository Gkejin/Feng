/** 插件之间的硬依赖：关一个插件前算出哪些会跟着停，开一个前算出要先开哪些。 */

export interface PluginDepEntry {
  readonly pluginId: string;
  readonly title: string;
  /** 它硬依赖的别的插件编号，由基座 /plugin-catalog 按清单的 requires 推出。 */
  readonly requires: readonly string[];
  /** 开着时能用到什么的一句话，基座从清单的 summary 带出来；旧版基座没有。 */
  readonly summary?: string;
}

/** 关掉 pluginId 后会跟着停的插件：现在开着、直接或隔几层靠它的。 */
export function pluginsStoppedBy(
  catalog: readonly PluginDepEntry[],
  disabled: readonly string[],
  pluginId: string,
): PluginDepEntry[] {
  const found = new Set<string>([pluginId]);
  const queue = [pluginId];
  for (let current = queue.shift(); current !== undefined; current = queue.shift()) {
    for (const entry of catalog) {
      if (found.has(entry.pluginId) || disabled.includes(entry.pluginId)) continue;
      if (!entry.requires.includes(current)) continue;
      found.add(entry.pluginId);
      queue.push(entry.pluginId);
    }
  }
  return catalog.filter((entry) => entry.pluginId !== pluginId && found.has(entry.pluginId));
}

/** 打开 pluginId 前要先打开的插件：它直接或隔几层靠着、现在关着的。 */
export function pluginsNeededBy(
  catalog: readonly PluginDepEntry[],
  disabled: readonly string[],
  pluginId: string,
): PluginDepEntry[] {
  const byId = new Map(catalog.map((entry) => [entry.pluginId, entry]));
  const found = new Set<string>();
  const queue = [pluginId];
  for (let current = queue.shift(); current !== undefined; current = queue.shift()) {
    for (const id of byId.get(current)?.requires ?? []) {
      if (id === pluginId || found.has(id)) continue;
      found.add(id);
      queue.push(id);
    }
  }
  return catalog.filter((entry) => found.has(entry.pluginId) && disabled.includes(entry.pluginId));
}

/** 「派活」「群聊」这样串起来；三个以上只写前两个加个数，免得一行写不下。 */
export function joinTitles(entries: readonly PluginDepEntry[]): string {
  const names = entries.map((entry) => `「${entry.title}」`);
  return names.length <= 3 ? names.join('') : `${names.slice(0, 2).join('')}等 ${names.length} 个`;
}
