/**
 * 成员注册表：服务名、取注册表的小函数、哪个成员插件管哪几位成员。
 * 成员插件和成员注册表都从这里取，免得各写一份（插件之间不互相 import）。
 */

/** 成员注册表服务名：成员插件在清单里记成可选依赖，注册表没装时照常起，只是不撤不放。 */
export const MEMBER_REGISTRY_SERVICE = 'member-registry:registry';

/**
 * 哪个成员插件管哪几位成员：插件关着时这几位不该在派活名单里。
 * 成员注册表装载时按设置里关掉的插件撤出；插件开着时它自己 apply 会放回（reinstate）。
 */
export const MEMBER_PLUGINS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  'member-claude': Object.freeze(['claude']),
  'member-codex': Object.freeze(['codex']),
  'member-antigravity': Object.freeze(['antigravity', 'antigravity-claude']),
  'member-feng': Object.freeze(['feng']),
});

/** 某个成员插件管的成员编号（拷一份，调用方改了不影响这里）。 */
export function membersOfPlugin(pluginId: string): string[] {
  return [...(MEMBER_PLUGINS[pluginId] ?? [])];
}

/** 关掉的这些插件管的成员编号（去重，保持出现顺序）。 */
export function membersOfDisabledPlugins(disabledPluginIds: unknown): string[] {
  const list: readonly unknown[] = Array.isArray(disabledPluginIds) ? disabledPluginIds : [];
  const ids: string[] = [];
  for (const pluginId of list) {
    if (typeof pluginId !== 'string') continue;
    for (const id of MEMBER_PLUGINS[pluginId] ?? []) if (!ids.includes(id)) ids.push(id);
  }
  return ids;
}

/** 注册表上成员插件要用的两样：关掉时撤下、再开时放回。 */
export interface MemberRegistryWithdrawable {
  withdraw(ids: readonly string[] | string): string[];
  reinstate(ids: readonly string[] | string): string[];
}

/** 取成员注册表：没装、没起来或不认 withdraw/reinstate 的老注册表都给 null。 */
export function memberRegistryOf(ctx: unknown): MemberRegistryWithdrawable | null {
  try {
    const record = (typeof ctx === 'object' && ctx !== null ? ctx : {}) as Record<string, unknown>;
    const reflect = record['reflect'] as { get?: (name: string, required: boolean) => unknown };
    const registry: unknown =
      typeof reflect?.get === 'function'
        ? reflect.get(MEMBER_REGISTRY_SERVICE, false)
        : record[MEMBER_REGISTRY_SERVICE];
    if (registry === null || typeof registry !== 'object') return null;
    const candidate = registry as Partial<MemberRegistryWithdrawable>;
    return typeof candidate.withdraw === 'function' && typeof candidate.reinstate === 'function'
      ? (registry as MemberRegistryWithdrawable)
      : null;
  } catch {
    return null;
  }
}
