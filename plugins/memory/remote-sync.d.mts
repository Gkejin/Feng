/** 数据仓库远程同步模块的声明，只供单测和插件入口动态引用。仓库根在「数据」这一层。 */

export interface RemoteUrlVerdict {
  readonly ok: boolean;
  readonly code: '' | 'empty' | 'format' | 'scheme' | 'credentials';
  readonly url: string;
  readonly error: string;
  readonly hint: string;
}

export interface RemoteSyncStep {
  readonly id: 'url' | 'workspace' | 'write' | 'commit' | 'fetch' | 'push';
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
    readText(path: string): Promise<string>;
    size(path: string): Promise<number>;
    rename(from: string, to: string): Promise<void>;
    writeTextAtomic(path: string, text: string): Promise<void>;
  };
  readonly redact?: (text: string) => string;
  /** 返回命中的密钥片段；有命中就不提交那份文件。 */
  readonly findSecrets?: (text: string) => readonly unknown[];
  /** 提交前把 settings.db 的 WAL 日志并回库文件。 */
  readonly checkpoint?: () => { readonly ok: boolean; readonly busy: boolean } | undefined;
}

export interface RemoteSyncOptions {
  readonly url: string;
  /** 「数据」文件夹的完整路径：仓库根。 */
  readonly dataRoot: string;
  readonly message?: string;
  readonly now?: number;
  readonly timeoutMs?: number;
}

export function parseRemoteUrl(raw: unknown): RemoteUrlVerdict;
export function hintForGitFailure(text: unknown): string;
export function remoteProblem(message: string, hint: string, at?: number): RemoteSyncResult;
export function syncMemoryToRemote(
  deps: RemoteDeps,
  options?: Partial<RemoteSyncOptions>,
): Promise<RemoteSyncResult>;
