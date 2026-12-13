/** 远程 Git 同步模块的声明，只供单测和插件入口动态引用。 */

export interface RemoteUrlVerdict {
  readonly ok: boolean;
  readonly code: '' | 'empty' | 'format' | 'scheme' | 'credentials';
  readonly url: string;
  readonly error: string;
  readonly hint: string;
}

export interface RemoteSyncStep {
  readonly id: 'url' | 'workspace' | 'fetch' | 'write' | 'commit' | 'push';
  readonly label: string;
  readonly status: 'ok' | 'skipped' | 'failed';
  readonly message: string;
  readonly hint?: string;
}

export interface RemoteSyncResult {
  readonly status: 'disabled' | 'synced' | 'up-to-date' | 'error';
  readonly remote: string;
  readonly directory: string;
  readonly steps: readonly RemoteSyncStep[];
  readonly commit?: string;
  readonly error?: string;
  readonly hint?: string;
  readonly at: number;
}

export interface RemoteExecResult {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
}

export interface RemoteExecOptions {
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly timeoutMs?: number;
}

export interface RemoteDeps {
  readonly exec?: {
    run(
      command: string,
      args: readonly string[],
      options?: RemoteExecOptions,
    ): Promise<RemoteExecResult>;
  };
  readonly fs?: {
    mkdir(path: string, options?: { readonly recursive?: boolean }): Promise<void>;
    exists(path: string): Promise<boolean>;
    list(path: string): Promise<string[]>;
    writeTextAtomic(path: string, text: string): Promise<void>;
  };
  readonly redact?: (text: string) => string;
}

export interface RemoteSyncOptions {
  readonly url: string;
  readonly directory: string;
  readonly content: string;
  readonly message?: string;
  readonly now?: number;
  readonly timeoutMs?: number;
}

export const REMOTE_FILE_NAME: string;
export const REMOTE_WORKDIR_NAME: string;

export function parseRemoteUrl(raw: unknown): RemoteUrlVerdict;
export function hintForGitFailure(text: unknown): string;
export function remoteProblem(message: string, hint: string, at?: number): RemoteSyncResult;
export function syncMemoryToRemote(
  deps: RemoteDeps,
  options?: Partial<RemoteSyncOptions>,
): Promise<RemoteSyncResult>;
