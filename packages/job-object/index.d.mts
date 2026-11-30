export interface JobWriteStream {
  write(text: string): boolean;
  end(): void;
  on(event: 'error', listener: (error: Error) => void): unknown;
}

export interface JobReadStream {
  setEncoding(encoding: 'utf8'): void;
  on(event: 'data', listener: (chunk: string) => void): unknown;
  on(event: 'error' | 'close', listener: () => void): unknown;
}

export interface JobProcessHandle {
  readonly pid: number | null;
  readonly jobId: string;
  readonly stdin: JobWriteStream | null;
  readonly stdout: JobReadStream | null;
  readonly stderr: JobReadStream | null;
  killParent(): void;
  isAlive(): Promise<boolean>;
  dispose(): Promise<void>;
}

export interface JobSpawnOptions {
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string>>;
}

export function isProcessAlive(pid: number): Promise<boolean>;
export function spawnInJob(
  command: string,
  args?: readonly string[],
  options?: JobSpawnOptions,
): Promise<JobProcessHandle>;
