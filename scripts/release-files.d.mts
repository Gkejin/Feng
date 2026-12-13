import type { PortableUpdateFile, ReleaseManifest } from '@feng/contracts';

/** 完整包里套的那一层文件夹，用户解压后看到的名字。 */
export const FULL_PACKAGE_DIR: string;
export const PROGRAM_DIR: string;
export const MAIN_EXE: string;
export const BUNDLED_LAUNCHER: string;
export const KEEP_HISTORY: number;

export function listProgramFiles(dir: string): Promise<PortableUpdateFile[]>;

export function writeRelease(options: {
  readonly programDir: string;
  readonly publishDir: string;
  readonly info: { readonly version: string; readonly builtAt: string; readonly commit: string };
  readonly notes: string;
  readonly keep?: number;
}): Promise<ReleaseManifest>;
