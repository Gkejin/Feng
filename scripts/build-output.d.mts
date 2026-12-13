export function unpackedDirOf(root: string): string;

export interface BuildLock {
  readonly pid: number;
  readonly token: string;
  readonly createdAt: string;
  release(): Promise<void>;
}

export function acquireBuildLock(root: string): Promise<BuildLock>;
