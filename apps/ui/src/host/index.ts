/**
 * 界面插件能用的宿主接口：插件只 import 'react' 和 '@host'。
 * 这里按插件实际 import 逐项导出；新增能力先确认有插件使用，不整包 re-export。
 */
import {
  parseDispatchRulesStateEvent,
  type DispatchNoticeEvent,
  type DispatchStateView,
  type MemoryHomeChoice,
  type MemoryHomeChoiceResult,
  type MemoryHomeState,
} from '@feng/contracts';
import { asDict, list, text } from './kit/read';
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
  EMPTY_PENDING_SCOPE,
  type ComposerDraft,
  type GroupView,
  type MemberLook,
  type MemberOption,
  type MemberPause,
  type MemberPauseNotice,
  type MessageMatch,
  type QueuedMessage,
  type SessionView,
  type SessionGoalView,
  type PendingSessionScope,
  type TimelineState,
  type WorkspaceData,
  type WorkspaceService,
} from './contracts/workspace';
export {
  allPlans,
  APPROVAL_KEYS,
  APPROVALS,
  AWAITING_INPUT_LABEL,
  cardFor,
  decidedCards,
  EMPTY_APPROVALS,
  EMPTY_APPROVALS_STORE,
  latestPlanFor,
  pendingCards,
  pendingPlans,
  isQuestionCard,
  planFor,
  sessionsAwaitingInput,
  type ApprovalCard,
  type ApprovalData,
  type ApprovalStatus,
  type PlanCardData,
  type QuestionField,
} from './contracts/approvals';
export {
  ACTIVITY_JUMP,
  requestOpenInbox,
  setViewingSession,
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
  type ComposerQuote,
} from './contracts/chat-composer';
export {
  EMPTY_TEMPLATES,
  TEMPLATES,
  type PromptTemplate,
  type TemplatesData,
  type TemplatesService,
} from './contracts/templates';
export { NoticeBar, type NoticeBarProps } from '../components/status/NoticeBar';
export { NoticeFrame } from '../components/status/NoticeStack';
export {
  ErrorNextSteps,
  NO_BUTLER_HINT,
  type ErrorNextStepHandlers,
} from '../components/status/ErrorNextSteps';
export { HealthCard } from '../components/health/HealthCard';
export { HealthSettingsSection, HealthStatus } from '../components/health/HealthStatus';
export { PluginSettings, usePluginSettingPending } from './PluginSettings';
export { useHealthCard } from '../components/health/useHealth';
/** 记忆页右边打开风系统提示词的一段：读写走风成员插件，记忆插件只管放在哪。 */
export { FengPromptPane } from '../components/settings/FengRules';
export {
  acceptProgress,
  acceptReport,
  beginCheck,
  createHealthStore,
  failCheck,
  onlyNotInstalled,
  summaryLine,
} from '../components/health/store';
export { dispatchCommand, HostCommandUnavailableError } from './contracts/dispatch';
export { REGISTRY_MEMBERS, type RegistryMember } from '../components/settings/member-registry';
export { asDict, count, list, text, type Dict } from './kit/read';
export { createStore, useStore, type StoreApi } from './kit/store';
export {
  baseName,
  clock,
  dayLabel,
  elapsed,
  memberDisplayName,
  messageOf,
  nextRunLabel,
  resetText,
  sealText,
  senderNameParts,
  shortName,
  shortPath,
  whenText,
} from './kit/format';
export { Icon, TOOL_ICONS } from './kit/icons';
export { FoldLabel, FoldToggle, type FoldLabelProps, type FoldToggleProps } from './kit/Fold';
export { Keycaps, type KeycapsProps } from './kit/Keycaps';
export { MemberAvatar, type MemberAvatarProps } from './kit/MemberAvatar';
export { memberIcon } from './kit/member-icons';
export { listPhase, type ListPhase } from './kit/list-phase';
export { PageActions, PageFrame, PageHead } from './kit/PageFrame';
export { PAGE_OPENING_EVENT } from './runtime';
export { Markdown } from './kit/Markdown';
export { RevealContext, useDisclosure } from './kit/reveal';
export { openPreview, previewKindOf } from '../components/preview/store';
export { useNow } from './kit/now';
export { missingMembersOf, useMissingMembers, withoutMissing } from './kit/member-installed';
export {
  Slot,
  useFocusTarget,
  useHost,
  useHostConnected,
  usePortableState,
  useRequiredService,
  useService,
} from './react';
export { Dialog, Popover } from '../components/preview/overlay';
export { DialogCloseX } from '../components/DialogCloseX';
export { PathLink } from './kit/path-link';
export { foldUnchanged, lineDiff, type DiffBlock, type DiffLine } from './kit/line-diff';
export { revealLocalPath } from '../components/preview/store';
export {
  attachmentKind,
  attachmentsOf,
  fileSizeText,
  folderAttachment,
  pastedAttachments,
  pathForFile,
  splitAttachments,
  transferItems,
  withAttachments,
  type Attachment,
  type AttachmentKind,
} from './kit/attachments';
export { useVirtualizer } from '@tanstack/react-virtual';

