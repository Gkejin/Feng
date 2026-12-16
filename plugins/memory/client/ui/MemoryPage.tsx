import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';
import {
  MEMORY_EXPERIENCE_DIR_NAME,
  MEMORY_PROJECTS_DIR_NAME,
  MEMORY_RULES_DIR_NAME,
  MEMORY_STATE_EVENT,
  parseMemoryStateEvent,
  type MemoryBlock,
  type MemoryCapacity,
  type MemoryChange,
  type MemoryProjectFile,
  type UserMcpEntry,
} from '@feng/contracts';
import {
  EMPTY_WORKSPACE_STORE,
  FengPromptPane,
  FoldLabel,
  Icon,
  Markdown,
  memberDisplayName,
  messageOf,
  PageHead,
  useMemberLook,
  useService,
  useStore,
  whenText,
  WORKSPACE,
  PluginSettings,
  usePluginSettingPending,
} from '@host';
import {
  FENG_PROMPT_GROUP,
  FENG_PROMPT_ITEMS,
  FENG_PROMPT_PREVIEW,
  fengPromptTitle,
  fengSectionNote,
  isEditableFengSection,
  MEMORY_FOLDER_MISSING,
  sideGroupsShown,
  type MemorySideGroup,
} from './feng-prompt-items';
import { baseName, groupByFolder, groupByProject, sectionOf } from './folder-groups';
import { splitFrontMatter } from './front-matter';
import { lineRange, type MemoryPageTarget } from './memory-hash';
import { MemoryCheckTools, MemorySyncTools } from './MemoryTools';
import {
  CARRY_ASIDE,
  CARRY_TASK_PLACEHOLDER,
  clearConfirmText,
  collapseDiff,
  fileVersionSummary,
  lineDiff,
  needsClearConfirm,
  RESTORE_VERSION_CONFIRM,
  SAVE_CONFLICT_TEXT,
  type DiffGap,
  type DiffLine,
  carryRows,
  carrySummary,
  defaultCarryPick,
  FENG_PROMPT_ASIDE,
  folderListView,
  noticeLifetimeMs,
  savedNotice,
  toggledNotice,
  type CarryNotice,
  type MemoryComposeParts,
} from './model';
import { SEARCH_SCOPE_TEXT, searchSummaryOf } from './search-empty';
import { searchAllowed, searchesOnKey } from './search-keys';
import { isSaveShortcut } from './save-keys';
import {
  refreshAutoRecord,
  refreshClients,
  refreshHealth,
  refreshMagpie,
  refreshSessions,
  useMemory,
  type MemoryBridge,
} from './session';
import {
  deleteButtonText,
  deletedNoteOf,
  deletedNoticeText,
  deleteFailedText,
  DELETE_CONFLICT_TEXT,
  restoreFailedText,
  type DeletedNote,
} from './note-delete';
import './memory-page.css';

export { lineRange, memoryHash, parseMemoryHash } from './memory-hash';
export type { MemoryPageTarget } from './memory-hash';

/** 窗口窄于 1280（和主界面的中档一致），右栏收成入口条；数值和样式表里的断点同一个。 */
const MEDIUM_LAYOUT = '(max-width: 1279.98px)';

/** 等记忆插件回话的上限：搜项目资料要读不少文件，留足时间；过了还没回就报原因，不一直转圈。 */
const REPLY_TIMEOUT_MS = 30_000;
const NO_REPLY = '「记忆管理」插件没有回话，到设置的「插件」里看看它开着没有；开着的话重启风再试';

/** 地址里的一处位置写成一个键：同一个键已经打开过，就不再打开一遍。 */
function targetKey(target: MemoryPageTarget): string {
  return `${target.kind}:${target.value}:${target.line ?? ''}`;
}

interface RuleItem {
  readonly name: string;
  readonly path: string;
  readonly description: string;
  /** 核心记忆（通用记忆.md）：挪进「记忆」以后光看位置分不出来，插件标出来。 */
  readonly isCore?: boolean;
}

/** 按排版读：开头的信息头单独摆成一小块原文，正文交给 Markdown。 */
function ReadView({ text }: { readonly text: string }) {
  const { head, body } = splitFrontMatter(text);
  return (
    <>
      {head === '' ? null : (
        <pre className="memory-doc-front" aria-label="文件信息">
          {head}
        </pre>
      )}
      <Markdown source={body} />
    </>
  );
}

/** 是不是 Markdown 文件：只有它按排好版的样子读。 */
export function isMarkdownPath(path: string): boolean {
  return /\.(md|markdown)$/iu.test(path);
}

interface DocumentView {
  readonly name: string;
  readonly path: string;
  readonly content: string;
  readonly version: string;
}

interface SearchHit {
  readonly name: string;
  readonly path: string;
  readonly line: number;
  readonly lineText: string;
}

type MemoryState = NonNullable<ReturnType<typeof parseMemoryStateEvent>>['state'];
type Dict = Record<string, unknown>;

interface BlockDraft {
  readonly label: string;
  readonly content: string;
  readonly expectedVersion: number;
}

/** 记忆页自己写的改动，操作者记成这个；改动日志里显示成「我」。 */
const PAGE_ACTOR = 'memory-page';

