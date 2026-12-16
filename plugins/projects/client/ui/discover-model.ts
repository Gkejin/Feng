/**
 * 「在这台电脑上找项目」的数据整理：读 projects.discover 的回执、算弹窗该画哪种状态、
 * 勾选和分类怎么记、批量登记怎么拼参数。全是纯函数，单测直接引，不碰宿主。
 */
import type { Visibility } from './model';

export interface DiscoveredRepo {
  readonly path: string;
  readonly name: string;
  readonly hasRemote: boolean;
  /** 后端按远程仓库和许可证文件猜的分类，界面只拿来预选，登记仍要用户点。 */
  readonly suggestedVisibility: Visibility;
  readonly reasonText: string;
  readonly memoryProject: string | null;
  /** 已经在清单里：列出来但不能再勾。 */
  readonly registered: boolean;
}

export type DiscoverReply =
  | { readonly kind: 'canceled' }
  | {
      readonly kind: 'found';
      readonly repos: readonly DiscoveredRepo[];
      readonly scanned: number;
      readonly truncated: boolean;
    };

export type DiscoverState =
  | { readonly kind: 'running' }
  | { readonly kind: 'error'; readonly error: string }
  | {
      readonly kind: 'done';
      readonly repos: readonly DiscoveredRepo[];
      readonly scanned: number;
      readonly truncated: boolean;
    };

/** 弹窗正文画哪一种：在找、出错、一个没找到、找到的全登记过、有能勾的。 */
export type DiscoverView = 'running' | 'error' | 'none' | 'all-registered' | 'list';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function count(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;
}

/** 名字空了就用路径最后一段，再不行用整条路径。 */
function nameOf(record: Record<string, unknown>, path: string): string {
  const name = text(record['name']);
  if (name !== '') return name;
  const last = path.split(/[\\/]/u).filter((part) => part !== '');
  return last.at(-1) ?? path;
}

export function discoveredRepoOf(value: unknown): DiscoveredRepo | null {
  if (!isRecord(value)) return null;
  const path = text(value['path']);
  if (path === '') return null;
  const remote = text(value['remoteUrl']);
  return {
    path,
    name: nameOf(value, path),
    hasRemote: remote !== '',
    suggestedVisibility: value['suggestedVisibility'] === 'open-source' ? 'open-source' : 'private',
    reasonText: text(value['visibilityReasonText']),
    memoryProject: text(value['memoryProject']) === '' ? null : text(value['memoryProject']),
    registered: text(value['registeredId']) !== '',
  };
}

/** 读回执：用户在选文件夹时点了取消回 canceled；格式不对回 null，由界面当出错处理。 */
export function discoverReplyOf(fields: Record<string, unknown>): DiscoverReply | null {
  if (fields['canceled'] === true) return { kind: 'canceled' };
  if (!Array.isArray(fields['discovered'])) return null;
  const seen = new Set<string>();
  const repos: DiscoveredRepo[] = [];
  for (const item of fields['discovered']) {
    const repo = discoveredRepoOf(item);
    if (repo === null || seen.has(repo.path)) continue;
    seen.add(repo.path);
    repos.push(repo);
  }
  return {
    kind: 'found',
    repos,
    scanned: count(fields['scanned']),
    truncated: fields['truncated'] === true,
  };
}

export function discoverViewOf(state: DiscoverState): DiscoverView {
  if (state.kind === 'running' || state.kind === 'error') return state.kind;
  if (state.repos.length === 0) return 'none';
  return state.repos.some((repo) => !repo.registered) ? 'list' : 'all-registered';
}

/** 一行的选择：勾没勾、分类定成哪种。 */
export interface RowChoice {
  readonly checked: boolean;
  readonly visibility: Visibility;
}

export type Choices = Readonly<Record<string, RowChoice>>;

/** 刚找完：一个都不勾，分类按后端猜的预选。 */
export function initialChoices(repos: readonly DiscoveredRepo[]): Choices {
  const choices: Record<string, RowChoice> = {};
  for (const repo of repos) {
    if (repo.registered) continue;
    choices[repo.path] = { checked: false, visibility: repo.suggestedVisibility };
  }
  return choices;
}

export function checkedRepos(
  repos: readonly DiscoveredRepo[],
  choices: Choices,
): readonly DiscoveredRepo[] {
  return repos.filter((repo) => !repo.registered && choices[repo.path]?.checked === true);
}

/** 「全选」：能勾的都勾上了就是 true。 */
export function allChecked(repos: readonly DiscoveredRepo[], choices: Choices): boolean {
  const open = repos.filter((repo) => !repo.registered);
  return open.length > 0 && open.every((repo) => choices[repo.path]?.checked === true);
}

export function withAllChecked(
  repos: readonly DiscoveredRepo[],
  choices: Choices,
  checked: boolean,
): Choices {
  const next: Record<string, RowChoice> = { ...choices };
  for (const repo of repos) {
    if (repo.registered) continue;
    next[repo.path] = {
      checked,
      visibility: choices[repo.path]?.visibility ?? repo.suggestedVisibility,
    };
  }
  return next;
}

/** 登记一条要发的参数：名字、分类、资料目录都照这一行的；说明留空，登记后能在编辑里补。 */
export function addFieldsOf(repo: DiscoveredRepo, choice: RowChoice): Record<string, unknown> {
  return {
    path: repo.path,
    name: repo.name,
    visibility: choice.visibility,
    note: '',
    memoryProject: repo.memoryProject ?? '',
  };
}

/** 登记完把成功的标成已登记，弹窗里不必重找一遍。 */
export function markRegistered(
  repos: readonly DiscoveredRepo[],
  done: ReadonlySet<string>,
): DiscoveredRepo[] {
  return repos.map((repo) => (done.has(repo.path) ? { ...repo, registered: true } : repo));
}

/** 找完的一句总述：看了多少文件夹、找到几个、几个已登记。 */
export function summaryText(state: Extract<DiscoverState, { kind: 'done' }>): string {
  const registered = state.repos.filter((repo) => repo.registered).length;
  const head = `看了 ${state.scanned} 个文件夹，找到 ${state.repos.length} 个项目`;
  return registered === 0 ? head : `${head}，其中 ${registered} 个已经登记过`;
}

export const TRUNCATED_TEXT =
  '文件夹太多，只找了前一部分；没看到想要的项目，就点「另选文件夹找」指给风';
export const NONE_TEXT =
  '常放代码的几处（家目录、桌面、文档和已登记项目的旁边）没找到版本库；项目放在别处就点「另选文件夹找」';
export const ALL_REGISTERED_TEXT = '找到的项目都已经在清单里了';

export function submitLabel(picked: number, busy: boolean): string {
  if (busy) return '正在登记…';
  return picked === 0 ? '先勾要登记的项目' : `登记勾选的 ${picked} 个`;
}

/** 批量登记的结果说成一句：全成功、部分失败。 */
export function batchNotice(added: readonly string[], failed: number): string {
  if (failed === 0) {
    return added.length === 1 ? `已登记「${added[0]}」` : `已登记 ${added.length} 个项目`;
  }
  if (added.length === 0) return `${failed} 个没登记上，原因写在各自那一行`;
  return `已登记 ${added.length} 个，${failed} 个没登记上，原因写在各自那一行`;
}
