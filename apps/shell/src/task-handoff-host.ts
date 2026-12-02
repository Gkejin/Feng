import { Buffer } from 'node:buffer';
import { randomBytes } from 'node:crypto';
import {
  lstat as fsLstat,
  mkdir as fsMkdir,
  realpath as fsRealpath,
  writeFile as fsWriteFile,
  copyFile as fsCopyFile,
} from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import {
  TASK_HANDOFF_DOCUMENT_NAMES,
  safeRelativePath,
  type TaskDeliveryFileArgs,
  type TaskDeliveryFileResult,
  type TaskHandoffCanceled,
  type TaskHandoffFileRef,
  type TaskHandoffFolderArgs,
  type TaskHandoffFolderResult,
  type TaskHandoffSessionArgs,
  type TaskHandoffSessionResult,
  type TaskHandoffWriteArgs,
  type TaskHandoffWriteResult,
} from '@feng/contracts';

/**
 * 任务资料包的宿主底座：文件夹 token 仓、写包/拷文件/打开、读会话、交付文件动作。
 * 插件只碰得到一次性 token 和清单相对路径；绝对路径、符号链接和越界目标都由这里挡掉。
 */

/** 每份文档最多 2 MiB；四份加起来最多 8 MiB，别让一个大包把外壳拖死。 */
const MAX_DOCUMENT_BYTES = 2 * 1024 * 1024;
/** 文件夹 token 约 10 分钟过期，且只能用一次。 */
const TOKEN_TTL_MS = 10 * 60 * 1000;
/** 读 render-run 会话的等待上限。 */
const SESSION_TIMEOUT_MS = 30 * 1000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function inside(root: string, candidate: string): boolean {
  const path = relative(root, candidate);
  return path !== '' && path !== '..' && !path.startsWith(`..${sep}`);
}

/** 父目录可能就是根目录本身，这里允许「等于」。 */
function within(root: string, candidate: string): boolean {
  const path = relative(root, candidate);
  return path === '' || inside(root, candidate);
}

export interface TaskHandoffFs {
  realpath(path: string): Promise<string>;
  lstat(path: string): Promise<{ isSymbolicLink(): boolean }>;
  mkdir(path: string, options?: { recursive?: boolean }): Promise<unknown>;
  writeFile(path: string, text: string, encoding: string): Promise<void>;
  copyFile(from: string, to: string): Promise<void>;
}

export interface TaskHandoffDialog {
  showOpenDialog(options: {
    title?: string;
    properties: readonly ('openDirectory' | 'createDirectory')[];
  }): Promise<{ canceled: boolean; filePaths: readonly string[] }>;
}

export interface TaskHandoffHostDeps {
  /** 选资料包文件夹：只写用户在这个对话框里选中的目录。 */
  dialog?: TaskHandoffDialog | undefined;
  fs?: Partial<TaskHandoffFs> | undefined;
  /** 按任务编号从任务板快照取 lastSessionId，外壳自己选会话，插件指定不了。 */
  taskSnapshot?: ((taskId: string) => Promise<Record<string, unknown> | null>) | undefined;
  /** 向 render-run 问状态；读不到或超时都当没有会话。 */
  renderRunState?: ((sessionId: string) => Promise<unknown>) | undefined;
  /** 同一个任务交付校验器，写包和交付文件动作共用。 */
  validator?: ((id: string) => Promise<string>) | undefined;
  clipboard?: { writeText(text: string): void | Promise<void> } | undefined;
  openPath?: ((path: string) => void | Promise<unknown>) | undefined;
  showItemInFolder?: ((path: string) => void) | undefined;
  now?: (() => number) | undefined;
  randomToken?: (() => string) | undefined;
  sessionTimeoutMs?: number | undefined;
}

export interface TaskHandoffHost {
  folder(
    pluginId: string,
    args: TaskHandoffFolderArgs,
  ): Promise<TaskHandoffFolderResult | TaskHandoffCanceled>;
  write(pluginId: string, args: TaskHandoffWriteArgs): Promise<TaskHandoffWriteResult>;
  session(args: TaskHandoffSessionArgs): Promise<TaskHandoffSessionResult>;
  deliveryFile(args: TaskDeliveryFileArgs): Promise<TaskDeliveryFileResult>;
}

interface TokenEntry {
  readonly pluginId: string;
  readonly folder: string;
  readonly expiresAt: number;
  readonly used: boolean;
}

