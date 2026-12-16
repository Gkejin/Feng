/**
 * 右栏「文件」「审阅」向项目插件要东西：经 projectsCommand 发命令，回执走 projects/files 事件，按 requestId 认领。
 * 项目插件只认会话绑的工作区，界面只交对话号、第几个工作区和相对路径，不交本机路径。
 */
import {
  parseWorkspaceFilesReply,
  WORKSPACE_FILES_UNKNOWN_TEXT,
  type WorkspaceFilesOp,
  type WorkspaceFilesReply,
} from '@feng/contracts';

/** 等回执最多多久：git 那头自己 20 秒就收手，这里多留一点。 */
export const WORKSPACE_FILES_TIMEOUT_MS = 25_000;

/** 发不出去、等不到时界面说的话。 */
export const WORKSPACE_FILES_UNREACHABLE = '项目插件没回音：到设置「插件」里看它开着没，再点重试';

let sequence = 0;

/** 每次请求一个新编号：同一个面板连点几下，只认最后一次的回执。 */
export function nextRequestId(): string {
  sequence += 1;
  return `wsf-${String(Date.now())}-${String(sequence)}`;
}

/**
 * 发一条命令，等到它的回执再交回；解析交给调用方（契约里的 workspaceListOf 这类）。
 * 浏览器预览里没有 fengApp，直接回失败，不挂着转圈。
 */
export function requestWorkspaceFiles<T>(
  op: WorkspaceFilesOp,
  fields: Readonly<Record<string, unknown>>,
  parse: (value: Record<string, unknown>) => T,
  timeoutMs = WORKSPACE_FILES_TIMEOUT_MS,
): Promise<WorkspaceFilesReply<T>> {
  const api = typeof window === 'undefined' ? undefined : window.fengApp;
  if (api?.projectsCommand === undefined || api.onPluginEvent === undefined) {
    return Promise.resolve({ ok: false, code: '', error: WORKSPACE_FILES_UNREACHABLE });
  }
  const requestId = nextRequestId();
  return new Promise((resolve) => {
    let settled = false;
    const finish = (reply: WorkspaceFilesReply<T>): void => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      off();
      resolve(reply);
    };
    const off = api.onPluginEvent((event) => {
      const reply = parseWorkspaceFilesReply(event, requestId);
      if (reply === null) return;
      finish(reply.ok ? { ok: true, value: parse(reply.value) } : reply);
    });
    const timer = window.setTimeout(
      () => finish({ ok: false, code: '', error: WORKSPACE_FILES_UNKNOWN_TEXT }),
      timeoutMs,
    );
    void api.projectsCommand({ ...fields, op, requestId }).catch(() => {
      finish({ ok: false, code: '', error: WORKSPACE_FILES_UNREACHABLE });
    });
  });
}
