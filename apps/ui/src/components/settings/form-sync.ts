/**
 * 设置表单跟上别处改的值：外观面板拖「界面缩放」、另一个窗口改了设置、快捷键换了档，
 * 后端推回新值时，开着的设置页要显示新值；不然表单还拿着旧值，下次随便改一项又把旧值整份写回去。
 *
 * 表单自己改的值也会被后端推回来（回声）：回声不往表单里写，免得打字打到一半被推回来的值盖掉。
 * 认回声的办法：表单交出去的每项记下「最后交出去的值」，推回来的正好是它就算回声、清掉记录；
 * 还没等到回声时推回来的中间值也不写（用户正在改这一项，以用户手上的为准）。
 */

/** 表单交出去、还没等到后端推回来的值：设置键 → 最后一次交出去的值。 */
export type PendingEchoes = Map<string, unknown>;

/** 设置值都是 JSON：数、字、真假、数组、对象，按内容比。 */
export function sameSettingValue(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (typeof left !== 'object' || typeof right !== 'object' || left === null || right === null) {
    return false;
  }
  if (Array.isArray(left) !== Array.isArray(right)) return false;
  if (Array.isArray(left) && Array.isArray(right)) {
    return (
      left.length === right.length &&
      left.every((item, index) => sameSettingValue(item, right[index]))
    );
  }
  const leftRecord = left as Readonly<Record<string, unknown>>;
  const rightRecord = right as Readonly<Record<string, unknown>>;
  const keys = Object.keys(leftRecord);
  return (
    keys.length === Object.keys(rightRecord).length &&
    keys.every(
      (key) =>
        Object.prototype.hasOwnProperty.call(rightRecord, key) &&
        sameSettingValue(leftRecord[key], rightRecord[key]),
    )
  );
}

/** 表单这次交出去的值里，和上一次表单里不一样的那几项记成待回声。 */
export function recordEmitted(
  pending: PendingEchoes,
  before: Readonly<Record<string, unknown>>,
  emitted: Readonly<Record<string, unknown>>,
): void {
  for (const [key, value] of Object.entries(emitted)) {
    if (!sameSettingValue(before[key], value)) pending.set(key, value);
  }
}

/**
 * 外面推来的值里，哪些是别处改的、要写进表单：和上一份推来的比变了的项，去掉表单自己的回声。
 * 推回来的正好是表单最后交出去的值：回声，清掉记录、不写；还不是：用户还在改这项，也不写。
 */
export function externalChanges(
  previous: Readonly<Record<string, unknown>>,
  next: Readonly<Record<string, unknown>>,
  pending: PendingEchoes,
): Readonly<Record<string, unknown>> {
  const changes: Record<string, unknown> = {};
  const keys = new Set([...Object.keys(previous), ...Object.keys(next), ...pending.keys()]);
  for (const key of keys) {
    // 推来的已经是表单最后交出去的值：回声到了（推送合并过、值没变也算），清掉记录。
    if (pending.has(key) && sameSettingValue(pending.get(key), next[key])) {
      pending.delete(key);
      continue;
    }
    if (sameSettingValue(previous[key], next[key])) continue;
    if (pending.has(key)) continue;
    changes[key] = next[key];
  }
  return changes;
}

/**
 * 把别处改的值写进表单数据（按声明分组的那份）：只动这几项，别的项、表单里还留着的坏值照旧。
 * 一项都没变就交回原来那份，免得表单白白重画。
 */
export function withExternalValues(
  formData: Readonly<Record<string, Readonly<Record<string, unknown>>>>,
  changes: Readonly<Record<string, unknown>>,
): Record<string, Record<string, unknown>> {
  let changed = false;
  const next: Record<string, Record<string, unknown>> = {};
  for (const [groupId, group] of Object.entries(formData)) {
    let copy: Record<string, unknown> | null = null;
    for (const key of Object.keys(group)) {
      if (!Object.prototype.hasOwnProperty.call(changes, key)) continue;
      if (sameSettingValue(group[key], changes[key])) continue;
      copy ??= { ...group };
      copy[key] = changes[key];
    }
    if (copy !== null) changed = true;
    next[groupId] = copy ?? { ...group };
  }
  return changed ? next : formData;
}
