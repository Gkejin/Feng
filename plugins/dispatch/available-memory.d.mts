/** 系统真实可用内存读数（字节）：Windows GlobalMemoryStatusEx、Linux MemAvailable，读不到退回 os.freemem。 */
export declare function availableMemoryBytes(options?: {
  readonly platform?: string;
  readonly runPowerShell?: (command: string) => string;
  readonly readFile?: (path: string, encoding: 'utf8') => string;
  readonly fallback?: () => number;
  readonly now?: () => number;
}): number;
export declare function clearAvailableMemoryCache(): void;
