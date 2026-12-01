import { useEffect, useRef, useState } from 'react';
import type { MemoryClientStatus } from './model';
import {
  pushRemoteNow,
  refreshClients,
  refreshSessions,
  saveRemoteSettings,
  setRemoteDraft,
  type MemoryBridge,
  type MemoryUiState,
} from './session';
import { RemoteSyncPanel } from './RemoteSync';
import { memoryHash } from './memory-hash';
import { baseName } from '../../host/kit/format';

function clock(value: number): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '—';
  return `${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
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
}: {
  readonly bridge: MemoryBridge;
  readonly state: MemoryUiState;
  /** 把一条建议填进新记忆，由记忆页打开编辑，确认后再提交。 */
  readonly onSuggest: (text: string, label: string) => void;
}) {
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
          <strong>{state.healthLoading ? '规则体检中…' : '规则体检还没跑'}</strong>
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
          <strong>{state.reviewLoading ? '对话复查中…' : '对话复查还没跑'}</strong>
        ) : (
          <>
            <strong>
              对话复查：读了 {state.review.sessionsScanned} 份，发现 {state.review.issues.length}{' '}
              条提醒
            </strong>
            {state.review.issues.length === 0 ? <p>没有发现明显的工具失败或超长对话。</p> : null}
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
                        {/* 对话编号多是一长串，露前 8 位够认，时刻帮着对上是哪一次。 */}
                        出自{' '}
                        {suggestion.sessions
                          .map((source) => `${source.sessionId.slice(0, 8)}（${clock(source.at)}）`)
                          .join('、')}
                      </span>
                    </span>
                    <span className="memory-actions">
                      <button
                        className="ctl"
                        type="button"
                        onClick={() => onSuggest(suggestion.text, suggestion.suggestedLabel)}
                      >
                        记为记忆
                      </button>
                      <button
                        className="ctl"
                        type="button"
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
      <section className="memory-health" data-testid="memory-magpie-report" aria-live="polite">
        {state.magpieOff ? (
          <>
            <strong>Magpie 建议没开</strong>
            <p>要看 Magpie 里等你确认的记忆，到设置的「记忆」里打开「接入 Magpie 记忆」。</p>
          </>
        ) : state.magpie === null ? (
          <strong>{state.magpieLoading ? '正在读 Magpie 建议…' : 'Magpie 建议还没读'}</strong>
        ) : (
          <>
            <strong>Magpie 待确认建议：{state.magpie.length} 条</strong>
            {state.magpie.length === 0 ? <p>没有待确认记忆。</p> : null}
            {state.magpie.map((candidate) => (
              <div key={candidate.id} className="memory-suggestion">
                <span>
                  {candidate.text}（{candidate.kind}）
                </span>
                <button
                  className="ctl"
                  type="button"
                  onClick={() => onSuggest(candidate.text, candidate.text.slice(0, 24))}
                >
                  记为记忆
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
    } catch {
      setClientError('客户端勾选没存上，请重试');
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
        <strong>同步到 AI 客户端</strong>
        <p>勾选的客户端在保存记忆后更新托管的那一块；没勾的一个字都不改。</p>
        {state.clients.map((client) => (
          <label key={client.id} className="memory-client">
            <input
              type="checkbox"
              checked={client.selected}
              disabled={!client.installed}
              onChange={() => void toggleClient(client.id)}
            />
            <span>
              {client.label} · {client.installed ? '已安装' : '没装'}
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
          已同步到 {state.sync.path}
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
