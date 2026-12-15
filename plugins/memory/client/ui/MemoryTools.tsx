import { useEffect, useRef, useState } from 'react';
import type { MemoryClientStatus } from './model';
import {
  dropSuggestion,
  pushRemoteNow,
  refreshClients,
  refreshSessions,
  saveRemoteSettings,
  setRemoteDraft,
  type MemoryBridge,
  type MemoryUiState,
} from './session';
import { RemoteSyncPanel } from './RemoteSync';
import { autoRecordLine } from './memory-auto-record-text';
import { memoryHash } from './memory-hash';
import { SYNC_CLIENTS_EXPLAIN, syncedLine, type SyncedLine } from './memory-sync-text';
import { baseName, EMPTY_WORKSPACE_STORE, messageOf, useService, useStore, WORKSPACE } from '@host';

function clock(value: number): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '—';
  return `${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

function SyncedText({ line }: { readonly line: SyncedLine }) {
  if (line.kind === 'clients') return <>{line.text}</>;
  return (
    <>
      已同步到 <span title={line.path}>{baseName(line.path)}</span>
    </>
  );
}

/** Magpie 给的分类多是英文词：认得的换成中文，本来就是中文的照写，认不得的不显示。 */
const MAGPIE_KIND_TEXT: Readonly<Partial<Record<string, string>>> = {
  preference: '偏好',
  fact: '事实',
  rule: '规矩',
  correction: '纠正',
  habit: '习惯',
  profile: '个人情况',
  project: '项目',
  instruction: '要求',
  feedback: '反馈',
};

function kindText(kind: string): string {
  const mapped = MAGPIE_KIND_TEXT[kind.trim().toLowerCase()];
  if (mapped !== undefined) return mapped;
  return /\p{Script=Han}/u.test(kind) ? kind.trim() : '';
}

/** 建议里的一句话太长时，读屏名只取开头一段，够分清是哪一条。 */
function brief(text: string): string {
  const flat = text.replace(/\s+/gu, ' ').trim();
  return flat.length > 20 ? `${flat.slice(0, 20)}…` : flat;
}

/** 旧版存在 localStorage 的忽略编号只搬一次，之后由插件按数据文件夹保存。 */
const REPEATED_CONCLUSION_IGNORE_KEY = 'feng.memory.ignoredRepeatedConclusions';

function readLegacyIgnoredConclusions(raw: string): readonly string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((id): id is string => typeof id === 'string' && id.trim() !== '')
      : [];
  } catch {
    return [];
  }
}

/**
 * 「检查」展开的结果：规则体检（每处能定位到原文那一行）、对话复查（几个对话反复说的结论，点了才记）、
 * Magpie 的待确认建议（只读，点了才记）。三样都不自动改记忆。
 */
export function MemoryCheckTools({
  bridge,
  state,
  onSuggest,
  onOpenSetting,
}: {
  readonly bridge: MemoryBridge;
  readonly state: MemoryUiState;
  /** 把一条建议填进新便签，由记忆页打开编辑，确认后再提交。 */
  readonly onSuggest: (text: string, label: string) => void;
  /** 打开记忆页右上角「设置」并定位到那一项。 */
  readonly onOpenSetting?: (key: string) => void;
}) {
  const workspace = useService(WORKSPACE);
  const sessions = useStore(workspace?.store ?? EMPTY_WORKSPACE_STORE, (data) => data.sessions);
  // 出处写对话标题；对话删了、查不到标题的写时刻，不露一长串对话编号。
  const sourceText = (source: { readonly sessionId: string; readonly at: number }): string => {
    const title = sessions.find((session) => session.id === source.sessionId)?.title ?? '';
    return title === '' ? `${clock(source.at)} 的对话` : `「${title}」（${clock(source.at)}）`;
  };
  const migrated = useRef(false);
  useEffect(() => {
    if (migrated.current) return;
    migrated.current = true;
    let raw: string | null;
    try {
      raw = window.localStorage.getItem(REPEATED_CONCLUSION_IGNORE_KEY);
    } catch {
      return;
    }
    if (raw === null) return;
    const ids = readLegacyIgnoredConclusions(raw);
    const finish = () => {
      try {
        window.localStorage.removeItem(REPEATED_CONCLUSION_IGNORE_KEY);
      } catch {
        // 旧键删不掉也不影响插件里的记录；下次打开再试。
      }
    };
    if (ids.length === 0) {
      finish();
      return;
    }
    void Promise.resolve()
      .then(() => bridge.command({ op: 'ignoreRepeatedConclusion', suggestionIds: ids }))
      .then(finish)
      .catch(() => {
        migrated.current = false;
      });
  }, [bridge]);

  const ignore = (id: string): void => {
    dropSuggestion(id);
    void Promise.resolve()
      .then(() => bridge.command({ op: 'ignoreRepeatedConclusion', suggestionId: id }))
      .then(() => refreshSessions())
      .catch(() => undefined);
  };
  const suggestions = state.review?.suggestions ?? [];

  return (
    <div className="memory-tools" data-testid="memory-check-tools">
      {state.actionError !== '' ? (
        <p className="memory-action-error is-error" role="alert">
          {state.actionError}
        </p>
      ) : null}
      <section className="memory-health" data-testid="memory-health-report" aria-live="polite">
        {state.health === null ? (
          <strong>{state.healthLoading ? '正在做规则体检…' : '还没做规则体检'}</strong>
        ) : (
          <>
            <strong>
              规则体检：{state.health.summary.errors} 个问题、{state.health.summary.warnings}{' '}
              个提醒、{state.health.summary.info} 条建议
            </strong>
            {state.health.issues.length === 0 ? (
              <p>没有发现重复、字数过多、密钥残留或文件位置问题。</p>
            ) : null}
            <ul>
              {state.health.issues.map((issue, index) => (
                <li key={`${issue.code}-${issue.blockId ?? index}`} data-severity={issue.severity}>
                  {issue.message}
                  {(issue.locations ?? (issue.location === undefined ? [] : [issue.location])).map(
                    (place) => (
                      <button
                        key={`${place.file}:${place.line}`}
                        type="button"
                        className="link-btn memory-locate"
                        onClick={() => {
                          window.location.hash = memoryHash('rule', place.file, place.line);
                        }}
                      >
                        定位到 {baseName(place.file)} 第 {place.line} 行
                      </button>
                    ),
                  )}
                </li>
              ))}
            </ul>
          </>
        )}
      </section>
      <section className="memory-health" data-testid="memory-session-report" aria-live="polite">
        {state.review === null ? (
          <strong>{state.reviewLoading ? '正在复查对话…' : '还没复查对话'}</strong>
        ) : (
          <>
            <strong>
              对话复查：看了 {state.review.sessionsScanned} 个对话，发现{' '}
              {state.review.issues.length} 条提醒
            </strong>
            {state.review.issues.length === 0 ? <p>没有发现明显出错或太长的对话。</p> : null}
            <ul>
              {state.review.issues.map((issue, index) => (
                <li
                  key={`${issue.code}-${issue.sessionId ?? index}`}
                  data-severity={issue.severity}
                >
                  {issue.message}
                </li>
              ))}
            </ul>
            {suggestions.length > 0 ? (
              <div className="memory-suggestions">
                <strong>反复出现的结论，你点了才记</strong>
                {suggestions.map((suggestion) => (
                  <div key={suggestion.id} className="memory-suggestion">
                    <span>
                      {suggestion.text}（{suggestion.count} 个对话）
                      <span className="memory-suggestion-sources">
                        出自 {suggestion.sessions.map(sourceText).join('、')}
                      </span>
                    </span>
                    <span className="memory-actions">
                      <button
                        className="ctl"
                        type="button"
                        aria-label={`记为便签：${brief(suggestion.text)}`}
                        onClick={() => onSuggest(suggestion.text, suggestion.suggestedLabel)}
                      >
                        记为便签
                      </button>
                      <button
                        className="ctl"
                        type="button"
                        aria-label={`忽略建议：${brief(suggestion.text)}`}
                        data-testid="memory-suggestion-ignore"
                        onClick={() => ignore(suggestion.id)}
                      >
                        忽略
                      </button>
                    </span>
                  </div>
                ))}
              </div>
            ) : null}
          </>
        )}
      </section>
      <section className="memory-health" data-testid="memory-auto-record" aria-live="polite">
        <strong>{autoRecordLine(state.autoRecord)}</strong>
      </section>
      <section className="memory-health" data-testid="memory-magpie-report" aria-live="polite">
        {state.magpieOff ? (
          <>
            <strong>Magpie 建议没开</strong>
            <p>
              要看 Magpie 里等你确认的记忆，在记忆页右上角「设置」里打开「接入 Magpie 记忆」。
              {onOpenSetting === undefined ? null : (
                <button
                  type="button"
                  className="link-btn"
                  data-testid="memory-magpie-setting"
                  onClick={() => onOpenSetting('memory.magpieEnabled')}
                >
                  去打开
                </button>
              )}
            </p>
          </>
        ) : state.magpie === null ? (
          <strong>{state.magpieLoading ? '正在读 Magpie 建议…' : '还没读 Magpie 建议'}</strong>
        ) : (
          <>
            <strong>Magpie 待确认建议：{state.magpie.length} 条</strong>
            {state.magpie.length === 0 ? <p>没有待确认记忆。</p> : null}
            {state.magpie.map((candidate) => (
              <div key={candidate.id} className="memory-suggestion">
                <span>
                  {candidate.text}
                  {kindText(candidate.kind) === '' ? '' : `（${kindText(candidate.kind)}）`}
                </span>
                <button
                  className="ctl"
                  type="button"
                  aria-label={`记为便签：${brief(candidate.text)}`}
                  onClick={() => onSuggest(candidate.text, candidate.text.slice(0, 24))}
                >
                  记为便签
                </button>
              </div>
            ))}
          </>
        )}
      </section>
    </div>
  );
}

/** 「同步」展开的：同步到哪些 AI 客户端、上次同步每一步的结果、远程仓库。 */
export function MemorySyncTools({
  bridge,
  state,
}: {
  readonly bridge: MemoryBridge;
  readonly state: MemoryUiState;
}) {
  const [clientError, setClientError] = useState('');
  const toggleClient = async (id: MemoryClientStatus['id']): Promise<void> => {
    const selected = state.clients.filter((client) => client.selected).map((client) => client.id);
    const next = selected.includes(id) ? selected.filter((item) => item !== id) : [...selected, id];
    setClientError('');
    try {
      await bridge.patchSettings({ 'memory.syncClients': next });
      refreshClients();
    } catch (error: unknown) {
      setClientError(`没能改要同步的 AI 应用：${messageOf(error)}。再勾一次试试`);
    }
  };
  return (
    <div className="memory-tools" data-testid="memory-sync-tools">
      {state.actionError !== '' ? (
        <p className="memory-action-error is-error" role="alert">
          {state.actionError}
        </p>
      ) : null}
      {state.notice !== '' ? <p className="memory-hint">{state.notice}</p> : null}
      <section className="memory-health" data-testid="memory-clients">
        <strong>同步到其他 AI 应用</strong>
        <p>{SYNC_CLIENTS_EXPLAIN}</p>
        {state.clients.map((client) => (
          <label key={client.id} className="memory-client">
            <input
              type="checkbox"
              checked={client.selected}
              disabled={!client.installed}
              onChange={() => void toggleClient(client.id)}
            />
            <span>
              {client.label} · {client.installed ? '已安装' : '未安装'}
            </span>
          </label>
        ))}
        {clientError !== '' ? <p role="alert">{clientError}</p> : null}
      </section>
      {state.sync?.status === 'error' ? (
        <p className="memory-action-error is-error" role="alert" data-testid="memory-sync-error">
          {state.sync.error}
        </p>
      ) : null}
      {state.sync?.status === 'synced' ? (
        <p className="memory-hint" data-testid="memory-sync-ok">
          <SyncedText line={syncedLine(state.sync.path)} />
        </p>
      ) : null}
      {state.sync?.steps !== undefined && state.sync.steps.length > 0 ? (
        <section className="memory-health" data-testid="memory-local-sync" aria-live="polite">
          <strong>本机同步步骤</strong>
          <ol className="memory-remote-steps" data-testid="memory-local-sync-steps">
            {state.sync.steps.map((step) => (
              <li key={step.id} data-step={step.id} data-status={step.status}>
                <span className="memory-remote-step-name">{step.label}</span>
                <span>{step.message}</span>
                {step.hint === undefined ? null : (
                  <span className="memory-remote-fix">{step.hint}</span>
                )}
              </li>
            ))}
          </ol>
        </section>
      ) : null}
      <RemoteSyncPanel
        url={state.remoteUrl}
        auto={state.remoteAuto}
        loading={state.remoteLoading}
        result={state.remoteSync}
        error={state.remoteError}
        onUrlChange={(url) => setRemoteDraft(url, state.remoteAuto)}
        onAutoChange={(auto) => setRemoteDraft(state.remoteUrl, auto)}
        onSave={saveRemoteSettings}
        onPush={pushRemoteNow}
      />
    </div>
  );
}
