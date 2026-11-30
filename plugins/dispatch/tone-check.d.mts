export interface ToneCheckResult {
  readonly ok: boolean;
  readonly skipped: boolean;
  readonly problems: readonly string[];
  readonly reason: string;
}

/** 从基座注入的受控能力：ctx.fs(scope) 与 resources.exec，插件不直接吃 node:fs / node:child_process。 */
export interface ToneCheckDeps {
  readonly fs: {
    mkdir(path: string): Promise<void>;
    writeText(path: string, text: string): Promise<void>;
    remove(path: string): Promise<void>;
  };
  readonly exec: {
    run(
      command: string,
      args: readonly string[],
      options?: unknown,
    ): Promise<{
      code: number | null;
      stdout: string;
      stderr: string;
      timedOut: boolean;
    }>;
  };
}

export interface ToneCheckOptions {
  readonly scriptPath?: string;
  readonly checker?: (text: string) => unknown | Promise<unknown>;
  readonly runner?: unknown;
  readonly deps?: ToneCheckDeps;
}

export declare function configuredScriptPath(options?: ToneCheckOptions): string;
export declare function runScriptCheck(
  scriptPath: string,
  text: string,
  deps?: ToneCheckDeps,
): Promise<ToneCheckResult>;
export declare function checkToneCard(
  text: string,
  options?: ToneCheckOptions,
): Promise<ToneCheckResult>;
