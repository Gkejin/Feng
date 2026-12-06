/**
 * 记忆页左栏把规则、项目资料按所在文件夹分组：插件给的名字是从记忆文件夹算起的相对位置（/ 分隔）。
 */

export interface FolderGroup<T> {
  /** 文件夹位置，最外层是空串。 */
  readonly folder: string;
  readonly items: readonly T[];
}

/** 最后一段：「记忆/AI应用专属规则/Claude-Code.md」→「Claude-Code.md」。 */
export function baseName(name: string): string {
  return name.slice(name.lastIndexOf('/') + 1);
}

/**
 * 一份规则归左栏哪一格：核心记忆（插件标了 isCore）不管挪没挪进「记忆」都归「通用记忆」，
 * 别的最外层文件也归它（都返回空串）；其余照第一层文件夹名，比如「记忆」「经验」。
 */
export function sectionOf(rule: { readonly name: string; readonly isCore?: boolean }): string {
  if (rule.isCore === true || !rule.name.includes('/')) return '';
  return rule.name.slice(0, rule.name.indexOf('/'));
}

function folderOf(name: string): string {
  const at = name.lastIndexOf('/');
  return at < 0 ? '' : name.slice(0, at);
}

/** 按所在文件夹分组；组的先后按第一次出现的先后，组里保持原来的顺序。 */
export function groupByFolder<T extends { readonly name: string }>(
  items: readonly T[],
): FolderGroup<T>[] {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const folder = folderOf(item.name);
    const group = groups.get(folder);
    if (group === undefined) groups.set(folder, [item]);
    else group.push(item);
  }
  return [...groups].map(([folder, grouped]) => ({ folder, items: grouped }));
}

export interface ProjectGroup<T> {
  /** 项目名，就是「项目」下第一层文件夹的名字；不在「项目」下的（最外层的文件）是空串。 */
  readonly project: string;
  /** 每份文件和它在项目里的位置（去掉「项目/<项目名>/」那一截）。 */
  readonly items: readonly { readonly item: T; readonly label: string }[];
}

/** 项目资料按项目分组：「项目/风/方案/总体.md」归「风」，显示「方案/总体.md」。 */
export function groupByProject<T extends { readonly name: string }>(
  items: readonly T[],
  projectsFolder: string,
): ProjectGroup<T>[] {
  const prefix = `${projectsFolder}/`;
  const groups = new Map<string, { item: T; label: string }[]>();
  for (const item of items) {
    let project = '';
    let label = item.name;
    if (item.name.startsWith(prefix)) {
      const rest = item.name.slice(prefix.length);
      const at = rest.indexOf('/');
      // 直接放在「项目」里、不属于哪个项目的文件，归到「项目」这一组。
      project = at < 0 ? projectsFolder : rest.slice(0, at);
      label = at < 0 ? rest : rest.slice(at + 1);
    }
    const group = groups.get(project);
    if (group === undefined) groups.set(project, [{ item, label }]);
    else group.push({ item, label });
  }
  return [...groups].map(([project, grouped]) => ({ project, items: grouped }));
}
