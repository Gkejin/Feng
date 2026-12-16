/**
 * 右栏「文件」「审阅」共用：中栏正在看的那段对话绑了哪些工作区，以及把文件、几行原文送进它的输入框。
 * 工作区只认会话上登记的（SessionView.workspaces，G2），临时新对话没有对话号，项目插件也认不出，先不画。
 */
import { useMemo } from 'react';
import { joinWorkspacePath } from '@feng/contracts';
import {
  CHAT_COMPOSER,
  EMPTY_WORKSPACE_STORE,
  useService,
  useStore,
  WORKSPACE,
  type ChatComposerService,
  type WorkspaceData,
} from '@host';
import { folderName, type TreeRoot } from './file-tree';
import { useShownConversation } from './shown-conversation';

const NO_WORKSPACES: readonly string[] = [];

/** 这段对话绑的工作区；找不到这段对话或没绑时是空的。 */
export function sessionWorkspaces(data: WorkspaceData, sessionId: string): readonly string[] {
  if (sessionId === '') return NO_WORKSPACES;
  const session = data.sessions.find((item) => item.id === sessionId);
  return session?.workspaces ?? NO_WORKSPACES;
}

/** 工作区换成树根：序号就是会话上的顺序，项目插件按这个序号认。 */
export function workspaceRoots(workspaces: readonly string[]): TreeRoot[] {
  return workspaces.map((path, index) => ({ index, name: folderName(path), path }));
}

export interface ShownWorkspaces {
  readonly sessionId: string;
  readonly roots: readonly TreeRoot[];
  /** 工作区清单连成一串，界面据此判断换没换（换了就从头读）。 */
  readonly signature: string;
}

export function useShownWorkspaces(): ShownWorkspaces {
  const sessionId = useShownConversation();
  const workspace = useService(WORKSPACE);
  const workspaces = useStore(workspace?.store ?? EMPTY_WORKSPACE_STORE, (data) =>
    sessionWorkspaces(data, sessionId),
  );
  const signature = workspaces.join('\n');
  // 按清单内容判断换没换，不按数组身份：群状态每推一次都是新数组。
  const roots = useMemo(
    () => workspaceRoots(signature === '' ? [] : signature.split('\n')),
    [signature],
  );
  return { sessionId, roots, signature };
}

/** 一个位置的完整路径；文件夹末尾带分隔符，输入框据此画文件夹图标（见 kit/attachments.ts）。 */
export function attachmentPath(root: TreeRoot, relative: string, folder: boolean): string {
  const full = joinWorkspacePath(root.path, relative);
  if (!folder) return full;
  const separator = full.includes('\\') ? '\\' : '/';
  return full.endsWith(separator) ? full : `${full}${separator}`;
}

/** 聊天插件关着、或版本老没有这项时说的话。 */
export const COMPOSER_MISSING = '没送进输入框：聊天插件没开，到设置「插件」里打开它再试';

/** 把一个文件或文件夹挂进这段对话的输入框；成功回空串，不成回给人看的话。 */
export function addPathToSession(
  composer: ChatComposerService | undefined,
  sessionId: string,
  root: TreeRoot,
  relative: string,
  folder: boolean,
): string {
  const add = composer?.addAttachments;
  if (add === undefined) return COMPOSER_MISSING;
  const name = relative === '' ? root.name : folderName(relative);
  return add(sessionId, [{ name, path: attachmentPath(root, relative, folder) }])
    ? ''
    : COMPOSER_MISSING;
}

/** 把几行原文挂成引用：add 是「添加到会话」，reply 是「加评论」（光标进框接着写评论）。 */
export function addQuoteToSession(
  composer: ChatComposerService | undefined,
  sessionId: string,
  kind: 'add' | 'reply',
  quote: { from: string; text: string },
): string {
  const add = composer?.addQuote;
  if (add === undefined) return COMPOSER_MISSING;
  return add(sessionId, { kind, ...quote }) ? '' : COMPOSER_MISSING;
}

export function useComposer(): ChatComposerService | undefined {
  return useService(CHAT_COMPOSER);
}
