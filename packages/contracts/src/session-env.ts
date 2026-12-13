/** 右侧面板「环境」组的数据源：acp-driver 在会话环境变化时发一次。 */
export const SESSION_ENV_EVENT = 'session/env';

export interface SessionEnv {
  readonly sessionId: string;
  readonly memberId: string;
  readonly cwd: string;
  /** 当前模型 id；成员没上报时为空串。 */
  readonly model: string;
  /** 当前权限模式；成员没上报时为空串。 */
  readonly permissionMode: string;
  /** epoch 毫秒。 */
  readonly at: number;
}
