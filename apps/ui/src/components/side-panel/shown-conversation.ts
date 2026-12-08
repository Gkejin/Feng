/**
 * 右栏「对话概览」看哪段对话：跟着中栏正在看的那段走，切到别的对话马上换；
 * 临时新对话还没发第一句、没有对话号，是空串，三块都按空的显示。
 */
import { EMPTY_WORKSPACE_STORE, shownSessionId, useService, useStore, WORKSPACE } from '@host';

export function useShownConversation(): string {
  const workspace = useService(WORKSPACE);
  return useStore(workspace?.store ?? EMPTY_WORKSPACE_STORE, shownSessionId);
}
