/** 交给出发布的环境：照抄传进来的，去掉风自己的那些。 */
export function releaseEnv(env: Record<string, string | undefined>): Record<string, string>;
/** 出发布的命令：Windows 上经 cmd 起 npx。 */
export function releaseCommand(
  platform?: string,
  comspec?: string,
): { command: string; args: string[]; verbatim: boolean };
