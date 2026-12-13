/** 公开前门禁：查真实用户名、像真密钥的写法、未跟踪又没忽略的文件，再跑许可证和泄漏检查。 */
export function runPublicGate(deps?: {
  readonly cwd?: string;
  readonly username?: string;
  readonly runScript?: (
    cwd: string,
    command: { readonly script: string; readonly args: readonly string[] },
  ) => unknown;
  readonly log?: (line: string) => void;
}): number;
