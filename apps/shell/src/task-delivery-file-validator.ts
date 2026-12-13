import { lstat as fsLstat, realpath as fsRealpath } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { safeRelativePath } from '@feng/contracts';

export interface TaskDeliveryManifest {
  readonly workspace: string;
  readonly files: readonly string[];
}

export interface TaskDeliveryFileDependencies {
  readonly manifest: (taskId: string) => Promise<TaskDeliveryManifest | null>;
  readonly realpath?: (path: string) => Promise<string>;
  readonly lstat?: (path: string) => Promise<{ isSymbolicLink(): boolean }>;
}

function inside(root: string, candidate: string): boolean {
  const path = relative(root, candidate);
  return path !== '' && path !== '..' && !path.startsWith(`..${sep}`);
}

/**
 * 「任务交付」来源的文件校验器：标识是「任务编号:仓库内相对路径」。
 * 每次都从外壳自己的任务交付清单查工作目录与文件列表，核对真实路径、清单和符号链接；
 * 插件传来的只是一个清单里的相对路径，碰不到绝对路径。
 */
export function createTaskDeliveryFileValidator(
  source: TaskDeliveryFileDependencies,
): (id: string) => Promise<string> {
  const canonical = source.realpath ?? fsRealpath;
  const link = source.lstat ?? fsLstat;
  return async (id: string): Promise<string> => {
    const separator = id.indexOf(':');
    if (separator <= 0 || separator === id.length - 1) {
      throw new Error('文件标识必须是任务编号和文件相对路径');
    }
    const taskId = id.slice(0, separator);
    const path = safeRelativePath(id.slice(separator + 1));
    if (path === '') throw new Error('文件路径不在任务工作目录里，不允许操作');
    const manifest = await source.manifest(taskId);
    if (manifest === null) throw new Error('这件活没有交付清单，不允许操作');
    if (!manifest.files.some((file) => safeRelativePath(file) === path)) {
      throw new Error('文件不在这件活的交付清单里，不允许操作');
    }
    const workspace = manifest.workspace.trim();
    if (!isAbsolute(workspace)) throw new Error('这件活的工作目录不是本机绝对路径');
    const candidate = resolve(join(workspace, path));
    let stat: { isSymbolicLink(): boolean };
    try {
      stat = await link(candidate);
    } catch {
      throw new Error('文件已不存在或读不了');
    }
    if (stat.isSymbolicLink()) throw new Error('文件是符号链接，不允许操作');
    let root: string;
    let actual: string;
    try {
      [root, actual] = await Promise.all([canonical(resolve(workspace)), canonical(candidate)]);
    } catch {
      throw new Error('文件或工作目录已不存在或读不了');
    }
    if (!inside(root, actual)) throw new Error('文件不在这件活的工作目录里，不允许操作');
    return actual;
  };
}

/** 任务中心只读取件的两件事：按编号查（含已结束件）、按页翻已结束件。回执照插件 center.results 的形状。 */
export interface TaskDeliveryCenter {
  readonly lookup: (
    taskIds: readonly string[],
  ) => readonly Record<string, unknown>[] | Promise<readonly Record<string, unknown>[]>;
  readonly finishedPage: (
    page: number,
    pageSize: number,
  ) =>
    | {
        readonly total: number;
        readonly tasks: readonly Record<string, unknown>[];
      }
    | Promise<{
        readonly total: number;
        readonly tasks: readonly Record<string, unknown>[];
      }>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * 从 task-board/state 的 center.results 里按请求号认领这一条命令的回执。
 * 和界面 center-actions 的 centerReplyOf 同一形状：lastResult 会被别的命令换掉，只认编号对应的槽。
 */
export function centerResultOf(state: unknown, requestId: string): Record<string, unknown> | null {
  const center = isRecord(state) ? (isRecord(state['center']) ? state['center'] : state) : null;
  if (center === null) return null;
  const results = isRecord(center['results']) ? center['results'] : {};
  const reply = results[requestId] ?? center['lastResult'];
  if (!isRecord(reply) || reply['requestId'] !== requestId || reply['ok'] !== true) return null;
  return reply;
}

/** 兜底翻已结束件时一页多少条：插件单页最多 200，翻到没有为止。 */
const DELIVERY_PAGE_SIZE = 200;

/**
 * 按编号从任务中心取一件任务：广播里只有未结束的件，所以先走 center 的 lookup（含已结束件），
 * 没查到再翻 center 的已结束件页兜底。两条都走同一个只读取件入口，不在外壳另起一套查询。
 */
export async function findTaskOf(
  taskId: string,
  center: TaskDeliveryCenter,
): Promise<Record<string, unknown> | null> {
  const looked = await center.lookup([taskId]);
  const direct = looked.find((task) => isRecord(task) && task['id'] === taskId);
  if (isRecord(direct)) return direct;
  try {
    for (let page = 1; ; page += 1) {
      const reply = await center.finishedPage(page, DELIVERY_PAGE_SIZE);
      const found = reply.tasks.find((task) => isRecord(task) && task['id'] === taskId);
      if (isRecord(found)) return found;
      const exhausted =
        reply.tasks.length < DELIVERY_PAGE_SIZE ||
        (Number.isFinite(reply.total) && page * DELIVERY_PAGE_SIZE >= reply.total);
      if (exhausted) break;
    }
  } catch {
    // 老插件没给 finishedPage：lookup 没查到就按原来的「没有交付清单」处理。
  }
  return null;
}

/** 把一件任务拼成交付清单：改动文件和产物路径都算交付，没产物时也交一份空清单给校验器逐文件判。 */
export function manifestOfTask(task: Record<string, unknown>): TaskDeliveryManifest {
  const submission = isRecord(task['submission']) ? task['submission'] : null;
  const changed =
    submission !== null && Array.isArray(submission['changedFiles'])
      ? submission['changedFiles'].filter((file): file is string => typeof file === 'string')
      : [];
  const artifacts =
    submission !== null && Array.isArray(submission['artifacts'])
      ? submission['artifacts'].flatMap((item) =>
          isRecord(item) && typeof item['path'] === 'string' ? [item['path']] : [],
        )
      : [];
  const workspace =
    isRecord(task['workspace']) && typeof task['workspace']['path'] === 'string'
      ? task['workspace']['path']
      : typeof task['repoPath'] === 'string'
        ? task['repoPath']
        : '';
  return { workspace, files: [...changed, ...artifacts] };
}

/** 只读任务快照的交付清单：查不到任务返回 null，文件校验器照原样报「没有交付清单」。 */
export async function taskDeliveryManifestOf(
  taskId: string,
  center: TaskDeliveryCenter,
): Promise<TaskDeliveryManifest | null> {
  const task = await findTaskOf(taskId, center);
  return task === null ? null : manifestOfTask(task);
}
