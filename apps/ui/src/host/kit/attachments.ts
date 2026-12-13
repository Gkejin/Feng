/**
 * 附件跟着这句话走，不上传：正文后面空一行，每个附件一行「[附件:名字:完整路径]」，成员照路径去读；
 * 时间线上再拆出来画成芯片。Windows 文件名里没有冒号，路径里的盘符冒号不影响拆。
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
