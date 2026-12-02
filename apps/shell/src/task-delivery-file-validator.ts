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
