import { HostCommandUnavailableError, type PluginHost } from '@host';

interface DecisionPayload {
  readonly decisionId: string;
  readonly optionId: string;
}

type DecisionSender = (op: 'resolveDecision', payload: Record<string, unknown>) => Promise<unknown>;

/** task-board 自己的提交：只挑两个业务字段，op 写死，不接受调用方覆盖。 */
export async function submitDecision(
  payload: DecisionPayload,
  send: DecisionSender,
): Promise<void> {
  await send('resolveDecision', {
    decisionId: payload.decisionId,
    optionId: payload.optionId,
  });
}

/** 测试钩子由宿主在测试模式经插件接口递进；线上命令走本插件声明过的能力。 */
export async function resolveTaskBoardDecision(
  payload: DecisionPayload,
  host: PluginHost,
): Promise<void> {
  const body = { decisionId: payload.decisionId, optionId: payload.optionId };
  try {
    await host.testing.command('resolveDecision', body);
    return;
  } catch (failure: unknown) {
    if (!(failure instanceof HostCommandUnavailableError)) throw failure;
  }
  try {
    await submitDecision(body, host.dispatch.command);
  } catch (failure: unknown) {
    if (failure instanceof HostCommandUnavailableError) {
      throw new Error('「派活」插件关着，先到设置页的插件列表里打开它', { cause: failure });
    }
    throw failure;
  }
}
