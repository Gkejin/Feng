/**
 * 宿主给插件的派活命令通道：只负责转发和保留宿主侧白名单校验，
 * 不认 task-board 的测试钩子、不拼业务命令、不写插件文案。
 */
export class HostCommandUnavailableError extends Error {
  constructor() {
    super('宿主命令通道不可用');
    this.name = 'HostCommandUnavailableError';
  }
}

/** op 单独传，payload 里的同名字段永远盖不掉它。 */
export async function dispatchCommand(
  op: string,
  payload: Record<string, unknown>,
): Promise<unknown> {
  if (typeof window === 'undefined') {
    throw new HostCommandUnavailableError();
  }
  const api = window as unknown as {
    fengApp?: {
      dispatchCommand?: (body: Record<string, unknown>) => Promise<unknown>;
    };
  };
  const command = api.fengApp?.dispatchCommand;
  if (command === undefined) {
    throw new HostCommandUnavailableError();
  }
  return command({ ...payload, op });
}
