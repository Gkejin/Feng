import { whenText } from '@host';
import {
  cleanAll,
  cleanCli,
  cleanSelected,
  setSelectedAll,
  toggleSelected,
  useCleanup,
} from './session';
import type { CleanupSession } from './session';
import {
  cleanableCount,
  cleanedText,
  cliLabel as labelOf,
  groupKept,
  keptText,
  summarize,
  summaryText,
} from './summary';

function cliLabel(row: CleanupSession): string {
  return labelOf(row.cli);
}

/** 最后活动时间用全软件同一种写法（@host 的 whenText），绝不露 ISO 原样。 */
function formatWhen(row: CleanupSession): string {
  const raw = row.lastModified !== '' ? row.lastModified : row.registeredAt;
  const at = raw === '' ? Number.NaN : new Date(raw).getTime();
  return Number.isNaN(at) ? '—' : whenText(at) || '—';
}

/** 大小只写 KB / MB；0 字节写「0 KB」，单写「空」挨着时间像没读到。 */
function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes < 1024 * 1024) return Math.max(1, Math.round(bytes / 1024)) + ' KB';
  return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
}

/**
 * 插件中心「清理帮手对话」详情里的设置（走查 60 搬出设置页；标题由详情页给）：
 * 先按程序各一行汇总，有能删的才给那一行一个「全部删除」只删这一家的（没得删不摆一个灰按钮），
 * 下面一个「全部删除（N 条）」删全部成员的，点一次就清干净；
 * 清完按程序说能不能还原，留下的按原因数条数。原来一条一行的表收进默认收起的「按条挑」。
 * Claude 和你自己跟风聊的对话根本不进这里。
 */
export function SessionCleanupPanel() {
  const state = useCleanup();
  const count = state.sessions.length;
  const selected = state.selected.length;
  const allSelected = count > 0 && selected === count;
  const summary = summarize(state.sessions);
  const total = cleanableCount(state.sessions);
  const kept = keptText(groupKept(state.lastKept));
  return (
    <section className="settings-group" data-group="辅助蜂群对话" data-testid="s04-session-cleanup">
      <p className="s04-note">
        只列派活时风、Antigravity、Marvis 开的对话；你自己跟风聊的、Claude 的对话不列也不碰。
      </p>
      {summary.length > 0 ? (
        <div className="settings-group-fields">
          {summary.map((row) => (
            <div
              className="settings-group-row settings-field s04-summary-row"
              key={row.cli}
              data-testid="s04-summary-row"
              data-cli={row.cli}
            >
              <span className="s04-row-name">{row.label}</span>
              <span className="s04-summary-end">
                <span className="s04-row-size">{summaryText(row)}</span>
                {row.cleanable === 0 ? null : (
                  <button
                    type="button"
                    className="s04-btn is-danger"
                    data-testid="s04-clean-cli"
                    aria-label={`删除${row.label}的全部帮手对话`}
                    disabled={state.cleaning}
                    onClick={() => void cleanCli(row.cli)}
                  >
                    全部删除
                  </button>
                )}
              </span>
            </div>
          ))}
        </div>
      ) : null}
      <div className="s04-toolbar s04-clean-all-bar">
        <button
          type="button"
          className="btn btn-primary"
          data-testid="s04-clean-all"
          disabled={total === 0 || state.cleaning}
          onClick={() => void cleanAll()}
        >
          {state.cleaning ? '正在清理…' : `全部删除（${String(total)} 条）`}
        </button>
        {/* 列表读不到时只报读不到：没读到不等于没有 */}
        {!state.loading && !state.cleaning && total === 0 && state.error === '' ? (
          <span className="s04-count">没有可清理的帮手对话</span>
        ) : null}
      </div>
      {state.loading ? <p className="s04-hint">对话列表加载中…</p> : null}
      {state.lastDeleted.length > 0 ? (
        <p className="s04-done" role="status" data-testid="s04-cleaned">
          {cleanedText(state.lastDeleted)}
        </p>
      ) : null}
      {kept === '' ? null : (
        <p className="s04-kept" data-testid="s04-kept">
          {kept}
        </p>
      )}
      {state.error !== '' ? (
        <p className="s04-error" role="alert" data-testid="s04-error">
          {state.error}
        </p>
      ) : null}
      <details className="s04-pick" data-testid="s04-pick">
        <summary>按条挑</summary>
        <div className="s04-toolbar">
          <span className="s04-count" data-testid="s04-count">
            共 {count} 条
          </span>
          <div className="s04-actions">
            <button
              type="button"
              className="s04-btn"
              data-testid="s04-select-all"
              disabled={count === 0 || state.cleaning}
              onClick={() => setSelectedAll(!allSelected)}
            >
              {allSelected ? '取消全选' : '全选'}
            </button>
            <button
              type="button"
              className="s04-btn is-danger"
              data-testid="s04-clean-selected"
              disabled={selected === 0 || state.cleaning}
              onClick={() => void cleanSelected(state.selected)}
            >
              {state.cleaning
                ? '正在清理…'
                : selected === 0
                  ? '清理选中的'
                  : `清理选中的 ${selected} 条`}
            </button>
          </div>
        </div>
        <div className="settings-group-fields">
          {state.sessions.map((row) => (
            <div
              className="settings-group-row settings-field s04-row"
              key={row.id}
              data-testid="s04-session-row"
            >
              <label className="s04-row-label">
                <input
                  type="checkbox"
                  checked={state.selected.includes(row.id)}
                  onChange={() => toggleSelected(row.id)}
                  aria-label={`选中「${cliLabel(row)}」${formatWhen(row)} 的对话（${formatSize(row.bytes)}）`}
                />
                <span className="s04-row-body">
                  <span className="s04-row-line">
                    <span className="s04-row-name" data-testid="s04-session-cli">
                      {cliLabel(row)}
                    </span>
                    <span className="s04-row-time" data-testid="s04-session-time">
                      {formatWhen(row)}
                    </span>
                    <span className="s04-row-size" data-testid="s04-session-size">
                      {formatSize(row.bytes)}
                    </span>
                  </span>
                </span>
              </label>
            </div>
          ))}
        </div>
      </details>
    </section>
  );
}
