/** preload 沙箱不能引本地模块，这份纯校验与 preload.ts 里的内联副本保持一致。 */
export const PLUGIN_CONTROL_ACTIONS = ['plugin:load', 'plugin:unload'] as const;

export type PluginControlAction = (typeof PLUGIN_CONTROL_ACTIONS)[number];

export const PLUGIN_ID_PATTERN = /^[A-Za-z0-9_-]+$/;
export const MAX_PLUGIN_ID_LENGTH = 64;

export function isValidPluginControlAction(value: unknown): value is PluginControlAction {
  return PLUGIN_CONTROL_ACTIONS.some((action) => action === value);
}

export function isValidPluginId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_PLUGIN_ID_LENGTH &&
    PLUGIN_ID_PATTERN.test(value)
  );
}