function fsOf(deps: TaskHandoffHostDeps): TaskHandoffFs {
  return {
    realpath: deps.fs?.realpath ?? fsRealpath,
    lstat: deps.fs?.lstat ?? fsLstat,
    mkdir: deps.fs?.mkdir ?? fsMkdir,
    writeFile: deps.fs?.writeFile ?? ((path, text) => fsWriteFile(path, text, 'utf8')),
    copyFile: deps.fs?.copyFile ?? fsCopyFile,
  };
}

/** 写之前把目标路径上的每一级都摸一遍：符号链接和跑到根目录外的目录一律拒绝。 */
async function assertWritableInside(
  fs: TaskHandoffFs,
  root: string,
  target: string,
): Promise<void> {
  if (!inside(root, target)) throw new Error('目标路径不在选中的文件夹里，不允许写');
  const parent = dirname(target);
  let current = root;
  const segments = relative(root, parent)
    .split(sep)
    .filter((part) => part !== '');
  for (const segment of segments) {
    current = join(current, segment);
    let stat: { isSymbolicLink(): boolean } | null = null;
    try {
      stat = await fs.lstat(current);
    } catch {
      // 还没建的目录，建完后再核对真实路径。
    }
    if (stat?.isSymbolicLink()) throw new Error('目标路径上有符号链接，不允许写');
    if (stat !== null && !inside(root, await fs.realpath(current))) {
      throw new Error('目标路径跑到选中的文件夹外面了');
    }
  }
  let targetStat: { isSymbolicLink(): boolean } | null = null;
  try {
    targetStat = await fs.lstat(target);
  } catch {
    // 目标还不存在，可以写。
  }
  if (targetStat?.isSymbolicLink()) throw new Error('目标文件是符号链接，不允许覆盖');
  await fs.mkdir(parent, { recursive: true });
  if (!within(root, await fs.realpath(parent))) {
    throw new Error('目标路径跑到选中的文件夹外面了');
  }
}

/** render-run 状态只按 JSON 回给插件；拿不到、读不懂都当没有。 */
function jsonSafe(value: unknown): unknown {
  try {
    return JSON.parse(JSON.stringify(value ?? null)) as unknown;
  } catch {
    return null;
  }
}

/** 等一会儿就放弃读会话，别让插件一直挂着；定时器不拦进程退出。 */
function withSessionTimeout<T>(work: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise<T>((resolve) => {
    let done = false;
    const finish = (value: T): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => finish(fallback), ms);
    (timer as { unref?: () => void }).unref?.();
    work.then(finish, () => finish(fallback));
  });
}