/** 受控文件动作：插件只给来源名和文件标识，壳按来源校验过才打开、定位或复制位置。 */
export type ControlledFileAction = 'open' | 'reveal' | 'copyPath' | 'drag';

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

/** 派活状态的订阅：定时任务界面只关心下次几点跑，外壳原样转给它。 */
export function onDispatchState(listener: (state: DispatchStateView) => void): () => void {
  const api = window as unknown as {
    fengApp: { onDispatchState(callback: (state: DispatchStateView) => void): () => void };
  };
  return api.fengApp.onDispatchState(listener);
}

/** 派活读写的提示：定时任务界面据此显示一条警告。 */
export function onDispatchNotice(listener: (event: DispatchNoticeEvent) => void): () => void {
  const api = window as unknown as {
    fengApp: { onDispatchNotice(callback: (event: DispatchNoticeEvent) => void): () => void };
  };
  return api.fengApp.onDispatchNotice(listener);
}

/** 设置读写：插件只给要改的键，具体落在哪份设置文件由外壳定。 */
export function getSettings(): Promise<{
  readonly values: Readonly<Record<string, unknown>>;
}> {
  const api = window as unknown as {
    fengApp: { getSettings(): Promise<{ values: Readonly<Record<string, unknown>> }> };
  };
  return api.fengApp.getSettings();
}

export function patchSettings(values: Record<string, unknown>): Promise<unknown> {
  const api = window as unknown as {
    fengApp: { patchSettings(values: Record<string, unknown>): Promise<unknown> };
  };
  return api.fengApp.patchSettings(values);
}

/** 系统选文件夹窗口：选好回路径，取消回空串。 */
export function pickFolder(title: string): Promise<string> {
  const api = window as unknown as { fengApp: { pickFolder(title: string): Promise<string> } };
  return api.fengApp.pickFolder(title);
}

/** 第一次打开：记忆现在接在哪、还要不要选。 */
export function getMemoryHomeState(): Promise<MemoryHomeState> {
  const api = window as unknown as { fengApp: { getMemoryHomeState(): Promise<MemoryHomeState> } };
  return api.fengApp.getMemoryHomeState();
}

/** 第一次打开选记忆放哪：existing 选自己已有的文件夹，blank 在「我的」建一份空白的。 */
export function chooseMemoryHome(choice: MemoryHomeChoice): Promise<MemoryHomeChoiceResult> {
  const api = window as unknown as {
    fengApp: { chooseMemoryHome(choice: MemoryHomeChoice): Promise<MemoryHomeChoiceResult> };
  };
  return api.fengApp.chooseMemoryHome(choice);
}

/** 资料库自己的后端命令：图谱、图片搜索都走这一条。 */
export function knowledgeCommand(payload: Record<string, unknown>): Promise<unknown> {
  const api = window as unknown as {
    fengApp: { knowledgeCommand(payload: Record<string, unknown>): Promise<unknown> };
  };
  return api.fengApp.knowledgeCommand(payload);
}

export interface KnowledgePassage {
  readonly path: string;
  readonly title: string;
  readonly heading: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly text: string;
  readonly score: number;
  readonly matched: readonly string[];
}

