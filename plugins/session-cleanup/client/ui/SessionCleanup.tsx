import { cleanSelected, setSelectedAll, toggleSelected, useCleanup } from './session';
import type { CleanupSession } from './session';

const CLI_LABEL: Readonly<Record<string, string>> = { 风: '风', marvis: 'Marvis' };

function cliLabel(row: CleanupSession): string {
  return CLI_LABEL[row.cli.trim().toLowerCase()] ?? row.cli;
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

/** 最后活动时间只说本地时间：今天「今天 23:33」，更早「11-23 23:33」，绝不露 ISO 原样。 */
function formatWhen(row: CleanupSession): string {
  const raw = row.lastModified !== '' ? row.lastModified : row.registeredAt;
  const at = new Date(raw);
  if (raw === '' || Number.isNaN(at.getTime())) return '—';
  const now = new Date();
  const clock = pad2(at.getHours()) + ':' + pad2(at.getMinutes());
  const sameDay =
    at.getFullYear() === now.getFullYear() &&
    at.getMonth() === now.getMonth() &&
    at.getDate() === now.getDate();
  return sameDay
    ? '今天 ' + clock
    : pad2(at.getMonth() + 1) + '-' + pad2(at.getDate()) + ' ' + clock;
}

/** 大小只写 KB / MB；0 字节写「0 KB」，单写「空」挨着时间像没读到。 */
function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes < 1024 * 1024) return Math.max(1, Math.round(bytes / 1024)) + ' KB';
  return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
}

/** 设置页里的辅助蜂群对话组：单选、全选、一键清理，Claude 等对话根本不进这张表。 */
export function SessionCleanupPanel() {
  const state = useCleanup();
  const count = state.sessions.length;
  const selected = state.selected.length;
  const allSelected = count > 0 && selected === count;
  return (
    <section className="settings-group" data-group="辅助蜂群对话" data-testid="s04-session-cleanup">
      <h2 className="settings-group-title">清理帮手对话</h2>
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
      <p className="s04-note">
        只列风和 Marvis
        干活留下的对话，别的对话不列也不碰；清理掉的文件和临时项移到电脑的回收站，能从那里还原；Marvis
        对话由 Marvis 自己删，删了不能还原。
      </p>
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
      {state.loading ? <p className="s04-hint">对话列表加载中…</p> : null}
      {/* 列表读不到时只报读不到：没读到不等于没有 */}
      {!state.loading && count === 0 && state.error === '' ? (
        <p className="s04-hint">没有可清理的帮手对话</p>
      ) : null}
      {state.lastDeleted.length > 0 ? (
        <p className="s04-done" role="status" data-testid="s04-cleaned">
          清理了 {state.lastDeleted.length} 条：文件移到了电脑的回收站，能从那里还原；Marvis 对话由
          Marvis 自己删，不能还原
        </p>
      ) : null}
      {state.lastKept.length > 0 ? (
        <div className="s04-kept" data-testid="s04-kept">
          <p>有 {state.lastKept.length} 条按清理规则留下了：</p>
          <ul>
            {state.lastKept.map((kept) => {
              const row = state.sessions.find((item) => item.id === kept.id);
              const label =
                row === undefined ? '一条对话' : `「${cliLabel(row)}」${formatWhen(row)} 的对话`;
              return (
                <li key={kept.id}>
                  {label}：{kept.reason}
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
      {state.error !== '' ? (
        <p className="s04-error" role="alert" data-testid="s04-error">
          {state.error}
        </p>
      ) : null}
    </section>
  );
}
