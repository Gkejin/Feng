/** render-run 给对话插件用的窄服务：还原。排队等发归群服务，附件跟着正文走，路径由宿主直接开。 */
import { serviceRef } from '../define';

/** 「回到这句之前」问的是哪句话：对话编号、这句发给的成员、消息编号和这句的时间。 */
export interface RestoreTarget {
  readonly sessionId: string;
  readonly memberId: string;
  readonly messageId: string;
  readonly at: number;
}

export interface RenderRunSend {
  /** 按方式还原：code 只退文件，conversation 只收起对话，both 两样都做。 */
  readonly restore: (target: RestoreTarget, mode: string) => Promise<void>;
  /** 菜单打开时先问这句能不能退文件，结果回到执行条状态的 restoreOptions 里。 */
  readonly restoreOptions: (target: RestoreTarget) => Promise<void>;
}

export const RENDER_RUN_SEND = serviceRef<RenderRunSend>('render-run.send');
