/** A1 检查点：每轮提示前留一份可回退的代码与对话快照。 */

export type CheckpointMode = 'code' | 'conversation' | 'both';

export interface ConversationTurn {
  readonly role: 'user' | 'agent';
  readonly text: string;
}

export interface CheckpointState {
  readonly sessionId: string;
  readonly round: number;
  readonly code: string;
  readonly conversation: readonly ConversationTurn[];
}

export interface CheckpointRecord {
  readonly id: string;
  readonly createdAt: string;
  readonly mode: CheckpointMode;
  readonly state: CheckpointState;
}

let counter = 0;

export function createCheckpoint(
  state: CheckpointState,
  mode: CheckpointMode = 'both',
  id?: string,
): CheckpointRecord {
  counter += 1;
  return {
    id: id ?? `cp-${counter}`,
    createdAt: new Date().toISOString(),
    mode,
    state: {
      sessionId: state.sessionId,
      round: state.round,
      code: state.code,
      conversation: state.conversation.map((turn) => ({ ...turn })),
    },
  };
}

export function applyCheckpoint(
  checkpoint: CheckpointRecord,
  current: CheckpointState,
  requestedMode: CheckpointMode = checkpoint.mode,
): CheckpointState {
  const restoreCode = requestedMode === 'code' || requestedMode === 'both';
  const restoreConversation = requestedMode === 'conversation' || requestedMode === 'both';
  return {
    sessionId: current.sessionId,
    // 轮次是每一轮的编号，只往前数：还原对话也不回退，免得新一轮跟收起的旧轮撞号
    round: current.round,
    code: restoreCode ? checkpoint.state.code : current.code,
    conversation: restoreConversation
      ? checkpoint.state.conversation.map((turn) => ({ ...turn }))
      : current.conversation.map((turn) => ({ ...turn })),
  };
}
