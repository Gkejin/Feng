export interface WorktreesExecResult {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut?: boolean;
}

export interface WorktreesExec {
  run(
    command: string,
    args: readonly string[],
    options?: { readonly cwd?: string; readonly timeoutMs?: number },
  ): Promise<WorktreesExecResult>;
}

export interface WorktreesPluginResources {
  readonly dataDir: string;
  readonly exec?: WorktreesExec;
  readonly file: {
    open(path: string): Promise<{
      write(text: string): Promise<void>;
      dispose(): void;
    }>;
  };
}

export default function apply(
  ctx: Record<string, unknown>,
  resources: WorktreesPluginResources,
): Promise<void>;
