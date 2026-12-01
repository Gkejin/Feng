/**
 * 界面插件能用的宿主接口：插件只 import 'react' 和 '@host'。
 * 这里按插件实际 import 逐项导出；新增能力先确认有插件使用，不整包 re-export。
 */
import { asDict, text } from './kit/read';
export { definePlugin, serviceRef, type Badge, type Disposer, type PluginHost } from './define';
export type { SlotProps } from './contracts/slots';
export { isUserItem, type TimelineItem, type WorkBlock } from './contracts/timeline';
export {
  currentSessionId,
  EMPTY_TIMELINE,
  EMPTY_WORKSPACE,
  EMPTY_WORKSPACE_STORE,
  draftKeyOf,
  EMPTY_DRAFT,
  runningInGroup,
  shownSessionId,
  useMemberLook,
  WORKSPACE,
  type ComposerDraft,
  type GroupView,
  type MemberLook,
  type MemberOption,
  type MemberPause,
  type MemberPauseNotice,
  type MessageMatch,
  type QueuedMessage,
  type SessionView,
  type TimelineState,
  type WorkspaceData,
  type WorkspaceService,
} from './contracts/workspace';
export {
  allPlans,
  APPROVAL_KEYS,
  APPROVALS,
  cardFor,
  decidedCards,
  EMPTY_APPROVALS,
  EMPTY_APPROVALS_STORE,
  latestPlanFor,
  pendingCards,
  pendingPlans,
  planFor,
  type ApprovalCard,
  type ApprovalData,
  type ApprovalStatus,
  type PlanCardData,
  type QuestionField,
} from './contracts/approvals';
export {
  ACTIVITY_JUMP,
  requestOpenInbox,
  startActivity,
  type ActivityItem,
} from './contracts/activity';
export { RENDER_RUN_SEND, type RenderRunSend } from './contracts/render-run';
export {
  HEALTH,
  type HealthCheckItem,
  type HealthLevel,
  type HealthPhase,
  type HealthProgressView,
  type HealthReportView,
  type HealthRowView,
  type HealthService,
  type HealthStatusText,
  type HealthUiState,
} from './contracts/health';
export {
  CHAT_COMPOSER,
  EMPTY_CHAT_COMPOSER,
  type ChatComposerData,
  type ChatComposerDraft,
  type ChatComposerService,
} from './contracts/chat-composer';
export {
  EMPTY_TEMPLATES,
  TEMPLATES,
  type PromptTemplate,
  type TemplatesData,
  type TemplatesService,
} from './contracts/templates';
export { NoticeBar, type NoticeBarProps } from '../components/status/NoticeBar';
export {
  ErrorNextSteps,
  NO_BUTLER_HINT,
  type ErrorNextStepHandlers,
} from '../components/status/ErrorNextSteps';
export { HealthCard } from '../components/health/HealthCard';
export { HealthSettingsSection, HealthStatus } from '../components/health/HealthStatus';
export { useHealthCard } from '../components/health/useHealth';
export {
  acceptProgress,
  acceptReport,
  beginCheck,
  createHealthStore,
  failCheck,
  onlyNotInstalled,
  summaryLine,
} from '../components/health/store';
export { HostCommandUnavailableError } from './contracts/dispatch';
export { asDict, count, list, text, type Dict } from './kit/read';
export { createStore, useStore, type StoreApi } from './kit/store';
export {
  baseName,
  clock,
  dayLabel,
  elapsed,
  memberDisplayName,
  messageOf,
  sealText,
  senderNameParts,
  shortName,
  shortPath,
} from './kit/format';
export { Icon, TOOL_ICONS } from './kit/icons';
export { Markdown } from './kit/Markdown';
export { RevealContext, useDisclosure } from './kit/reveal';
export { openPreview, previewKindOf } from '../components/preview/store';
export { useNow } from './kit/now';
export {
  Slot,
  useFocusTarget,
  useHost,
  usePortableState,
  useRequiredService,
  useService,
} from './react';
export { Dialog, Popover } from '../components/preview/overlay';
export { PathLink } from './kit/path-link';
export {
  fileSizeText,
  pathForFile,
  splitAttachments,
  withAttachments,
  type Attachment,
} from './kit/attachments';
export { useVirtualizer } from '@tanstack/react-virtual';

/** 受控文件动作：插件只给来源名和文件标识，壳按来源校验过才打开、定位或复制位置。 */
export type ControlledFileAction = 'open' | 'reveal' | 'copyPath';

export function controlledFileCommand(
  source: string,
  id: string,
  action: ControlledFileAction,
): Promise<{ readonly ok: boolean; readonly reason?: string }> {
  const api = window as unknown as {
    fengApp: {
      controlledFileCommand(payload: {
        source: string;
        id: string;
        action: ControlledFileAction;
      }): Promise<{ ok: boolean; reason?: string }>;
    };
  };
  return api.fengApp.controlledFileCommand({ source, id, action });
}

export type TaskHandoffResult =
  | {
      readonly ok: true;
      readonly folder: string;
      readonly copied: number;
      readonly missing: readonly string[];
    }
  | { readonly ok: false; readonly canceled?: true; readonly reason: string };

/** 单件任务资料包：插件只给任务编号，壳弹出选文件夹、导完打开那个文件夹。 */
export function exportTaskHandoff(taskId: string): Promise<TaskHandoffResult> {
  const api = window as unknown as {
    fengApp: { taskHandoffExport(payload: { taskId: string }): Promise<TaskHandoffResult> };
  };
  return api.fengApp.taskHandoffExport({ taskId });
}

export type SessionExportResult =
  | { readonly ok: true; readonly path: string }
  | { readonly ok: false; readonly canceled?: true; readonly reason: string };

interface GroupsExportBridge {
  groupsCommand(payload: Record<string, unknown>): Promise<unknown>;
  onPluginEvent(callback: (event: Record<string, unknown>) => void): () => void;
}

const GROUPS_EXPORT_WAIT_MS = 30000;

function exportResultOf(
  event: Record<string, unknown>,
  requestId: string,
): SessionExportResult | null {
  if (event['type'] !== 'groups/state' || event['pluginId'] !== 'groups') return null;
  const state = asDict(event['state']);
  const reply = asDict(state['exportFile']);
  if (reply['requestId'] !== requestId) return null;
  if (reply['ok'] !== true) {
    return { ok: false, reason: text(reply['error'], '群服务没交回导出结果，再导一次试试') };
  }
  const result = asDict(reply['result']);
  const path = text(result['path']);
  if (result['canceled'] === true || path === '') {
    return { ok: false, canceled: true, reason: '没选存到哪' };
  }
  return { ok: true, path };
}

export function exportSession(sessionId: string): Promise<SessionExportResult> {
  const api = window as unknown as { fengApp: GroupsExportBridge };
  const requestId = `export-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  return new Promise((resolve) => {
    let off: (() => void) | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const finish = (result: SessionExportResult): void => {
      if (timer !== null) clearTimeout(timer);
      off?.();
      resolve(result);
    };
    off = api.fengApp.onPluginEvent((event) => {
      const result = exportResultOf(event, requestId);
      if (result !== null) finish(result);
    });
    timer = setTimeout(() => {
      finish({ ok: false, reason: '群服务没回话，再导一次试试' });
    }, GROUPS_EXPORT_WAIT_MS);
    api.fengApp
      .groupsCommand({ op: 'exportToFile', sessionId, requestId })
      .catch((error: unknown) =>
        finish({ ok: false, reason: error instanceof Error ? error.message : String(error) }),
      );
  });
}