export function createTaskHandoffHost(deps: TaskHandoffHostDeps): TaskHandoffHost {
  const tokens = new Map<string, TokenEntry>();
  const now = deps.now ?? Date.now;
  const randomToken = deps.randomToken ?? (() => randomBytes(24).toString('hex'));
  const sessionTimeoutMs = deps.sessionTimeoutMs ?? SESSION_TIMEOUT_MS;

  function consume(pluginId: string, token: string): string {
    if (typeof pluginId !== 'string' || pluginId === '') throw new Error('插件编号不对');
    const entry = tokens.get(token);
    if (entry === undefined) throw new Error('资料包令牌不对或已经用过，请重新选文件夹');
    tokens.delete(token);
    if (entry.pluginId !== pluginId) throw new Error('这个资料包不是这家插件的');
    if (entry.used || now() >= entry.expiresAt) {
      throw new Error('资料包令牌已经过期或用过了，请重新选文件夹');
    }
    return entry.folder;
  }

  function documentsOf(raw: unknown): Record<string, string> {
    if (!isRecord(raw)) throw new Error('资料包文档格式不对');
    const documents: Record<string, string> = {};
    for (const [name, content] of Object.entries(raw)) {
      if (
        !TASK_HANDOFF_DOCUMENT_NAMES.includes(name as (typeof TASK_HANDOFF_DOCUMENT_NAMES)[number])
      ) {
        throw new Error(`资料包不认识这份文档：${name}`);
      }
      if (typeof content !== 'string') throw new Error(`文档 ${name} 不是文本`);
      if (Buffer.byteLength(content, 'utf8') > MAX_DOCUMENT_BYTES) {
        throw new Error(`文档 ${name} 太大`);
      }
      documents[name] = content;
    }
    return documents;
  }

  function filesOf(raw: unknown): readonly TaskHandoffFileRef[] {
    if (!Array.isArray(raw)) throw new Error('交付文件列表格式不对');
    if (raw.length > 1000) throw new Error('交付文件太多，一次最多拷 1000 个');
    return raw.map((item: unknown): TaskHandoffFileRef => {
      if (
        !isRecord(item) ||
        typeof item['taskId'] !== 'string' ||
        typeof item['relative'] !== 'string'
      ) {
        throw new Error('交付文件项格式不对');
      }
      const path = safeRelativePath(item['relative']);
      if (path === '') throw new Error('交付文件路径不在工作目录里');
      return { taskId: item['taskId'], relative: path };
    });
  }

  return {
    async folder(pluginId, args) {
      if (deps.dialog === undefined) throw new Error('外壳还没接上选文件夹');
      const picked = await deps.dialog.showOpenDialog({
        title:
          typeof args?.title === 'string' && args.title.trim() !== ''
            ? args.title
            : '任务资料包存到哪个文件夹',
        properties: ['openDirectory', 'createDirectory'],
      });
      const chosen = picked.filePaths[0];
      if (picked.canceled || chosen === undefined || chosen === '') return { canceled: true };
      const folder = resolve(await fsOf(deps).realpath(chosen));
      const token = randomToken();
      tokens.set(token, { pluginId, folder, expiresAt: now() + TOKEN_TTL_MS, used: false });
      return { folder, token };
    },

    async write(pluginId, args) {
      const folder = consume(pluginId, typeof args?.token === 'string' ? args.token : '');
      const fs = fsOf(deps);
      const documents = documentsOf(args?.documents);
      const files = filesOf(args?.files);
      if (deps.validator === undefined) throw new Error('外壳还没接上交付文件校验器');
      const root = resolve(await fs.realpath(folder));
      for (const [name, content] of Object.entries(documents)) {
        const target = resolve(root, name);
        await assertWritableInside(fs, root, target);
        await fs.writeFile(target, content, 'utf8');
      }
      const copied: string[] = [];
      const missing: string[] = [];
      for (const file of files) {
        const source = await deps.validator(`${file.taskId}:${file.relative}`).catch(() => null);
        if (source === null) {
          missing.push(file.relative);
          continue;
        }
        const target = resolve(root, '产物', file.relative);
        await assertWritableInside(fs, root, target);
        try {
          await fs.copyFile(source, target);
          copied.push(file.relative);
        } catch {
          missing.push(file.relative);
        }
      }
      await deps.openPath?.(root);
      return { folder: root, copied, missing };
    },

    async session(args) {
      const taskId = typeof args?.taskId === 'string' ? args.taskId.trim() : '';
      if (taskId === '') throw new Error('读会话要给任务编号');
      if (deps.taskSnapshot === undefined || deps.renderRunState === undefined) {
        return { run: null };
      }
      const task = await deps.taskSnapshot(taskId).catch(() => null);
      const sessionId =
        isRecord(task) && typeof task['lastSessionId'] === 'string' ? task['lastSessionId'] : '';
      if (sessionId === '') return { run: null };
      const run = await withSessionTimeout(
        Promise.resolve().then(() => deps.renderRunState?.(sessionId) ?? null),
        sessionTimeoutMs,
        null,
      );
      return { run: jsonSafe(run) };
    },

    async deliveryFile(args) {
      if (deps.validator === undefined) return { ok: false, reason: '外壳还没接上交付文件校验器' };
      const taskId = typeof args?.taskId === 'string' ? args.taskId : '';
      const path = typeof args?.relative === 'string' ? safeRelativePath(args.relative) : '';
      if (taskId === '' || path === '') return { ok: false, reason: '交付文件标识不对' };
      if (args.action !== 'open' && args.action !== 'reveal' && args.action !== 'copyPath') {
        return { ok: false, reason: '不认识这个交付文件动作' };
      }
      let absolute: string;
      try {
        absolute = await deps.validator(`${taskId}:${path}`);
      } catch (error: unknown) {
        return { ok: false, reason: error instanceof Error ? error.message : String(error) };
      }
      try {
        if (args.action === 'open') await deps.openPath?.(absolute);
        else if (args.action === 'reveal') deps.showItemInFolder?.(absolute);
        else await deps.clipboard?.writeText(absolute);
        return { ok: true };
      } catch (error: unknown) {
        return { ok: false, reason: error instanceof Error ? error.message : String(error) };
      }
    },
  };
}
