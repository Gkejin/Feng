/** render-run 给对话插件用的窄服务：还原。排队等发归群服务，附件跟着正文走，路径由宿主直接开。 */
import { serviceRef } from '../define';

export interface RenderRunSend {
  readonly restore: (id: string, mode: string) => Promise<void>;
}

export const RENDER_RUN_SEND = serviceRef<RenderRunSend>('render-run.send');
