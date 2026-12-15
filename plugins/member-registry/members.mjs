/**
 * 哪个成员插件管哪几位成员：插件关着时这几位不该在派活名单里。
 * 成员注册表装载时按设置里关掉的插件撤出；插件开着时它自己 apply 会放回（reinstate）。
 * 只放常量，不带副作用，成员插件和注册表都从这里取，免得各写一份。
 */
export const MEMBER_PLUGINS = Object.freeze({
  'member-claude': Object.freeze(['claude']),
  'member-codex': Object.freeze(['codex']),
  'member-antigravity': Object.freeze(['antigravity', 'antigravity-claude']),
  'member-feng': Object.freeze(['feng']),
});

/** 关掉的这些插件管的成员编号（去重，保持出现顺序）。 */
export function membersOfDisabledPlugins(disabledPluginIds) {
  const list = Array.isArray(disabledPluginIds) ? disabledPluginIds : [];
  const ids = [];
  for (const pluginId of list) {
    const owned = typeof pluginId === 'string' ? MEMBER_PLUGINS[pluginId] : undefined;
    for (const id of owned ?? []) if (!ids.includes(id)) ids.push(id);
  }
  return ids;
}
