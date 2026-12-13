export interface ZipInputFile {
  /** 包里的路径，用 / 分隔。 */
  readonly name: string;
  /** 磁盘上的文件。 */
  readonly path: string;
}

export function writeZip(
  out: string,
  files: readonly ZipInputFile[],
  options?: { readonly time?: Date; readonly level?: number },
): Promise<{ readonly out: string; readonly entries: number; readonly bytes: number }>;