export type KnowledgeSemanticStatus =
  | { readonly state: 'off' }
  | { readonly state: 'ready'; readonly total: number }
  | { readonly state: 'indexing'; readonly done: number; readonly total: number }
  | { readonly state: 'failed'; readonly reason: string };

export interface KnowledgePassagesResult {
  readonly passages: readonly KnowledgePassage[];
  readonly semantic: KnowledgeSemanticStatus;
}

export function knowledgePassagesCommand(payload: {
  readonly directory: string;
  readonly question: string;
  readonly limit?: number;
  readonly statusOnly?: boolean;
}): Promise<KnowledgePassagesResult> {
  const api = window as unknown as {
    fengApp: {
      knowledgePassagesCommand(payload: {
        readonly directory: string;
        readonly question: string;
        readonly limit?: number;
        readonly statusOnly?: boolean;
      }): Promise<KnowledgePassagesResult>;
    };
  };
  return api.fengApp.knowledgePassagesCommand(payload);
}

export function knowledgeRecommendCommand(payload: {
  readonly directory: string;
  readonly path: string;
  readonly limit?: number;
}): Promise<readonly { path: string; title: string; score: number; reasons: readonly string[] }[]> {
  const api = window as unknown as {
    fengApp: {
      knowledgeRecommendCommand(payload: {
        readonly directory: string;
        readonly path: string;
        readonly limit?: number;
      }): Promise<
        readonly { path: string; title: string; score: number; reasons: readonly string[] }[]
      >;
    };
  };
  return api.fengApp.knowledgeRecommendCommand(payload);
}

/**
 * 往记忆管理送一段草稿：记忆插件接住就开记忆页、填进一条新便签，插件不直接读记忆页。
 * 返回有没有人接：记忆插件关着时没人接，调用方要自己告诉人怎么办。
 */
export function requestMemoryDraft(text: string, label: string): boolean {
  return !window.dispatchEvent(
    new CustomEvent('feng-memory-draft', { detail: { text, label }, cancelable: true }),
  );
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
    return { ok: false, reason: text(reply['error'], '导出结果没交回来，再导一次试试') };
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
      finish({ ok: false, reason: '导出超时没回话，再导一次试试' });
    }, GROUPS_EXPORT_WAIT_MS);
    api.fengApp
      .groupsCommand({ op: 'exportToFile', sessionId, requestId })
      .catch((error: unknown) =>
        finish({ ok: false, reason: error instanceof Error ? error.message : String(error) }),
      );
  });
}

/** 撤回中心要用工作副本、记忆两边的撤回引擎，对话组的恢复也走命令：两个引擎留在各自插件，只经这几条调。 */
export function worktreesCommand(payload: Record<string, unknown>): Promise<unknown> {
  const api = window as unknown as {
    fengApp: { worktreesCommand(payload: Record<string, unknown>): Promise<unknown> };
  };
  return api.fengApp.worktreesCommand(payload);
}

export function memoryCommand(payload: Record<string, unknown>): Promise<unknown> {
  const api = window as unknown as {
    fengApp: { memoryCommand(payload: Record<string, unknown>): Promise<unknown> };
  };
  return api.fengApp.memoryCommand(payload);
}

export function groupsCommand(payload: Record<string, unknown>): Promise<unknown> {
  const api = window as unknown as {
    fengApp: { groupsCommand(payload: Record<string, unknown>): Promise<unknown> };
  };
  return api.fengApp.groupsCommand(payload);
}

/**
 * 头像现在用的是哪张：外壳转基座 /avatar，回种类、编号、来源（uploaded 换过 / default 默认图标）和引用。
 * 只读引用，不回图片字节；换头像走 groupsCommand 的 avatarUpload。
 */
export function getAvatar(payload: {
  readonly kind: string;
  readonly id: string;
}): Promise<Record<string, unknown>> {
  const api = window as unknown as {
    fengApp: {
      getAvatar(payload: { kind: string; id: string }): Promise<Record<string, unknown>>;
    };
  };
  return api.fengApp.getAvatar({ kind: payload.kind, id: payload.id });
}