function isRecord(value: unknown): value is Dict {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 「什么时候」用全软件同一种写法（@host 的 whenText）；读不出时刻写「—」。 */
function clock(value: number): string {
  return whenText(value) || '—';
}

type NameOf = (id: string) => string;

function actorText(actor: string, memberName: NameOf): string {
  if (actor === PAGE_ACTOR || actor === 'undo-center' || actor.startsWith('memory-panel-')) {
    return '我';
  }
  return memberName(actor);
}

/** 一条便签归谁：成员私有、某个群的，还是各小组共用；名字从群和成员名单里查，查不到写「未知成员」「未知小组」。 */
function scopeText(
  block: Pick<MemoryBlock, 'scope' | 'groupId' | 'memberId'>,
  groupName: NameOf,
  memberName: NameOf,
): string {
  if (block.scope === 'member') return `${memberName(block.memberId)} 私有`;
  return block.groupId === '' ? '各小组共用' : `小组「${groupName(block.groupId)}」`;
}

/** 文件在记忆文件夹里的位置，用斜杠写；不在里面就照原样给。 */
function relativeTo(root: string, path: string): string {
  const base = root.replace(/[\\/]+$/u, '').replace(/\\/gu, '/');
  const full = path.replace(/\\/gu, '/');
  if (base !== '' && full.toLocaleLowerCase().startsWith(base.toLocaleLowerCase() + '/')) {
    return full.slice(base.length + 1);
  }
  return path;
}

function bytesText(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
}

/** 改动日志一句话：新写、清空，还是改了几行（按行号逐行比）。 */
function changeSummary(change: MemoryChange): string {
  if (change.beforeText === '') return '新写一条';
  if (change.afterText === '') return '清空了';
  const before = change.beforeText.split(/\r?\n/u);
  const after = change.afterText.split(/\r?\n/u);
  let changed = 0;
  for (let index = 0; index < Math.max(before.length, after.length); index += 1) {
    if (before[index] !== after[index]) changed += 1;
  }
  return changed === 0 ? '内容没变' : `改了 ${changed} 行`;
}

/** 改动日志第二排：写进去的第一行新内容，看一眼就知道改的是哪句。 */
function changedLine(change: MemoryChange): string {
  const before = change.beforeText.split(/\r?\n/u);
  const after = change.afterText.split(/\r?\n/u);
  return after.find((line, index) => line.trim() !== '' && line !== before[index]) ?? '';
}

/** 容量一行：已用 / 上限和一根细条；超过八成换警示色，百分比同时写出来，不只靠颜色表意。 */
function CapacityRow({
  label,
  content,
  capacity,
}: {
  readonly label: string;
  readonly content: string;
  readonly capacity: MemoryCapacity | null;
}) {
  const bytes = new TextEncoder().encode(content).length;
  if (capacity === null) {
    return (
      <div className="memory-cap-row">
        <span className="memory-cap-name">{label}</span>
        <span className="num">{bytesText(bytes)}</span>
      </div>
    );
  }
  const lines = content === '' ? 0 : content.split(/\r?\n/u).length;
  const bytePercent = capacity.limitBytes > 0 ? (bytes / capacity.limitBytes) * 100 : 0;
  const linePercent = capacity.limitLines > 0 ? (lines / capacity.limitLines) * 100 : 0;
  const byLines = linePercent > bytePercent;
  const percent = Math.min(100, Math.round(Math.max(bytePercent, linePercent)));
  const used = byLines
    ? `${lines} / ${capacity.limitLines} 行`
    : `${bytesText(bytes)} / ${bytesText(capacity.limitBytes)}`;
  return (
    <div className="memory-cap" data-warn={percent >= 80 ? 'true' : 'false'}>
      <div className="memory-cap-row">
        <span className="memory-cap-name">{label}</span>
        <span className="num">{used}</span>
      </div>
      <div className="memory-cap-meter">
        <div
          className="memory-cap-bar"
          role="meter"
          aria-label={`${label} 已用篇幅`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
        >
          <span style={{ width: `${percent}%` }} />
        </div>
        <span className="num">{percent}%</span>
      </div>
    </div>
  );
}

function isBlock(value: unknown): value is MemoryBlock {
  return isRecord(value) && typeof value['id'] === 'string' && typeof value['content'] === 'string';
}

function isRule(value: unknown): value is RuleItem {
  return isRecord(value) && typeof value['name'] === 'string' && typeof value['path'] === 'string';
}

/** 一份 MCP 服务器在记忆页的状态：写错的、关着的、派活时会接给风的。 */
function mcpState(entry: UserMcpEntry): 'problem' | 'off' | 'on' {
  if (entry.problem !== undefined) return 'problem';
  return entry.enabled ? 'on' : 'off';
}

/** 一份外部工具在左栏的说明：有说明写说明，没有只写开着还是关着；启动命令和网址放悬停（mcpDetail）。 */
function mcpNote(entry: UserMcpEntry): string {
  if (entry.problem !== undefined) return `用不了：${entry.problem}`;
  const what = entry.description ?? '';
  if (!entry.enabled) return `关着${what === '' ? '' : `：${what}`}`;
  return what === '' ? '开着' : what;
}

function mcpDetail(entry: UserMcpEntry): string {
  const how =
    entry.server === undefined
      ? ''
      : 'url' in entry.server
        ? entry.server.url
        : entry.server.command;
  return how === '' ? entry.file : `${entry.file}\n${how}`;
}

function isDocument(value: unknown): value is DocumentView {
  return (
    isRecord(value) &&
    typeof value['path'] === 'string' &&
    typeof value['content'] === 'string' &&
    typeof value['version'] === 'string'
  );
}

function isHit(value: unknown): value is SearchHit {
  return isRecord(value) && typeof value['path'] === 'string' && typeof value['line'] === 'number';
}

/**
 * 独立记忆管理页：三栏同屏，便签、规则、项目资料都在这里读、改、搜。
 * 纸面头三个动作：「同步」展开同步到哪些 AI 客户端和远程仓库，「检查」展开规则体检、对话复查和
 * Magpie 建议，「提交」把手上的改动写回去；没有改动时「提交」按不下去。
 */
interface FileVersionView {
  readonly versionId: string;
  readonly createdAt: number;
  readonly lines: number;
  readonly chars: number;
  readonly excerpt: string;
}

/** 按行对比：没变的行只留改动前后各 3 行，中间折起来写几行。 */
function DiffView({
  lines,
  caption,
}: {
  readonly lines: readonly DiffLine[];
  readonly caption: string;
}) {
  const shown: (DiffLine | DiffGap)[] = collapseDiff(lines);
  return (
    <div className="memory-health" data-testid="memory-diff">
      <span className="memory-hint">{caption}</span>
      {shown.length === 0 ? (
        <span className="memory-hint">两边一样</span>
      ) : (
        <pre className="memory-change-line">
          {shown
            .map((line) =>
              line.kind === 'gap'
                ? `  …没变的 ${line.count} 行…`
                : `${line.kind === 'added' ? '+' : line.kind === 'removed' ? '−' : ' '} ${line.text}`,
            )
            .join('\n')}
        </pre>
      )}
    </div>
  );
}

export function MemoryPage({
  bridge,
  target,
  draftRequest = null,
  onDraftTaken,
  onNavigate,
  onBack,
}: {
  readonly bridge: MemoryBridge;
  readonly target: MemoryPageTarget | null;
  /** 别处递来的一段话（资料库「存进记忆」）：填进一条新便签后调 onDraftTaken 清掉。 */
  readonly draftRequest?: { readonly label: string; readonly content: string } | null;
  readonly onDraftTaken?: () => void;
  readonly onNavigate: (target: MemoryPageTarget) => void;
  readonly onBack: () => void;
}) {
  const tools = useMemory(bridge);
  const workspace = useService(WORKSPACE);
  const groups = useStore(workspace?.store ?? EMPTY_WORKSPACE_STORE, (data) => data.groups);
  const activeGroupId = useStore(
    workspace?.store ?? EMPTY_WORKSPACE_STORE,
    (data) => data.activeGroupId,
  );
  // 「下次新对话会带上」总览：默认收起成一行；展开后按选的小组和成员列，照服务端 compose 拆好的清单写。
  const [carryOpen, setCarryOpen] = useState(false);
  const [carryPick, setCarryPick] = useState<{ groupId: string; memberId: string } | null>(null);
  const [carryParts, setCarryParts] = useState<MemoryComposeParts | null>(null);
  const [carryText, setCarryText] = useState('');
  const [carryPreview, setCarryPreview] = useState(false);
  // 保存、开关之后那句提示：几秒自己收；开关关着时保存通用记忆带「打开」。
  const [carryNotice, setCarryNotice] = useState<CarryNotice | null>(null);
  const look = useMemberLook(workspace);
  const memberName: NameOf = (id) => memberDisplayName(look(id).label, id);
  const groupName: NameOf = (id) => groups.find((group) => group.id === id)?.name ?? '未知小组';
  const [panel, setPanel] = useState<'check' | 'sync' | 'settings' | null>(null);
  // 设置页搜索点了「在记忆页 › 设置」：打开设置面板，PluginSettings 滚到那一项。
  const settingPending = usePluginSettingPending();
  useEffect(() => {
    if (settingPending) setPanel('settings');
  }, [settingPending]);
  // 页里提示「去设置里改」的地方：打开设置面板，等表单读好后滚到那一项、焦点落上去。
  const [settingTarget, setSettingTarget] = useState('');
  const openSetting = useCallback((key: string): void => {
    setPanel('settings');
    setSettingTarget(key);
  }, []);
  useEffect(() => {
    if (panel !== 'settings' || settingTarget === '') return undefined;
    let frame = 0;
    let tries = 0;
    const find = (): void => {
      const target = window.document.querySelector<HTMLElement>(
        `[data-testid="plugin-settings-memory"] [data-settings-key="${settingTarget}"]`,
      );
      if (target === null) {
        // 设置表单要先读声明和值，最多等两秒左右。
        tries += 1;
        if (tries < 120) frame = window.requestAnimationFrame(find);
        else setSettingTarget('');
        return;
      }
      const fold = target.closest('details');
      if (fold !== null) fold.open = true;
      target.scrollIntoView({ block: 'center' });
      // 这一项暂时用不了（比如「新对话带上通用记忆」关着时选不了文件）：焦点落在这一项本身，读屏照样念到。
      const control = target.querySelector<HTMLElement>(
        'input:not(:disabled), select:not(:disabled), textarea:not(:disabled), button:not(:disabled)',
      );
      if (control !== null) control.focus();
      else {
        target.tabIndex = -1;
        target.focus();
      }
      setSettingTarget('');
    };
    frame = window.requestAnimationFrame(find);
    return () => window.cancelAnimationFrame(frame);
  }, [panel, settingTarget]);
  const [sideOpen, setSideOpen] = useState(false);
  const railRef = useRef<HTMLButtonElement | null>(null);
  const [blocks, setBlocks] = useState<readonly MemoryBlock[]>([]);
  const [rules, setRules] = useState<readonly RuleItem[]>([]);
  const [skills, setSkills] = useState<readonly RuleItem[]>([]);
  const [mcp, setMcp] = useState<readonly UserMcpEntry[]>([]);
  const [files, setFiles] = useState<readonly MemoryProjectFile[]>([]);
  const [filesTruncated, setFilesTruncated] = useState(false);
  const [rulesPath, setRulesPath] = useState('');
  const [projectRoot, setProjectRoot] = useState('');
  const [loadRules, setLoadRules] = useState(false);
  const [selectedId, setSelectedId] = useState('');
  // 右边开着风系统提示词的哪一段（或「整份」预览）；null 是没开。
  const [fengSection, setFengSection] = useState<string | null>(null);
  const [draft, setDraft] = useState<BlockDraft | null>(null);
  const [changes, setChanges] = useState<readonly MemoryChange[]>([]);
  const [capacity, setCapacity] = useState<MemoryCapacity | null>(null);
  const [blockConflict, setBlockConflict] = useState<MemoryBlock | null>(null);
  const [document, setDocument] = useState<DocumentView | null>(null);
  /**
   * 正在改的是哪份文件（路径）；不是这份就按排好版的样子读。打开文件默认是读，
   * 点「编辑」才露原文（2026-12-14 真机走查：打开就是 ##、** 原样一片）。
   */
  const [editingPath, setEditingPath] = useState('');
  const [documentDraft, setDocumentDraft] = useState('');
  // 打开的这份文件留下的旧版（新到旧）；「看差别」那一版对现在的按行对比；「回到这一版…」等确认的那一版。
  const [fileVersions, setFileVersions] = useState<readonly FileVersionView[]>([]);
  const [versionDiff, setVersionDiff] = useState<{
    versionId: string;
    lines: readonly DiffLine[];
  } | null>(null);
  const [confirmVersion, setConfirmVersion] = useState('');
  // 原来有内容、要存成空的：先确认再存。
  const [confirmClear, setConfirmClear] = useState(false);
  // 冲突条上「看两边差别」开着没有；点了「换成最新版」后留着的那份没存上的内容（离开这份前一直在）。
  const [conflictDiff, setConflictDiff] = useState(false);
  const [unsaved, setUnsaved] = useState<string | null>(null);
  const [conflictDocument, setConflictDocument] = useState<DocumentView | null>(null);
  const [hits, setHits] = useState<readonly SearchHit[]>([]);
  const [query, setQuery] = useState('');
  const [fullQuery, setFullQuery] = useState('');
  // 上一次搜的词：没搜过是 null，空态和「只列前 200 条」都只在搜过以后出。
  const [searchedQuery, setSearchedQuery] = useState<string | null>(null);
  // 正在做的事写成一句（正在保存、正在搜索…），空串就是闲着；状态栏照它说，不一律写「写回」。
  const [busy, setBusy] = useState('');
  // 「回到上一版」先就地确认：现在的内容会被换掉。
  const [confirmUndo, setConfirmUndo] = useState(false);
  const [error, setError] = useState('');
  // 刚删掉的那条便签：提示条带「撤回」，撤回要带删后的版本号。
  const [deletedNote, setDeletedNote] = useState<DeletedNote | null>(null);
  const [notice, setNotice] = useState('');
  const [loading, setLoading] = useState(true);
  // 记忆文件夹里的几组（规则、技能、外部工具）读回来没有：没回来之前按加载中画，不说「还没有文件」。
  const [rulesListed, setRulesListed] = useState(false);
  const pending = useRef(new Map<string, (state: MemoryState) => void>());
  const sequence = useRef(0);
  const appliedTarget = useRef('');

  useEffect(() => {
    if (!sideOpen) return;
    const media = window.matchMedia(MEDIUM_LAYOUT);
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      setSideOpen(false);
      railRef.current?.focus();
    };
    const onWiden = (): void => {
      if (!media.matches) setSideOpen(false);
    };
    window.addEventListener('keydown', onKey, true);
    media.addEventListener('change', onWiden);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      media.removeEventListener('change', onWiden);
    };
  }, [sideOpen]);

  /** 页面自己打开了哪一处，就把地址改成哪一处；先记下已打开，地址变了不会再开一遍。 */
  const navigate = useCallback(
    (next: MemoryPageTarget): void => {
      appliedTarget.current = targetKey(next);
      onNavigate(next);
    },
    [onNavigate],
  );

  useEffect(
    () =>
      bridge.subscribe((event: Dict) => {
        if (event['type'] !== MEMORY_STATE_EVENT || event['pluginId'] !== 'memory') return;
        const parsed = parseMemoryStateEvent(event);
        if (parsed === null) return;
        const requestId = parsed.state.requestId;
        if (requestId === undefined) return;
        const resolve = pending.current.get(requestId);
        if (resolve === undefined) return;
        pending.current.delete(requestId);
        resolve(parsed.state);
      }),
    [bridge],
  );

  const run = useCallback(
    (payload: Record<string, unknown>): Promise<MemoryState> => {
      const requestId = `memory-page-${++sequence.current}`;
      return new Promise((resolve, reject) => {
        const timer = window.setTimeout(() => {
          pending.current.delete(requestId);
          reject(new Error(NO_REPLY));
        }, REPLY_TIMEOUT_MS);
        pending.current.set(requestId, (state) => {
          window.clearTimeout(timer);
          resolve(state);
        });
        void Promise.resolve(bridge.command({ ...payload, requestId })).catch((cause: unknown) => {
          window.clearTimeout(timer);
          pending.current.delete(requestId);
          reject(new Error(messageOf(cause)));
        });
      });
    },
    [bridge],
  );

  const refreshBlocks = useCallback(async (): Promise<void> => {
    try {
      const state = await run({ op: 'list' });
      setBlocks(state.blocks);
      setFiles(state.files ?? []);
      setFilesTruncated(state.filesTruncated === true);
      setRulesPath(state.rulesPath ?? '');
    } finally {
      setLoading(false);
    }
  }, [run]);

  const refreshRules = useCallback(async (): Promise<void> => {
    if (rulesPath === '') return;
    const state = await run({ op: 'listRules' });
    setRules((state.rules ?? []).filter(isRule));
    setProjectRoot(state.projectRoot ?? '');
    // 技能放在同一个记忆文件夹的「技能」里，跟规则一起读。
    const listed = await run({ op: 'listSkills' });
    setSkills((listed.skills ?? []).filter(isRule));
    // 「MCP」文件夹里每份服务器：派活起风时打开着的一起接给它，写错的在这里说清。
    const servers = await run({ op: 'listMcp' });
    setMcp(servers.mcp ?? []);
    setRulesListed(true);
  }, [rulesPath, run]);

  useEffect(() => {
    void refreshBlocks().catch((cause) => setError(`没能读到便签：${messageOf(cause)}`));
  }, [refreshBlocks]);
  useEffect(() => {
    // 读失败也算回来了：按空的画，不一直转。
    void refreshRules().catch(() => setRulesListed(true));
  }, [refreshRules]);

  // 「新对话带上通用记忆」就是设置里的 memory.loadRules，两处同名：在这里开关和在设置页开关是同一项；便签不归它管，始终带上。
  useEffect(() => {
    let active = true;
    void bridge
      .getSettings()
      .then((view) => {
        if (active) setLoadRules(view.values['memory.loadRules'] === true);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [bridge]);
  const toggleLoadRules = (): void => {
    const next = !loadRules;
    setLoadRules(next);
    void Promise.resolve(bridge.patchSettings({ 'memory.loadRules': next })).then(
      () => setCarryNotice(toggledNotice(next)),
      (cause: unknown) => {
        setLoadRules(!next);
        setError(`没能改「新对话带上通用记忆」：${messageOf(cause)}。再点一次试试`);
      },
    );
  };

  const pick = carryPick ?? defaultCarryPick(groups, activeGroupId);
  const pickedGroup = groups.find((group) => group.id === pick.groupId);
  // 便签、开关、选的小组成员变了就重拿一次清单；只读，不建对话。
  useEffect(() => {
    let active = true;
    void run({
      op: 'compose',
      groupId: pick.groupId,
      memberId: pick.memberId,
      taskText: CARRY_TASK_PLACEHOLDER,
    })
      .then((state) => {
        if (!active) return;
        setCarryParts(state.composeParts ?? null);
        setCarryText(state.composition ?? '');
      })
      .catch(() => {
        if (active) setCarryParts(null);
      });
    return () => {
      active = false;
    };
  }, [run, pick.groupId, pick.memberId, blocks, loadRules]);

  useEffect(() => {
    if (carryNotice === null) return undefined;
    const timer = window.setTimeout(() => setCarryNotice(null), noticeLifetimeMs(carryNotice));
    return () => window.clearTimeout(timer);
  }, [carryNotice]);

  const loadChanges = useCallback(
    async (blockId: string): Promise<void> => {
      const state = await run({ op: 'capacity', blockId });
      setChanges(state.code === undefined ? state.changes : []);
      setCapacity(state.code === undefined ? (state.capacity ?? null) : null);
    },
    [run],
  );

  const selectBlock = useCallback(
    (block: MemoryBlock): void => {
      setConfirmUndo(false);
      setFengSection(null);
      setSelectedId(block.id);
      setDraft({ label: block.label, content: block.content, expectedVersion: block.version });
      setBlockConflict(null);
      setChanges([]);
      setCapacity(null);
      setDocument(null);
      setDocumentDraft('');
      setConflictDocument(null);
      setNotice('');
      navigate({ kind: 'block', value: block.id });
      void loadChanges(block.id).catch(() => undefined);
    },
    [navigate, loadChanges],
  );

  /** 新建一条便签：从「+ 新建」进来是空的，从检查里的建议、别处递来的草稿进来带着那段话。先放跨群共用，起好名字再提交。 */
  const startNewBlock = useCallback((label: string, content: string): void => {
    setConfirmUndo(false);
    setFengSection(null);
    setSelectedId('');
    setDraft({ label, content, expectedVersion: 0 });
    setBlockConflict(null);
    setChanges([]);
    setCapacity(null);
    setDocument(null);
    setDocumentDraft('');
    setConflictDocument(null);
    setError('');
  }, []);

  // 别处递来的草稿：填进新便签、说一句怎么存，填完就清掉，同一段不会填两次。
  useEffect(() => {
    if (draftRequest === null) return;
    startNewBlock(draftRequest.label, draftRequest.content);
    setNotice('已把这段填进新便签，确认后点「保存」');
    onDraftTaken?.();
  }, [draftRequest, startNewBlock, onDraftTaken]);

  const openDocument = useCallback(
    async (kind: 'rule' | 'project', path: string): Promise<void> => {
      const state = await run({ op: kind === 'rule' ? 'readRule' : 'readProjectFile', path });
      if (state.code !== undefined || !isDocument(state.document)) {
        setError(`没能打开这份文件：${state.error ?? '没读到内容'}`);
        return;
      }
      setConfirmUndo(false);
      setFengSection(null);
      setDocument(state.document);
      setDocumentDraft(state.document.content);
      setConflictDocument(null);
      setSelectedId('');
      setDraft(null);
      setBlockConflict(null);
      setChanges([]);
      setCapacity(null);
      setError('');
      setNotice('');
      navigate({ kind, value: path });
    },
    [navigate, run],
  );

  /** 右边打开风系统提示词的一段：读写和编辑都在宿主给的 FengPromptPane 里，这里只清掉别的、记下开的是哪段。 */
  const openFeng = useCallback(
    (name: string): void => {
      setConfirmUndo(false);
      setFengSection(name);
      setDocument(null);
      setDocumentDraft('');
      setConflictDocument(null);
      setSelectedId('');
      setDraft(null);
      setBlockConflict(null);
      setChanges([]);
      setCapacity(null);
      setError('');
      setNotice('');
      navigate({ kind: 'feng', value: name });
    },
    [navigate],
  );

  const editorRef = useRef<HTMLTextAreaElement | null>(null);
  const pendingLine = useRef<number | null>(null);
  useEffect(() => {
    const key = target === null ? '' : targetKey(target);
    if (target === null || appliedTarget.current === key) return;
    appliedTarget.current = key;
    pendingLine.current = target.line ?? null;
    if (target.kind === 'block') {
      const block = blocks.find((item) => item.id === target.value);
      if (block !== undefined) selectBlock(block);
      return;
    }
    if (target.kind === 'feng') {
      openFeng(target.value);
      return;
    }
    void openDocument(target.kind, target.value).catch((cause) =>
      setError(`没能打开这份文件：${messageOf(cause)}`),
    );
  }, [target, blocks, selectBlock, openDocument, openFeng]);

  useEffect(() => {
    const line = pendingLine.current;
    if (line === null || document === null) return;
    // 跳到某一行要在原文里选中那行：先换成编辑，原文框出来后这里再跑一次。
    if (editingPath !== document.path) {
      setEditingPath(document.path);
      return;
    }
    const editor = editorRef.current;
    if (editor === null) return;
    pendingLine.current = null;
    const { start, end } = lineRange(documentDraft, line);
    editor.focus();
    editor.setSelectionRange(start, end);
    const lineHeight = Number.parseFloat(getComputedStyle(editor).lineHeight) || 20;
    editor.scrollTop = Math.max(0, (line - 3) * lineHeight);
  }, [document, documentDraft, editingPath]);

  // 左栏搜索框写的是「搜索便签」，就只筛便签；规则和项目资料照常全列。
  const visibleBlocks = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    return blocks.filter((block) =>
      [block.label, block.content, block.memberId].join('\n').toLocaleLowerCase().includes(needle),
    );
  }, [blocks, query]);

  const currentBlock = blocks.find((item) => item.id === selectedId);
  const isNewBlock = draft !== null && selectedId === '';

  const saveBlock = async (): Promise<void> => {
    if (draft === null) return;
    if (isNewBlock && draft.label.trim() === '') {
      setError('先给这条便签起个名字');
      return;
    }
    setBusy('正在保存…');
    setError('');
    try {
      const state = await run({
        op: 'write',
        scope: currentBlock?.scope ?? 'group',
        groupId: currentBlock?.groupId ?? '',
        memberId: currentBlock?.memberId ?? '',
        label: isNewBlock ? draft.label.trim() : draft.label,
        content: draft.content,
        expectedVersion: draft.expectedVersion,
        actor: PAGE_ACTOR,
      });
      if (state.code === 'memory-version-conflict' && isBlock(state.current)) {
        // 版本对不上：手上的字不动，冲突条上说清别人改过，要不要换成最新版你自己点。
        setBlockConflict(state.current);
      } else if (state.code !== undefined) {
        setError(`没能保存：${state.error ?? '没收到原因'}。再点一次「保存」试试`);
      } else if (isBlock(state.block)) {
        setSelectedId(state.block.id);
        setDraft({
          label: state.block.label,
          content: state.block.content,
          expectedVersion: state.block.version,
        });
        setBlocks(state.blocks);
        setChanges(state.changes);
        setCapacity(state.capacity ?? null);
        setBlockConflict(null);
        setNotice('已保存');
        setCarryNotice(savedNotice('note', loadRules));
        navigate({ kind: 'block', value: state.block.id });
      }
    } catch (cause) {
      setError(`没能保存：${messageOf(cause)}`);
    } finally {
      setBusy('');
    }
  };

  const undoBlock = async (): Promise<void> => {
    if (currentBlock === undefined) return;
    setBusy('正在回到上一版…');
    setError('');
    try {
      const state = await run({
        op: 'undo',
        blockId: currentBlock.id,
        expectedVersion: currentBlock.version,
        actor: PAGE_ACTOR,
      });
      setConfirmUndo(false);
      if (state.code !== undefined) {
        setError(`没能回到上一版：${state.error ?? '没收到原因'}。再试一次`);
      } else if (isBlock(state.block)) {
        setDraft({
          label: state.block.label,
          content: state.block.content,
          expectedVersion: state.block.version,
        });
        setBlocks(state.blocks);
        setChanges(state.changes);
        setCapacity(state.capacity ?? null);
        setBlockConflict(null);
        setNotice('已回到上一版');
      }
    } catch (cause) {
      setError(`没能回到上一版：${messageOf(cause)}`);
    } finally {
      setBusy('');
    }
  };

  /** 删除便签：不弹确认框，删后提示条带「撤回」；没保存的改动一起丢掉（按钮上已写明）。 */
  const deleteBlock = async (): Promise<void> => {
    if (currentBlock === undefined) return;
    const target = currentBlock;
    setBusy('正在删除便签…');
    setError('');
    setDeletedNote(null);
    try {
      const state = await run({
        op: 'deleteNote',
        blockId: target.id,
        expectedVersion: target.version,
        actor: PAGE_ACTOR,
      });
      if (state.code === 'memory-version-conflict') {
        setError(DELETE_CONFLICT_TEXT);
      } else if (state.code !== undefined) {
        setError(deleteFailedText(state.error ?? ''));
      } else {
        setBlocks(state.blocks);
        setChanges([]);
        setCapacity(null);
        setBlockConflict(null);
        setSelectedId('');
        setDraft(null);
        setNotice('');
        setDeletedNote(deletedNoteOf(state, target.id, target.label));
      }
    } catch (cause) {
      setError(deleteFailedText(messageOf(cause)));
    } finally {
      setBusy('');
    }
  };

  /** 提示条上的「撤回」：跟撤回中心「记忆」段同一条路，用 memory 的 undo 把整条便签找回来。 */
  const restoreDeleted = async (): Promise<void> => {
    if (deletedNote === null) return;
    const target = deletedNote;
    setBusy('正在找回便签…');
    setError('');
    try {
      const state = await run({
        op: 'undo',
        blockId: target.blockId,
        expectedVersion: target.version,
        actor: PAGE_ACTOR,
      });
      if (state.code !== undefined) {
        setError(restoreFailedText(target.label, state.error ?? ''));
        return;
      }
      setDeletedNote(null);
      setBlocks(state.blocks);
      if (isBlock(state.block)) {
        setSelectedId(state.block.id);
        setDraft({
          label: state.block.label,
          content: state.block.content,
          expectedVersion: state.block.version,
        });
        setChanges(state.changes);
        setCapacity(state.capacity ?? null);
        navigate({ kind: 'block', value: state.block.id });
      }
      setNotice('已找回便签');
    } catch (cause) {
      setError(restoreFailedText(target.label, messageOf(cause)));
    } finally {
      setBusy('');
    }
  };

  const documentPath = document?.path ?? '';
  // 换了一份文件（或便签）：修改记录重读，没存上的那块和对比都收掉。
  const refreshFileHistory = useCallback(
    (path: string): void => {
      if (path === '') {
        setFileVersions([]);
        return;
      }
      void run({ op: 'fileHistory', path })
        .then((state) =>
          setFileVersions(state.code === undefined ? (state.fileVersions ?? []) : []),
        )
        .catch(() => setFileVersions([]));
    },
    [run],
  );
  useEffect(() => {
    setVersionDiff(null);
    setConfirmVersion('');
    setConfirmClear(false);
    setConflictDiff(false);
    setUnsaved(null);
    refreshFileHistory(documentPath);
  }, [documentPath, selectedId, refreshFileHistory]);

  const showVersionDiff = async (versionId: string): Promise<void> => {
    if (document === null) return;
    if (versionDiff?.versionId === versionId) {
      setVersionDiff(null);
      return;
    }
    setBusy('正在读这一版…');
    setError('');
    try {
      const state = await run({ op: 'fileVersion', path: document.path, versionId });
      if (state.code !== undefined) {
        setError(`没能读到这一版：${state.error ?? '没收到原因'}`);
        return;
      }
      setVersionDiff({ versionId, lines: lineDiff(state.versionText ?? '', document.content) });
    } catch (cause) {
      setError(`没能读到这一版：${messageOf(cause)}`);
    } finally {
      setBusy('');
    }
  };

  const restoreVersion = async (versionId: string): Promise<void> => {
    if (document === null) return;
    setBusy('正在回到这一版…');
    setError('');
    try {
      const state = await run({
        op: 'restoreFileVersion',
        path: document.path,
        versionId,
        documentVersion: document.version,
      });
      setConfirmVersion('');
      if (state.code === 'memory-file-version-conflict') {
        setError(`没能回到这一版：${SAVE_CONFLICT_TEXT}。先看最新的再选`);
        if (isDocument(state.document)) setConflictDocument(state.document);
        return;
      }
      if (state.code !== undefined) {
        setError(`没能回到这一版：${state.error ?? '没收到原因'}`);
        return;
      }
      if (isDocument(state.document)) {
        setDocument(state.document);
        setDocumentDraft(state.document.content);
        setVersionDiff(null);
        setNotice('已回到这一版；回去之前的样子也存了一版');
        refreshFileHistory(state.document.path);
      }
    } catch (cause) {
      setError(`没能回到这一版：${messageOf(cause)}`);
    } finally {
      setBusy('');
    }
  };

  const saveDocument = async (confirmedClear = false): Promise<void> => {
    if (document === null) return;
    if (!confirmedClear && needsClearConfirm(document.content, documentDraft)) {
      setConfirmClear(true);
      return;
    }
    setConfirmClear(false);
    setBusy('正在保存…');
    setError('');
    try {
      const state = await run({
        op:
          document.path === rulesPath || rules.some((rule) => rule.path === document.path)
            ? 'writeRule'
            : 'writeProjectFile',
        path: document.path,
        content: documentDraft,
        documentVersion: document.version,
      });
      if (state.code === 'memory-file-version-conflict') {
        setConflictDocument(isDocument(state.document) ? state.document : document);
        return;
      }
      if (state.code !== undefined) {
        setError(`没能保存：${state.error ?? '没收到原因'}。再点一次「保存」试试`);
        return;
      }
      if (isDocument(state.document)) {
        setDocument(state.document);
        setDocumentDraft(state.document.content);
        setConflictDocument(null);
        setNotice('已保存');
        // 进第一条消息的只有通用记忆那份（核心记忆，或这次拼首条读到的那份）；经验、项目这些照旧只写「已保存」。
        const savedPath = state.document.path;
        const carried =
          rules.some((rule) => rule.path === savedPath && rule.isCore === true) ||
          (carryParts !== null && carryParts.rules.path === savedPath);
        setCarryNotice(savedNotice(carried ? 'rules' : 'other', loadRules));
        refreshFileHistory(savedPath);
      }
    } catch (cause) {
      setError(`没能保存：${messageOf(cause)}`);
    } finally {
      setBusy('');
    }
  };

  const search = async (): Promise<void> => {
    if (!searchAllowed(fullQuery, busy)) return;
    setBusy('正在搜索…');
    try {
      const state = await run({ op: 'searchProjectFiles', query: fullQuery });
      setHits((state.searchResults ?? []).filter(isHit));
      setSearchedQuery(fullQuery);
    } catch (cause) {
      setError(`没能搜索：${messageOf(cause)}`);
    } finally {
      setBusy('');
    }
  };

  const togglePanel = (next: 'check' | 'sync' | 'settings'): void => {
    if (panel === next) {
      setPanel(null);
      return;
    }
    setPanel(next);
    if (next === 'settings') return;
    if (next === 'check') {
      refreshHealth();
      refreshSessions();
      refreshMagpie();
      refreshAutoRecord();
    } else {
      refreshClients();
      void refreshBlocks().catch((cause) => setError(`没能读到便签：${messageOf(cause)}`));
    }
  };

  // 技能每份都叫 SKILL.md，标题写技能名；说明里的位置从记忆文件夹算起，不露整条本机路径。
  const openSkill =
    document === null ? undefined : skills.find((item) => item.path === document.path);
  // 打开的这份属于哪一格：照它在记忆文件夹里的第一层文件夹名说，最外层的和核心记忆算「通用记忆」
  const openRule =
    document === null ? undefined : rules.find((rule) => rule.path === document.path);
  const documentKind =
    openSkill !== undefined
      ? '技能'
      : openRule === undefined
        ? MEMORY_PROJECTS_DIR_NAME
        : sectionOf(openRule) || '通用记忆';
  // 一格里的文件按子文件夹分组列出；子文件夹标题去掉这一格自己的名字（「记忆/AI应用专属规则」只写后半截）
  const ruleList = (items: typeof rules, prefix: string) =>
    groupByFolder(items).map((group) => (
      <div className="memory-rule-group" key={group.folder}>
        {group.folder === '' || group.folder === prefix.slice(0, -1) ? null : (
          <div className="memory-folder-title">{group.folder.slice(prefix.length)}</div>
        )}
        {group.items.map((rule) => (
          <div className="memory-rule-item" key={rule.path} data-testid="memory-rule-item">
            <button
              className="memory-rule-open"
              type="button"
              title={rule.name}
              onClick={() =>
                void openDocument('rule', rule.path).catch((cause) =>
                  setError(`没能打开这份文件：${messageOf(cause)}`),
                )
              }
            >
              <span>{baseName(rule.name)}</span>
              <small>{rule.description}</small>
            </button>
          </div>
        ))}
      </div>
    ));

  const editorTitle =
    fengSection !== null
      ? fengPromptTitle(fengSection)
      : (openSkill?.name ?? document?.name ?? (isNewBlock ? '新建便签' : (draft?.label ?? '')));
  const editorMeta =
    fengSection !== null
      ? `${FENG_PROMPT_GROUP} · ${fengSectionNote(fengSection)}`
      : document
        ? `${documentKind} · ${relativeTo(projectRoot, document.path)}`
        : currentBlock !== undefined && draft !== null
          ? `${scopeText(currentBlock, groupName, memberName)} · 改过 ${Math.max(0, draft.expectedVersion - 1)} 次 · 上次写 ${clock(currentBlock.updatedAt)}`
          : isNewBlock
            ? '各小组共用 · 起好名字再保存'
            : '';
  // 什么都没打开时不出页头大标题，「还没有打开内容」和说明合成一块在中间那栏居中（走查第 6 条）。
  const nothingOpen =
    editorTitle === '' && fengSection === null && document === null && draft === null;
  const currentContent = document === null ? (draft?.content ?? '') : documentDraft;
  const setCurrentContent = (value: string): void => {
    if (document === null) {
      if (draft !== null) setDraft({ ...draft, content: value });
    } else {
      setDocumentDraft(value);
    }
  };
  const lineCount = currentContent === '' ? 0 : currentContent.split(/\r?\n/).length;
  const dirty =
    document !== null
      ? documentDraft !== document.content
      : draft !== null &&
        (currentBlock === undefined
          ? draft.label.trim() !== '' || draft.content !== ''
          : draft.content !== currentBlock.content || draft.label !== currentBlock.label);
  // Markdown 文件按排好版的样子读；便签短、常随手改，纯文本文件没有排版，照旧直接是编辑框。
  const readable = document !== null && isMarkdownPath(document.path);
  const reading = readable && editingPath !== document.path;
  const submitBlocked = !dirty || busy !== '';
  /**
   * Ctrl+S（Mac 上 ⌘S）保存正在看的便签或文件（走查 84）：和点「保存」同一条路，没改动、正在忙时不做；
   * 按键总是拦下，不让浏览器弹「另存网页」。
   */
  const saveOnKey = (event: ReactKeyboardEvent<HTMLElement>): void => {
    if (!isSaveShortcut(event)) return;
    event.preventDefault();
    if (submitBlocked || fengSection !== null) return;
    void (document === null ? saveBlock() : saveDocument());
  };
  const searchSummary = searchSummaryOf(searchedQuery, hits.length);

  // 外面改了规则文件，切回风的窗口（窗口拿回焦点、页面重新看得见）就重读一遍：
  // 左栏的规则、技能、MCP 清单照新的列；开着的那份没改动时换成新内容，正在改、没保存的不动。
  const returnRefresh = useRef<() => void>(() => undefined);
  const openedNow = useRef<{ path: string; draft: string } | null>(null);
  useEffect(() => {
    openedNow.current = document === null ? null : { path: document.path, draft: documentDraft };
    returnRefresh.current = () => {
      void refreshRules().catch(() => undefined);
      if (document === null || dirty) return;
      const opened = document;
      const kind = rules.some((rule) => rule.path === opened.path) ? 'readRule' : 'readProjectFile';
      void run({ op: kind, path: opened.path })
        .then((state) => {
          if (!isDocument(state.document) || state.document.version === opened.version) return;
          // 读回来之前又动了几个字、或换开了别的一份，就不覆盖
          const now = openedNow.current;
          if (now?.path !== opened.path || now.draft !== opened.content) return;
          setDocument(state.document);
          setDocumentDraft(state.document.content);
        })
        .catch(() => undefined);
    };
  });
  useEffect(() => {
    let last = 0;
    const onReturn = (): void => {
      if (window.document.visibilityState !== 'visible') return;
      // 切回窗口时焦点和可见两个事件常一起来，一秒内只读一次
      if (Date.now() - last < 1000) return;
      last = Date.now();
      returnRefresh.current();
    };
    window.addEventListener('focus', onReturn);
    window.document.addEventListener('visibilitychange', onReturn);
    return () => {
      window.removeEventListener('focus', onReturn);
      window.document.removeEventListener('visibilitychange', onReturn);
    };
  }, []);

  // 左栏各组：内容在这里写，从上到下的顺序照 MEMORY_SIDE_GROUPS 排（没接记忆文件夹时经 sideGroupsShown 合并）。
  // 分类和用户记忆文件夹里的子目录保持同名。
  // 没接记忆文件夹、从文件夹读的五格也都没东西：五个空标题合成一句说明。
  const folderMissing =
    rulesPath === '' &&
    skills.length === 0 &&
    mcp.length === 0 &&
    files.length === 0 &&
    rules.every((rule) => sectionOf(rule) === '');
  const folderMissingSection = (
    <div className="memory-side-section" data-testid="memory-folder-missing">
      <p className="memory-empty-line">
        记忆、经验、技能、外部工具和项目都放在记忆文件夹里，接上以后列在这里。
        <button type="button" className="link-btn" onClick={() => openSetting('memory.rulesPath')}>
          去右上角「设置」里选
        </button>
      </p>
    </div>
  );
  /** 一组文件夹列表此刻画什么：加载中画骨架，读完是空的才写「还没有」。 */
  const listViewOf = (count: number) =>
    folderListView({ listed: !loading, rulesPath, rulesListed, count });
  const sideGroups: Record<MemorySideGroup, ReactNode> = {
    便签: (
      <div className="memory-side-section">
        <div className="memory-side-title">
          <span>便签</span>
          <button
            className="link-btn"
            type="button"
            aria-label="新建便签"
            data-testid="memory-new"
            onClick={() => startNewBlock('', '')}
          >
            <span aria-hidden="true">+</span> 新建
          </button>
        </div>
        {loading ? <div className="memory-skeleton" /> : null}
        {!loading && visibleBlocks.length === 0 ? (
          <p className="memory-empty-line">
            {blocks.length === 0 ? '还没有便签' : `没有便签含「${query.trim()}」`}
          </p>
        ) : null}
        {visibleBlocks.map((block) => (
          <button
            className={`memory-item${selectedId === block.id ? ' is-active' : ''}`}
            type="button"
            key={block.id}
            data-testid="memory-page-block"
            data-block-id={block.id}
            onClick={() => selectBlock(block)}
          >
            <span className="memory-item-name">{block.label}</span>
            <span className="memory-item-meta">
              {scopeText(block, groupName, memberName)} · {clock(block.updatedAt)}
            </span>
          </button>
        ))}
      </div>
    ),
    通用记忆: (
      <div className="memory-side-section">
        <div className="memory-side-title">通用记忆</div>
        <label className="memory-isolate">
          <input
            type="checkbox"
            checked={loadRules}
            onChange={toggleLoadRules}
            data-testid="memory-load-rules"
          />
          新对话带上通用记忆
        </label>
        {listViewOf(1) === 'loading' ? <div className="memory-skeleton" /> : null}
        {listViewOf(1) === 'no-folder' ? (
          <p className="memory-empty-line">
            还没接上记忆文件夹，
            <button
              type="button"
              className="link-btn"
              data-testid="memory-pick-folder-setting"
              onClick={() => openSetting('memory.rulesPath')}
            >
              去右上角「设置」里选
            </button>
          </p>
        ) : null}
        {/* 核心记忆挪进「记忆」后仍放这一格、排最前；只写文件名，不挂「记忆」小标题 */}
        {ruleList(
          rules
            .filter((rule) => sectionOf(rule) === '')
            .map((rule) => (rule.isCore === true ? { ...rule, name: baseName(rule.name) } : rule)),
          '',
        )}
      </div>
    ),
    [FENG_PROMPT_GROUP]: (
      <div className="memory-side-section" data-testid="memory-feng-prompt">
        <div className="memory-side-title">{FENG_PROMPT_GROUP}</div>
        {FENG_PROMPT_ITEMS.map((item) => (
          <div className="memory-rule-item" key={item.name} data-testid="memory-feng-item">
            <button
              className="memory-rule-open"
              type="button"
              aria-current={fengSection === item.name ? 'true' : undefined}
              data-editable={isEditableFengSection(item.name) ? 'true' : 'false'}
              onClick={() => openFeng(item.name)}
            >
              <span>{item.name}</span>
              <small>{item.note}</small>
            </button>
          </div>
        ))}
        <button
          className="link-btn"
          type="button"
          aria-current={fengSection === FENG_PROMPT_PREVIEW ? 'true' : undefined}
          data-testid="memory-feng-preview"
          onClick={() => openFeng(FENG_PROMPT_PREVIEW)}
        >
          预览整份
        </button>
      </div>
    ),
    [MEMORY_RULES_DIR_NAME]: (() => {
      const items = rules.filter((rule) => sectionOf(rule) === MEMORY_RULES_DIR_NAME);
      return (
        <div className="memory-side-section" data-testid={`memory-dir-${MEMORY_RULES_DIR_NAME}`}>
          <div className="memory-side-title">{MEMORY_RULES_DIR_NAME}</div>
          {listViewOf(items.length) === 'empty' ? (
            <p className="memory-empty-line">「记忆」文件夹里还没有文件</p>
          ) : null}
          {ruleList(items, `${MEMORY_RULES_DIR_NAME}/`)}
        </div>
      );
    })(),
    [MEMORY_EXPERIENCE_DIR_NAME]: (() => {
      const items = rules.filter((rule) => sectionOf(rule) === MEMORY_EXPERIENCE_DIR_NAME);
      return (
        <div
          className="memory-side-section"
          data-testid={`memory-dir-${MEMORY_EXPERIENCE_DIR_NAME}`}
        >
          <div className="memory-side-title">{MEMORY_EXPERIENCE_DIR_NAME}</div>
          {listViewOf(items.length) === 'empty' ? (
            <p className="memory-empty-line">「经验」文件夹里还没有文件</p>
          ) : null}
          {ruleList(items, `${MEMORY_EXPERIENCE_DIR_NAME}/`)}
        </div>
      );
    })(),
    技能: (
      <div className="memory-side-section">
        <div className="memory-side-title">技能</div>
        {listViewOf(skills.length) === 'empty' ? (
          <p className="memory-empty-line">「技能」文件夹里还没有技能</p>
        ) : null}
        {skills.map((skill) => (
          <div className="memory-rule-item" key={skill.path} data-testid="memory-skill-item">
            <button
              className="memory-rule-open"
              type="button"
              title={skill.description}
              onClick={() =>
                void openDocument('project', skill.path).catch((cause) =>
                  setError(`没能打开这份文件：${messageOf(cause)}`),
                )
              }
            >
              <span>{skill.name}</span>
              <small>{skill.description}</small>
            </button>
          </div>
        ))}
      </div>
    ),
    '外部工具（MCP）': (
      <div className="memory-side-section" data-testid="memory-mcp">
        <div className="memory-side-title">外部工具（MCP）</div>
        {listViewOf(mcp.length) === 'empty' ? (
          <p className="memory-empty-line">「MCP」文件夹里还没有外部工具</p>
        ) : null}
        {mcp.map((entry) => (
          <div
            className="memory-rule-item memory-mcp-item"
            key={entry.file}
            title={mcpDetail(entry)}
            data-testid="memory-mcp-item"
            data-state={mcpState(entry)}
          >
            <span>{entry.name ?? entry.file}</span>
            <small>{mcpNote(entry)}</small>
          </div>
        ))}
      </div>
    ),
    [MEMORY_PROJECTS_DIR_NAME]: (
      <div className="memory-side-section">
        <div className="memory-side-title">{MEMORY_PROJECTS_DIR_NAME}</div>
        {groupByProject(files, MEMORY_PROJECTS_DIR_NAME).map((group) => {
          const buttons = group.items.map(({ item, label }) => (
            <button
              className="memory-project-item"
              type="button"
              key={item.path}
              title={item.name}
              data-testid="memory-page-file"
              onClick={() =>
                void openDocument('project', item.path).catch((cause) =>
                  setError(`没能打开这份文件：${messageOf(cause)}`),
                )
              }
            >
              {label}
            </button>
          ));
          // 每个项目一组、默认收起：几百份资料也只占几行，点开哪个项目看哪个。
          return group.project === '' ? (
            <Fragment key="">{buttons}</Fragment>
          ) : (
            <details className="memory-project-group" key={group.project}>
              <summary>
                <FoldLabel label={group.project} count={group.items.length} unit="份" />
              </summary>
              {buttons}
            </details>
          );
        })}
        {filesTruncated ? (
          <p className="memory-empty-line">资料太多，只列了一部分；别的用右边的全文搜索找</p>
        ) : null}
      </div>
    ),
  };

  return (
    <section className="memory-page" data-testid="memory-page" aria-label="记忆管理">
      {/* 和别的整页同一套页头（宿主 PageHead）：页名只写这一次，页动作在右，最右关闭。 */}
      <PageHead title="记忆管理" onClose={onBack} closeTestId="memory-back">
        <button
          className="btn"
          type="button"
          aria-expanded={panel === 'sync'}
          data-testid="memory-sync"
          onClick={() => togglePanel('sync')}
        >
          同步到其他 AI 应用
        </button>
        <button
          className="btn"
          type="button"
          aria-expanded={panel === 'check'}
          data-testid="memory-check"
          onClick={() => togglePanel('check')}
        >
          检查与建议
        </button>
        <button
          className="btn"
          type="button"
          aria-expanded={panel === 'settings'}
          data-testid="memory-settings"
          onClick={() => togglePanel('settings')}
        >
          设置
        </button>
        {/* 风系统提示词的一段有自己的「存好」，页头这个保存只管便签和文件，开着那段时不出 */}
        {fengSection !== null ? null : (
          <button
            className={submitBlocked ? 'btn' : 'btn btn-primary'}
            type="button"
            aria-disabled={submitBlocked}
            title={dirty ? undefined : '没有要保存的改动'}
            onClick={() => {
              if (submitBlocked) return;
              void (document === null ? saveBlock() : saveDocument());
            }}
            data-testid="memory-submit"
          >
            保存
          </button>
        )}
        {document === null && fengSection === null && currentBlock !== undefined && !isNewBlock ? (
          <button
            className="btn"
            type="button"
            aria-disabled={busy !== ''}
            onClick={() => {
              if (busy !== '') return;
              void deleteBlock();
            }}
            data-testid="memory-delete-note"
          >
            {deleteButtonText()}
          </button>
        ) : null}
      </PageHead>
      {carryParts === null ? null : (
        <div className="memory-tools" data-testid="memory-carry">
          <div className="memory-health">
            <div className="memory-actions">
              <span data-testid="memory-carry-summary">{carrySummary(carryParts)}</span>
              <button
                className="link-btn"
                type="button"
                aria-expanded={carryOpen}
                onClick={() => setCarryOpen(!carryOpen)}
              >
                {carryOpen ? '收起' : '展开看清单'}
              </button>
            </div>
            {carryOpen ? (
              <>
                <div className="memory-actions">
                  <label className="memory-field">
                    小组
                    <select
                      value={pick.groupId}
                      onChange={(event) => {
                        const group = groups.find((item) => item.id === event.target.value);
                        setCarryPick({
                          groupId: event.target.value,
                          memberId: group?.members[0]?.id ?? '',
                        });
                      }}
                    >
                      {groups.map((group) => (
                        <option key={group.id} value={group.id}>
                          {group.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="memory-field">
                    成员
                    <select
                      value={pick.memberId}
                      onChange={(event) =>
                        setCarryPick({ groupId: pick.groupId, memberId: event.target.value })
                      }
                    >
                      {(pickedGroup?.members ?? []).map((member) => (
                        <option key={member.id} value={member.id}>
                          {member.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <button
                    className="btn"
                    type="button"
                    aria-expanded={carryPreview}
                    onClick={() => setCarryPreview(!carryPreview)}
                    data-testid="memory-carry-preview"
                  >
                    {carryPreview ? '收起预览' : '预览第一条'}
                  </button>
                </div>
                <ul data-testid="memory-carry-rows">
                  {carryRows(carryParts).map((row) => (
                    <li key={row}>{row}</li>
                  ))}
                </ul>
                <p className="memory-hint">{CARRY_ASIDE}</p>
                <p className="memory-hint">{FENG_PROMPT_ASIDE}</p>
                {carryPreview ? (
                  <textarea
                    className="memory-editor-input"
                    readOnly
                    aria-label="下次新对话的第一条（只读预览）"
                    value={carryText}
                    rows={10}
                  />
                ) : null}
              </>
            ) : null}
          </div>
        </div>
      )}
      {carryNotice === null ? null : (
        <div className="memory-conflict-bar" role="status" data-testid="memory-carry-notice">
          {carryNotice.text}
          {carryNotice.offerEnable && !loadRules ? (
            <button className="link-btn" type="button" onClick={toggleLoadRules}>
              打开
            </button>
          ) : null}
        </div>
      )}
      {conflictDocument !== null ? (
        <div className="memory-conflict-bar" role="alert" data-testid="memory-conflict">
          {SAVE_CONFLICT_TEXT}
          <button
            className="link-btn"
            type="button"
            aria-expanded={conflictDiff}
            onClick={() => setConflictDiff(!conflictDiff)}
          >
            {conflictDiff ? '收起差别' : '看两边差别'}
          </button>
          <button
            className="link-btn"
            type="button"
            onClick={() => {
              // 手上没存的留在编辑框下面，带「复制」，离开这份文件前一直在。
              if (documentDraft !== conflictDocument.content) setUnsaved(documentDraft);
              setDocument(conflictDocument);
              setDocumentDraft(conflictDocument.content);
              setConflictDocument(null);
              setConflictDiff(false);
            }}
          >
            换成最新版
          </button>
          <button
            className="link-btn"
            type="button"
            onClick={() => {
              setConflictDocument(null);
              setConflictDiff(false);
            }}
          >
            先不换
          </button>
        </div>
      ) : null}
      {conflictDocument !== null && conflictDiff ? (
        <DiffView
          lines={lineDiff(documentDraft, conflictDocument.content)}
          caption="你的（−）和最新的（+）"
        />
      ) : null}
      {blockConflict !== null ? (
        <div className="memory-conflict-bar" role="alert" data-testid="memory-block-conflict">
          {SAVE_CONFLICT_TEXT}
          <button
            className="link-btn"
            type="button"
            aria-expanded={conflictDiff}
            onClick={() => setConflictDiff(!conflictDiff)}
          >
            {conflictDiff ? '收起差别' : '看两边差别'}
          </button>
          <button
            className="link-btn"
            type="button"
            onClick={() => {
              const mine = draft?.content ?? '';
              selectBlock(blockConflict);
              if (mine !== blockConflict.content) setUnsaved(mine);
              setConflictDiff(false);
            }}
          >
            换成最新版
          </button>
        </div>
      ) : null}
      {blockConflict !== null && conflictDiff ? (
        <DiffView
          lines={lineDiff(draft?.content ?? '', blockConflict.content)}
          caption="你的（−）和最新的（+）"
        />
      ) : null}
      {confirmClear && document !== null ? (
        <div className="memory-conflict-bar" role="alert" data-testid="memory-clear-confirm">
          {clearConfirmText(document.name)}
          <button className="link-btn" type="button" onClick={() => void saveDocument(true)}>
            清空并保存
          </button>
          <button className="link-btn" type="button" onClick={() => setConfirmClear(false)}>
            先不清空
          </button>
        </div>
      ) : null}
      {deletedNote !== null ? (
        <div className="memory-conflict-bar" role="status" data-testid="memory-deleted-note">
          {deletedNoticeText(deletedNote.label)}
          <button
            className="link-btn"
            type="button"
            aria-disabled={busy !== ''}
            onClick={() => {
              if (busy !== '') return;
              void restoreDeleted();
            }}
          >
            撤回
          </button>
          <button className="link-btn" type="button" onClick={() => setDeletedNote(null)}>
            关上
          </button>
        </div>
      ) : null}
      {error !== '' ? (
        <div className="memory-error-bar" role="alert" data-testid="memory-error">
          {error}
        </div>
      ) : null}
      <div className="memory-page-grid">
        <aside className="memory-page-left" aria-label="记忆文件夹">
          <div className="memory-side-title">记忆文件夹里有什么</div>
          <label className="memory-search-field">
            <Icon name="search" small />
            <input
              className="memory-side-search"
              type="search"
              aria-label="搜索便签"
              placeholder="搜索便签"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              data-testid="memory-page-search"
            />
          </label>
          {sideGroupsShown(folderMissing).map((name) => (
            <Fragment key={name}>
              {name === MEMORY_FOLDER_MISSING ? folderMissingSection : sideGroups[name]}
            </Fragment>
          ))}
        </aside>

        <main className="memory-sheet" aria-label="当前内容" onKeyDown={saveOnKey}>
          {nothingOpen ? null : (
            <div className="memory-sheet-head">
              <div className="memory-sheet-title">
                <h2>{editorTitle}</h2>
                <p>{editorMeta}</p>
              </div>
              {currentBlock !== undefined && currentBlock.version > 1 ? (
                confirmUndo ? (
                  <div className="memory-undo-confirm" role="group" aria-label="确认回到上一版">
                    <span>
                      {dirty
                        ? '现在的内容会换成上一版，手上没存的改动也会丢掉'
                        : '现在的内容会换成上一版'}
                    </span>
                    <button
                      className="link-btn"
                      type="button"
                      disabled={busy !== ''}
                      data-testid="memory-undo-confirm"
                      onClick={() => void undoBlock()}
                    >
                      确认回到上一版
                    </button>
                    <button
                      className="link-btn"
                      type="button"
                      onClick={() => setConfirmUndo(false)}
                    >
                      不改
                    </button>
                  </div>
                ) : (
                  <button
                    className="link-btn"
                    type="button"
                    disabled={busy !== ''}
                    data-testid="memory-undo"
                    onClick={() => setConfirmUndo(true)}
                  >
                    回到上一版…
                  </button>
                )
              ) : null}
            </div>
          )}
          {panel === 'check' ? (
            <MemoryCheckTools
              bridge={bridge}
              state={tools}
              onOpenSetting={openSetting}
              onSuggest={(text, label) => {
                startNewBlock(label, text);
                setNotice('已把建议填进新便签，确认后点「保存」');
              }}
            />
          ) : null}
          {panel === 'sync' ? <MemorySyncTools bridge={bridge} state={tools} /> : null}
          {panel === 'settings' ? (
            <section className="memory-settings" aria-label="记忆的设置">
              <PluginSettings />
            </section>
          ) : null}
          {fengSection !== null ? (
            <FengPromptPane key={fengSection} section={fengSection} />
          ) : draft === null && document === null ? (
            <div className="memory-sheet-empty">
              <div className="memory-sheet-empty-text">
                <h2>还没有打开内容</h2>
                <p>从左边选一条便签或一份文件，也可以新建便签。</p>
              </div>
            </div>
          ) : (
            <>
              {isNewBlock ? (
                <label className="memory-new-label">
                  名称
                  <input
                    className="settings-control"
                    value={draft.label}
                    placeholder="例如 工作习惯"
                    data-testid="memory-label"
                    onChange={(event) => setDraft({ ...draft, label: event.target.value })}
                  />
                </label>
              ) : null}
              {readable ? (
                <div className="memory-read-bar" role="group" aria-label="看文件的方式">
                  <button
                    type="button"
                    className="link-btn"
                    aria-pressed={reading}
                    data-testid="memory-read"
                    onClick={() => setEditingPath('')}
                  >
                    看排版
                  </button>
                  <button
                    type="button"
                    className="link-btn"
                    aria-pressed={!reading}
                    data-testid="memory-edit"
                    onClick={() => setEditingPath(document?.path ?? '')}
                  >
                    编辑原文
                  </button>
                </div>
              ) : null}
              {reading ? (
                <article className="memory-doc-read" data-testid="memory-doc-read" tabIndex={0}>
                  {currentContent.trim() === '' ? (
                    <p className="memory-doc-read-empty">
                      这份文件还是空的，点「编辑原文」写点什么
                    </p>
                  ) : (
                    <ReadView text={currentContent} />
                  )}
                </article>
              ) : (
                <textarea
                  ref={editorRef}
                  className="memory-editor-input"
                  aria-label="正文内容"
                  data-testid="memory-doc-content"
                  // 便签正文空着时也看得出这里能直接打字（走查 84）
                  placeholder={document === null ? '在这里写便签正文' : undefined}
                  value={currentContent}
                  onChange={(event) => setCurrentContent(event.target.value)}
                />
              )}
              <div className="memory-statusbar">
                <span>
                  <span className="num" data-testid="memory-line-count">
                    {lineCount} 行
                  </span>
                  {' · '}
                  {dirty ? '有改动还没保存' : '没有要保存的改动'}
                </span>
                <span role="status" data-testid="memory-notice">
                  {busy !== '' ? busy : notice}
                </span>
              </div>
              {unsaved === null ? null : (
                <div className="memory-health" data-testid="memory-unsaved">
                  <div className="memory-actions">
                    <strong>你刚才没存上的内容</strong>
                    <button
                      className="link-btn"
                      type="button"
                      onClick={() => {
                        void navigator.clipboard.writeText(unsaved).then(
                          () => setNotice('已复制'),
                          () => setError('没能复制，手动选中下面的字复制'),
                        );
                      }}
                    >
                      复制
                    </button>
                  </div>
                  <textarea
                    className="memory-editor-input"
                    readOnly
                    aria-label="你刚才没存上的内容"
                    value={unsaved}
                    rows={6}
                  />
                </div>
              )}
            </>
          )}
        </main>

        <button
          ref={railRef}
          type="button"
          className="memory-page-rail"
          aria-expanded={sideOpen}
          aria-controls="memory-page-right"
          data-testid="memory-side-rail"
          onClick={() => setSideOpen(!sideOpen)}
        >
          <span className="rail-icon" aria-hidden="true">
            <Icon name="list" />
          </span>
          <span className="rail-text">篇幅与搜索</span>
        </button>
        <div
          className="memory-page-overlay"
          hidden={!sideOpen}
          onClick={() => setSideOpen(false)}
        />
        <aside
          id="memory-page-right"
          className="memory-page-right"
          data-open={sideOpen ? 'true' : 'false'}
          aria-label="篇幅与搜索"
        >
          {/* 篇幅只对便签有：开着别的文件时整块不出，不写「打开一条便签才显示」（走查 84）。 */}
          {draft === null ? null : (
            <>
              <div className="memory-side-title">篇幅</div>
              <CapacityRow
                label={draft.label || '未命名'}
                content={draft.content}
                capacity={capacity}
              />
            </>
          )}
          <div className="memory-side-title">全文搜索</div>
          <div className="memory-fullsearch">
            <label className="memory-search-field">
              <Icon name="search" small />
              <input
                className="memory-side-search"
                type="search"
                aria-label="全文搜索项目文件"
                placeholder="搜项目文件正文"
                value={fullQuery}
                onChange={(event) => setFullQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (searchesOnKey(event.key, event.nativeEvent.isComposing)) void search();
                }}
              />
            </label>
            <button
              className="btn"
              type="button"
              onClick={() => void search()}
              disabled={busy !== ''}
              data-testid="memory-full-search"
            >
              搜索
            </button>
          </div>
          {searchSummary.empty === null ? null : (
            <div className="memory-search-empty" data-testid="memory-search-empty">
              <p className="memory-empty-line" role="status">
                {searchSummary.empty}
              </p>
              <p className="memory-empty-line">{SEARCH_SCOPE_TEXT}</p>
              <button
                className="link-btn"
                type="button"
                onClick={() => {
                  setFullQuery('');
                  setHits([]);
                  setSearchedQuery(null);
                }}
              >
                清空
              </button>
            </div>
          )}
          <ul className="memory-search-hits" data-testid="memory-search-hits">
            {hits.map((hit) => (
              <li key={`${hit.path}:${hit.line}`}>
                <button
                  className="link-btn"
                  type="button"
                  onClick={() =>
                    void openDocument('project', hit.path).then(() => {
                      setSideOpen(false);
                      const area = window.document.querySelector<HTMLTextAreaElement>(
                        '[data-testid="memory-doc-content"]',
                      );
                      if (area !== null) {
                        const offset =
                          area.value
                            .split(/\r?\n/)
                            .slice(0, hit.line - 1)
                            .join('\n').length + (hit.line > 1 ? 1 : 0);
                        area.focus();
                        area.setSelectionRange(
                          offset,
                          Math.min(offset + hit.lineText.length, area.value.length),
                        );
                      }
                    })
                  }
                >
                  <span title={hit.name}>{baseName(hit.name)}</span> · 第 {hit.line} 行：
                  {hit.lineText}
                </button>
              </li>
            ))}
          </ul>
          {searchSummary.capped === null ? null : (
            <p className="memory-empty-line" data-testid="memory-search-capped">
              {searchSummary.capped}
            </p>
          )}
          <div className="memory-side-title">修改记录</div>
          {document !== null ? (
            fileVersions.length === 0 ? (
              <p className="memory-empty-line">这份还没有旧版：经记忆页保存过才会留</p>
            ) : (
              <ol className="memory-change-list" data-testid="memory-file-versions">
                {fileVersions.map((version) => (
                  <li key={version.versionId} className="memory-change">
                    <span className="memory-change-head">
                      <span className="num">{clock(version.createdAt)}</span>
                      <span>{fileVersionSummary(version)}</span>
                    </span>
                    {version.excerpt === '' ? null : (
                      <code className="memory-change-line">{version.excerpt}</code>
                    )}
                    <span className="memory-actions">
                      <button
                        className="link-btn"
                        type="button"
                        aria-expanded={versionDiff?.versionId === version.versionId}
                        disabled={busy !== ''}
                        onClick={() => void showVersionDiff(version.versionId)}
                      >
                        {versionDiff?.versionId === version.versionId ? '收起差别' : '看差别'}
                      </button>
                      {confirmVersion === version.versionId ? (
                        <>
                          <span className="memory-hint">{RESTORE_VERSION_CONFIRM}</span>
                          <button
                            className="link-btn"
                            type="button"
                            disabled={busy !== ''}
                            onClick={() => void restoreVersion(version.versionId)}
                          >
                            确认回去
                          </button>
                          <button
                            className="link-btn"
                            type="button"
                            onClick={() => setConfirmVersion('')}
                          >
                            不回了
                          </button>
                        </>
                      ) : (
                        <button
                          className="link-btn"
                          type="button"
                          disabled={busy !== ''}
                          onClick={() => setConfirmVersion(version.versionId)}
                        >
                          回到这一版…
                        </button>
                      )}
                    </span>
                    {versionDiff?.versionId === version.versionId ? (
                      <DiffView lines={versionDiff.lines} caption="这一版（−）和现在的（+）" />
                    ) : null}
                  </li>
                ))}
              </ol>
            )
          ) : changes.length === 0 ? (
            <p className="memory-empty-line">
              {currentBlock === undefined ? '选一条便签看它的修改记录' : '还没有改动'}
            </p>
          ) : (
            <ol className="memory-change-list" data-testid="memory-changes">
              {[...changes]
                .sort((left, right) => right.version - left.version)
                .slice(0, 20)
                .map((change) => (
                  <li key={change.id} className="memory-change">
                    <span className="memory-change-head">
                      <span className="num">{clock(change.createdAt)}</span>
                      <strong>{actorText(change.actor, memberName)}</strong>
                      <span>{changeSummary(change)}</span>
                      <span className="memory-change-version num">第 {change.version} 版</span>
                    </span>
                    {changedLine(change) === '' ? null : (
                      <code className="memory-change-line">{changedLine(change)}</code>
                    )}
                  </li>
                ))}
            </ol>
          )}
        </aside>
      </div>
    </section>
  );
}
