/** M11 记忆插件服务端 apply 的最小声明，只供单测动态 import 使用；新命令含 fileHistory / fileVersion / restoreFileVersion，撤回记录另有 kind: 'file' 的文件条目。compose 服务带 sessionId 时按派活成员会话只取「所有会话」「边界」两节。 */
export interface MemoryPluginContext {
  readonly [service: string]: unknown;
  /**
   * 'memory:rules'（MEMORY_RULES_READER_SERVICE）读规则：旧实现给正文字符串，
   * 新实现给 { text, problem, path }（path 是实际读到的文件绝对路径，读不到就不带）；
   * 插件两种都认，problem 非空时首条里写明原因，老字符串没有 path 时清单里留空串。
   */
  readonly fs?: (scope?: {
    readonly allow?: readonly string[];
    readonly readonlyAllow?: readonly string[];
  }) => unknown;
  emit(type: string, payload: Record<string, unknown>): void;
  on(type: string, listener: (payload: Record<string, unknown>) => void): () => void;
  effect(register: () => () => void, label: string): () => void;
}

/** 基座下发的受控能力；远程 Git 同步只用 exec.run 与 dataDir，缺了要报错不能假装成功。 */
export interface MemoryPluginResources {
  readonly dataDir?: string;
  readonly exec?: {
    run(
      command: string,
      args: readonly string[],
      options?: {
        readonly cwd?: string;
        readonly env?: Readonly<Record<string, string>>;
        readonly timeoutMs?: number;
      },
    ): Promise<{
      readonly code: number | null;
      readonly stdout: string;
      readonly stderr: string;
      readonly timedOut: boolean;
    }>;
  };
  readonly timer?: {
    setInterval(callback: () => void, ms: number): { dispose(): void };
    setTimeout(callback: () => void, ms: number): { dispose(): void };
  };
  provide?(name: string, value: unknown): { dispose?: () => void | Promise<void> };
}

export default function apply(
  ctx: MemoryPluginContext,
  resources?: MemoryPluginResources,
): Promise<void | (() => Promise<void>)>;
