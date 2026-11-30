import { defaultSettingValues } from '@feng/contracts';

/** 出厂值只从契约取，界面不另存一份，免得两边改出不同的「已改」。 */
const DEFAULTS: Readonly<Record<string, unknown>> = defaultSettingValues();

function sameValue(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (Array.isArray(left) && Array.isArray(right)) {
    return (
      left.length === right.length && left.every((item, index) => sameValue(item, right[index]))
    );
  }
  return false;
}

/** 和出厂值不同的项才算「已改」；值还没读到时不算，免得加载中满屏标签。 */
export function isSettingModified(key: string, value: unknown): boolean {
  if (value === undefined) return false;
  return !sameValue(value, DEFAULTS[key]);
}

export function modifiedSettingKeys(values: Readonly<Record<string, unknown>>): Set<string> {
  const keys = new Set<string>();
  for (const [key, value] of Object.entries(values)) {
    if (isSettingModified(key, value)) keys.add(key);
  }
  return keys;
}
