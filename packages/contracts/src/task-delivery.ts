/**
 * 本次交付：文件和产物只由派活程序从工作目录收集后交给状态机。
 * 这里只做路径、类型和差异大小的纯处理，不读用户文件。
 */

/** 单个文件差异写进存档前的字符上限。 */
export const MAX_DIFF_CHARS = 32_000;
/** 整件交付全部差异加总的字符上限。 */
export const MAX_TOTAL_DIFF_CHARS = 256_000;
/** 本次新文件超过这个字节数就不读进内存，交付里只写一句说明；与 diff 的几个上限同一类口径。 */
export const MAX_NEW_FILE_BYTES = 256 * 1024;

const ARTIFACT_TYPES: Readonly<Record<string, string>> = Object.freeze({
  '.md': '文档',
  '.txt': '文档',
  '.pdf': '文档',
  '.doc': '文档',
  '.docx': '文档',
  '.png': '图片',
  '.jpg': '图片',
  '.jpeg': '图片',
  '.webp': '图片',
  '.gif': '图片',
  '.svg': '图片',
  '.mp3': '音频',
  '.wav': '音频',
  '.mp4': '视频',
  '.webm': '视频',
  '.zip': '压缩包',
  '.json': '数据',
  '.csv': '数据',
  '.html': '网页',
});

function slash(path: string): string {
  return String(path).replaceAll('\\', '/');
}

/** 仓库内相对路径：拒绝绝对路径、盘符和向上跳，避免把工作目录外的文件算成交付。 */
export function safeRelativePath(path: string): string {
  const value = slash(path);
  if (value === '' || value.startsWith('/') || /^[A-Za-z]:/u.test(value)) return '';
  const parts: string[] = [];
  for (const part of value.split('/')) {
    if (part === '' || part === '.') continue;
    if (part !== '..') {
      parts.push(part);
      continue;
    }
    if (parts.length === 0) return '';
    parts.pop();
  }
  return parts.join('/');
}

/**
 * 把仓库内相对路径接到工作目录后面，得到本机绝对位置。
 * 只拼字符串、不引 node:path：契约包也给界面和沙箱 preload 用，不能依赖 Node 内置模块。
 * 盘符或两个反斜杠开头的按 Windows 写法用反斜杠，其余用正斜杠；
 * 相对路径都先过 safeRelativePath，拼出来必在工作目录里。
 */
function joinInside(root: string, relativePath: string): string {
  const windows = /^[A-Za-z]:/u.test(root) || root.startsWith('\\\\');
  const separator = windows ? '\\' : '/';
  const base = (windows ? root.replaceAll('/', separator) : root).replace(/[\\/]+$/u, '');
  return `${base}${separator}${relativePath.split('/').join(separator)}`;
}

export function artifactType(path: string): string {
  const match = /\.[^./]+$/u.exec(safeRelativePath(path));
  return ARTIFACT_TYPES[(match?.[0] ?? '').toLowerCase()] ?? '文件';
}

/** 一件新产物：相对路径、绝对位置、按扩展名分的类型和给人看的一句说明。 */
export interface DeliveryArtifact {
  readonly path: string;
  readonly absolutePath: string;
  readonly type: string;
  readonly description: string;
}

/** 新文件就是本次新产物；位置由工作目录和相对路径拼出，不采信模型报的绝对路径。 */
export function buildArtifacts(root: string, addedFiles: readonly string[]): DeliveryArtifact[] {
  if (typeof root !== 'string' || root === '') return [];
  const seen = new Set<string>();
  const artifacts: DeliveryArtifact[] = [];
  for (const file of addedFiles) {
    const path = safeRelativePath(file);
    if (path === '' || seen.has(path)) continue;
    seen.add(path);
    artifacts.push({
      path,
      absolutePath: joinInside(root, path),
      type: artifactType(path),
      description: `程序从工作目录收集的新${artifactType(path)}`,
    });
  }
  return artifacts;
}

/** 差异写进存档前截断；单文件和整件交付都有上限，避免二进制或大生成文件撑爆状态。 */
export function diffText(
  text: string,
  remaining: number = MAX_TOTAL_DIFF_CHARS,
): { readonly text: string; readonly truncated: boolean } {
  const value = String(text ?? '');
  const limit = Math.max(0, Math.min(MAX_DIFF_CHARS, remaining));
  if (value.length <= limit) return { text: value, truncated: false };
  return { text: `${value.slice(0, limit)}\n…（差异过长，已截断）`, truncated: true };
}

/** 受控打开／复制位置前再核一次：必须是这件交回清单里的文件，且真的在工作目录内。 */
export function deliveryLocation(
  task: {
    readonly repoPath?: string;
    readonly workspace?: { readonly path?: string } | null;
    readonly submission?: { readonly changedFiles?: readonly string[] } | null;
  },
  file: string,
): { readonly path: string; readonly absolutePath: string; readonly root: string } | null {
  const path = safeRelativePath(file);
  if (path === '') return null;
  const changed = task.submission?.changedFiles;
  if (!changed?.some((item) => safeRelativePath(item) === path)) {
    return null;
  }
  // 工作目录优先，没给工作目录才退回仓库路径，与真值链同口径。
  const workspacePath = task.workspace?.path;
  const root =
    workspacePath !== undefined && workspacePath !== '' ? workspacePath : (task.repoPath ?? '');
  if (root === '') return null;
  return { path, absolutePath: joinInside(root, path), root };
}
