/** 依赖图判定：新依赖成不成环、顺着依赖能不能走到另一件，构造、发布、阻塞几处共用。 */

/** 依赖成不成环：从新依赖出发顺着依赖往下走，走回自己就是环。 */
export function makesCycle(center, taskId, dependsOn) {
  const seen = new Set();
  const stack = [...dependsOn];
  while (stack.length > 0) {
    const id = stack.pop();
    if (id === taskId) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    stack.push(...(center.tasks.get(id)?.dependsOn ?? []));
  }
  return false;
}

/** 顺着 dependsOn 从 fromId 走，能不能到 targetId：直接依赖或隔几层都算。 */
export function dependsReaches(center, fromId, targetId) {
  const seen = new Set();
  const stack = [...(center.tasks.get(fromId)?.dependsOn ?? [])];
  while (stack.length > 0) {
    const id = stack.pop();
    if (id === targetId) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    stack.push(...(center.tasks.get(id)?.dependsOn ?? []));
  }
  return false;
}