/** 撤回中心同时听工作副本和记忆两边的状态：一个插件只跟一个后端，这里给一条不按后端编号过滤的监听。 */
export function onPluginEvent(listener: (event: Record<string, unknown>) => void): () => void {
  const api = window as unknown as {
    fengApp: { onPluginEvent(callback: (event: Record<string, unknown>) => void): () => void };
  };
  return api.fengApp.onPluginEvent(listener);
}

/** 分工规则没写或读不到时交给风（成员编号 feng），和派活规则插件 plan.mjs 的默认一致。 */
const CHAT_DEFAULT_FALLBACK = 'feng';
let chatDefaultTarget = CHAT_DEFAULT_FALLBACK;
/** 分工规则各成员的「允许接活」：成员编号 → 开没开；规则名单里没有的成员不在这里。 */
let ruleEnabled: Readonly<Record<string, boolean>> = {};
let chatDefaultAsked = false;
let chatDefaultOff: (() => void) | null = null;
const chatDefaultListeners = new Set<(memberId: string) => void>();
const ruleEnabledListeners = new Set<(enabled: Readonly<Record<string, boolean>>) => void>();

/** 分工规则成员名单里的「允许接活」：照设置页分工规则的读法，取 rules.members 的 memberId 和 enabled。 */
function ruleEnabledOf(rules: unknown): Record<string, boolean> {
  const enabled: Record<string, boolean> = {};
  for (const item of list(asDict(rules)['members'])) {
    const member = asDict(item);
    const id = text(member['memberId']);
    if (id !== '') enabled[id] = member['enabled'] === true;
  }
  return enabled;
}

function sameEnabled(
  left: Readonly<Record<string, boolean>>,
  right: Readonly<Record<string, boolean>>,
): boolean {
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every((key) => left[key] === right[key]);
}

/**
 * 整个窗口只问一次后台、只挂一个监听：设置页「分工规则」也听这份状态，多问一次会把它正改着的稿冲掉。
 * 没点名时发给谁、各成员允不允许接活，都从这一份分工规则里取。
 */
function watchDispatchRules(): void {
  chatDefaultOff ??= onPluginEvent((raw) => {
    const rules = parseDispatchRulesStateEvent(raw)?.state.rules;
    if (rules === undefined) return;
    const next = text(asDict(rules)['chatDefaultTarget']) || CHAT_DEFAULT_FALLBACK;
    if (next !== chatDefaultTarget) {
      chatDefaultTarget = next;
      for (const notify of chatDefaultListeners) notify(next);
    }
    const enabled = ruleEnabledOf(rules);
    if (!sameEnabled(enabled, ruleEnabled)) {
      ruleEnabled = enabled;
      for (const notify of ruleEnabledListeners) notify(enabled);
    }
  });
  if (!chatDefaultAsked) {
    chatDefaultAsked = true;
    const api = window as unknown as {
      fengApp: { dispatchRulesCommand(payload: Record<string, unknown>): Promise<unknown> };
    };
    // 没问成就留到下一个监听再问一次
    void api.fengApp.dispatchRulesCommand({ op: 'get' }).catch(() => {
      chatDefaultAsked = false;
    });
  }
}

/** 帮手小组里说话没 @ 谁时交给谁（成员编号）：读分工规则里的 chatDefaultTarget，规则一改就再报一次。 */
export function onChatDefaultTarget(listener: (memberId: string) => void): () => void {
  chatDefaultListeners.add(listener);
  listener(chatDefaultTarget);
  watchDispatchRules();
  return () => {
    chatDefaultListeners.delete(listener);
  };
}

/**
 * 分工规则里各成员的「允许接活」（成员编号 → 开没开），规则一改就再报一次。
 * 输入框「没点名，发给 X」靠它说清 X 会不会接：派活只交给允许接活的成员。
 */
export function onRuleEnabled(
  listener: (enabled: Readonly<Record<string, boolean>>) => void,
): () => void {
  ruleEnabledListeners.add(listener);
  listener(ruleEnabled);
  watchDispatchRules();
  return () => {
    ruleEnabledListeners.delete(listener);
  };
}
