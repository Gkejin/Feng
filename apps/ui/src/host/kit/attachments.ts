/**
 * 附件跟着这句话走，不上传：正文后面空一行，每个附件一行「[附件:名字:完整路径]」，成员照路径去读；
 * 时间线上再拆出来画成芯片。Windows 文件名里没有冒号，路径里的盘符冒号不影响拆。
 * 文件夹也按路径挂，路径末尾多一个分隔符：成员一看就知道是文件夹，界面据此画文件夹图标。
 */
export interface Attachment {
  readonly name: string;
  readonly path: string;
  readonly size?: number;
}

const LINE = /^\[附件:([^:\]\r\n]+):([^\]\r\n]+)\]$/u;

export function withAttachments(body: string, files: readonly Attachment[]): string {
  if (files.length === 0) {
    return body;
  }
  const lines = files.map((file) => `[附件:${file.name}:${file.path}]`).join('\n');
  return body.trim() === '' ? lines : `${body.replace(/\s+$/u, '')}\n\n${lines}`;
}

/** 从一句话末尾拆出附件行；没有附件时正文原样返回。 */
export function splitAttachments(text: string): {
  readonly body: string;
  readonly files: readonly Attachment[];
} {
  const lines = text.split(/\r?\n/u);
  const files: Attachment[] = [];
  let end = lines.length;
  while (end > 0) {
    const match = LINE.exec((lines[end - 1] ?? '').trim());
    if (match === null) {
      break;
    }
    files.unshift({ name: match[1] ?? '', path: match[2] ?? '' });
    end -= 1;
  }
  if (files.length === 0) {
    return { body: text, files };
  }
  return { body: lines.slice(0, end).join('\n').replace(/\s+$/u, ''), files };
}

/** 大小写到 B、KB、MB，数和单位之间空一格。 */
export function fileSizeText(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) {
    return '';
  }
  if (bytes < 1024) {
    return `${String(bytes)} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${String(Math.round(bytes / 1024))} KB`;
  }
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** 选的、拖进来的文件在本机的完整位置；拿不到回空串，芯片标红、发送按钮说明原因。 */
export function pathForFile(file: File): string {
  const api = (window as unknown as { fengApp?: { pathForFile?: (picked: File) => string } })
    .fengApp;
  try {
    return api?.pathForFile?.(file) ?? '';
  } catch {
    return '';
  }
}

/** 拖进来、粘贴进来、选进来的一项：浏览器给的文件对象，加上它是不是文件夹。 */
export interface PickedItem {
  readonly file: File;
  readonly folder: boolean;
}

/** 拖放、粘贴给的那一包：只用到文件列表和条目（条目认得出文件夹）。 */
export interface TransferLike {
  readonly files?: ArrayLike<File> | null;
  readonly items?: ArrayLike<{
    readonly kind: string;
    readonly webkitGetAsEntry?: () => { readonly isDirectory: boolean } | null;
  }> | null;
}

/** 拖放条目是不是文件夹；读条目出错的当文件。 */
function isFolderEntry(
  item: { readonly webkitGetAsEntry?: () => { readonly isDirectory: boolean } | null } | undefined,
): boolean {
  try {
    return item?.webkitGetAsEntry?.()?.isDirectory === true;
  } catch {
    return false;
  }
}

/** 剪贴板里的纯文字；读不出来当没有。 */
function plainTextOf(
  data: { readonly getData?: (format: string) => string } | null | undefined,
): string {
  try {
    return data?.getData?.('text/plain') ?? '';
  } catch {
    return '';
  }
}

/** 从拖放或粘贴那一包里取出文件和文件夹；条目和文件按顺序一一对应，认不出的当文件。 */
export function transferItems(data: TransferLike | null | undefined): readonly PickedItem[] {
  if (data === null || data === undefined) return [];
  const entries = Array.from(data.items ?? []).filter((item) => item.kind === 'file');
  return Array.from(data.files ?? []).map((file, index) => {
    return { file, folder: isFolderEntry(entries[index]) };
  });
}

/** 文件夹的路径末尾补一个分隔符（照路径里用的那种斜杠）；空路径原样回空。 */
export function folderPath(path: string): string {
  if (path === '' || /[\\/]$/u.test(path)) return path;
  return path + (path.includes('/') && !path.includes('\\') ? '/' : '\\');
}

/** 选的、拖进来、粘贴进来的一批记成芯片：名字、本机位置、大小；文件夹不带大小。位置拿不到的芯片标红，发之前要移除。 */
export function attachmentsOf(
  items: readonly PickedItem[],
  pathOf: (file: File) => string = pathForFile,
): readonly Attachment[] {
  return items.map(({ file, folder }) => {
    const path = pathOf(file);
    return folder
      ? { name: file.name, path: folderPath(path) }
      : { name: file.name, path, size: file.size };
  });
}

/** 文件夹的路径交给芯片：名字取最后一段，路径末尾补分隔符。 */
export function folderAttachment(path: string): Attachment {
  const trimmed = path.replace(/[\\/]+$/u, '');
  // 附件行用冒号分名字和路径：整个盘符（D:）当名字时去掉冒号。
  const name = (trimmed.split(/[\\/]/u).pop() ?? '').replace(/:/gu, '');
  return { name: name === '' ? '文件夹' : name, path: folderPath(trimmed) };
}

const IMAGE_FILE = /\.(?:png|jpe?g|gif|webp|bmp|svg|ico|avif|heic|tiff?)$/iu;

export type AttachmentKind = 'folder' | 'image' | 'file';

/** 芯片画什么图标：路径末尾带分隔符的是文件夹，图片后缀的是图片，别的都是文件。 */
export function attachmentKind(item: Attachment): AttachmentKind {
  if (/[\\/]$/u.test(item.path)) return 'folder';
  return IMAGE_FILE.test(item.name) || IMAGE_FILE.test(item.path) ? 'image' : 'file';
}

/** 粘贴那一下：要挂上的附件，和要不要拦下浏览器自己的粘贴（拦了框里就不再进字）。 */
export interface PasteResult {
  readonly attachments: readonly Attachment[];
  readonly handled: boolean;
}

/**
 * 输入框里按 Ctrl+V：剪贴板里有文件（资源管理器里复制的文件、文件夹、图片文件）就按本机位置挂上，不复制；
 * 截图这类没存在电脑上的图也挂成芯片，没有位置标红，说清要先存成文件。
 * 从文档里复制的一段字常常还捎着一张同样内容的图：有字又只有没位置的图时，照常贴字、不挂图。
 * 剪贴板里没有文件就不管，浏览器照常把字贴进框里。
 */
export function pastedAttachments(
  data: (TransferLike & { readonly getData?: (format: string) => string }) | null | undefined,
  pathOf: (file: File) => string = pathForFile,
): PasteResult {
  const picked = attachmentsOf(transferItems(data), pathOf);
  if (picked.length === 0) return { attachments: [], handled: false };
  const located = picked.some((item) => item.path !== '');
  const typed = plainTextOf(data);
  if (!located && typed.trim() !== '') return { attachments: [], handled: false };
  return { attachments: picked, handled: true };
}
