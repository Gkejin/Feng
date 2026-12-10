import { useState } from 'react';
import type { HealthLevel, HealthRowView, HealthUiState } from '../../host/contracts/health';
import { clock, elapsed } from '../../host/kit/format';
import { Icon } from '../../host/kit/icons';

import {
  canRecheck,
  failedText,
  headMeta,
  levelOf,
  nextAction,
  sortRows,
  summaryLine,
  toneOf,
  type HealthTone,
} from './store';
import { runHealthAction, type HealthActionKind } from './action-failure';
import { fixTargetOf } from './health-fix-target';
import './health.css';

const LEVEL_TEXT: Readonly<Record<HealthLevel, string>> = {
  required: '必需',
  suggested: '建议',
  optional: '可选',
};

/** 这几位成员实际查的是命令行版，「装没装」写成「命令行装没装」，免得被当成桌面版；git、Marvis 这类照旧。 */
const CLI_MEMBERS: ReadonlySet<string> = new Set(['claude', 'codex', 'antigravity']);

const CHECK_TEXT: Readonly<Record<string, string>> = {
  installed: '装没装',
  version: '版本',
  login: '登录',
  quota: '额度',
};

function ToneIcon({ tone }: { readonly tone: HealthTone }) {
  if (tone === 'ok') return <Icon name="circleCheck" />;
  if (tone === 'bad') return <Icon name="circleX" />;
  if (tone === 'warn') return <Icon name="alert" />;
  return <Icon name="circleMinus" />;
}

function rawText(state: HealthUiState): string {
  const report = state.report;
  if (report === null) return state.error === '' ? '还没有体检结果' : state.error;
  const lines = ['检查时间：' + clock(report.checkedAt) + '，用时 ' + elapsed(report.durationMs)];
  for (const row of report.rows) {
    lines.push(row.label + '（' + LEVEL_TEXT[row.level] + '）：' + row.status + '。' + row.line);
    for (const check of row.checks) {
      lines.push(
        '  ' +
          (check.name === 'installed' && CLI_MEMBERS.has(row.id)
            ? '命令行装没装'
            : (CHECK_TEXT[check.name] ?? '这一项')) +
          '：' +
          check.status +
          '，' +
          check.detail,
      );
    }
  }
  for (const entry of report.skipped) {
    lines.push('没查的成员：' + (entry.label || '这个成员'));
  }
  return lines.join('\n');
}

/** 壳给的三件事：拉起那家官方登录（关掉后壳会自己重查）、选个文件夹换数据目录、打开日志文件夹。 */
interface HealthBridge {
  readonly openMemberLogin?: (memberId: string) => unknown;
  readonly chooseDataRoot?: () => unknown;
  readonly openLogsFolder?: () => unknown;
}

/** 调壳的一个动作；没成时把那一句交给 onFailure，成了交空串把上次那句收掉。 */
function callBridge(
  kind: HealthActionKind,
  pick: (bridge: HealthBridge) => (() => unknown) | undefined,
  onFailure: (text: string) => void,
): void {
  const bridge = (window as unknown as { readonly fengApp?: HealthBridge }).fengApp;
  void runHealthAction(kind, bridge === undefined ? undefined : pick(bridge)).then(onFailure);
}

/** 打开设置并定位到某一节：跟插件经 host.navigation.request('settings', …) 走同一个事件，外壳收起别的层再定位。 */
function openSetting(targetId: string): void {
  window.dispatchEvent(new CustomEvent('feng-open-setting', { detail: { targetId } }));
}

function HealthRowLine({
  row,
  onRecheck,
}: {
  readonly row: HealthRowView;
  readonly onRecheck: () => void;
}) {
  const tone = toneOf(row);
  const action = nextAction(row);
  const target = fixTargetOf(row);
  const [help, setHelp] = useState(false);
  const [failure, setFailure] = useState('');
  const run = (): void => {
    if (action?.kind === 'login') {
      callBridge('login', (bridge) => bridge.openMemberLogin?.bind(bridge, row.id), setFailure);
    } else if (action?.kind === 'install') {
      setHelp((open) => !open);
    } else if (action?.kind === 'path') {
      callBridge('path', (bridge) => bridge.chooseDataRoot?.bind(bridge), setFailure);
    } else {
      onRecheck();
    }
  };
  return (
    <div className="health-row" data-kind="health-row" data-row={row.id} data-tone={tone}>
      <span className="health-row-icon" aria-hidden="true">
        <ToneIcon tone={tone} />
      </span>
      {/* 规格：级别紧跟句尾，右端才是下一步 */}
      <span className="health-row-line">
        {row.line}
        <span className="health-row-level">{LEVEL_TEXT[levelOf(row)]}</span>
      </span>
      {action !== null ? (
        <button
          type="button"
          className="link-btn health-row-action"
          aria-label={action.label + '（' + row.label + '）'}
          aria-expanded={action.kind === 'install' ? help : undefined}
          onClick={run}
        >
          {action.label}
        </button>
      ) : null}
      {target !== null ? (
        <button
          type="button"
          className="link-btn health-row-action"
          data-kind="health-fix-target"
          aria-label={target.label + '（' + row.label + '）'}
          onClick={() => openSetting(target.targetId)}
        >
          {target.label}
        </button>
      ) : null}
      {help ? (
        <p className="health-row-help" role="status">
          {row.fix ?? '装好以后点「重新检查」。'}
        </p>
      ) : null}
      {failure !== '' ? (
        <p className="health-row-help" role="alert" data-kind="health-action-failure">
          {failure}
        </p>
      ) : null}
    </div>
  );
}

function checkingRows(state: HealthUiState, onRecheck: () => void) {
  const progress = state.progress;
  const pending = progress === null ? 1 : Math.max(0, progress.total - progress.done);
  return (
    <>
      {progress !== null ? <HealthRowLine row={progress.row} onRecheck={onRecheck} /> : null}
      {Array.from({ length: pending }, (_value, index) => (
        <div
          className="health-row health-row-skeleton"
          data-kind="health-row"
          data-row={'pending-' + String(index)}
          data-tone="unknown"
          key={'pending-' + String(index)}
        >
          <span className="health-row-icon" aria-hidden="true">
            <Icon name="circle" />
          </span>
          <span className="health-row-line">正在查…</span>
        </div>
      ))}
    </>
  );
}

export function HealthCard({
  state,
  onRecheck,
  onAskButler,
}: {
  readonly state: HealthUiState;
  readonly onRecheck: () => void;
  readonly onAskButler: () => void;
}) {
  const report = state.report;
  const rows = report === null ? [] : sortRows(report.rows);
  const [logsFailure, setLogsFailure] = useState('');
  let summary = '还没体检，点「重新检查」开始';
  if (state.phase === 'failed') {
    summary = failedText(state.error) + '。点「重新检查」再试，或点「问风怎么处理」';
  } else if (state.phase === 'checking') {
    summary = headMeta(state);
  } else if (report !== null) {
    summary = summaryLine(report);
  }
  // 没跑成或有要处理的才给「问风怎么处理」；没装的可选成员 toneOf 已经算成中性，不算问题。
  const hasProblem =
    state.phase === 'failed' ||
    rows.some((row) => {
      const tone = toneOf(row);
      return tone === 'bad' || tone === 'warn';
    });
  return (
    <section className="health-card" data-kind="health-card" aria-label="体检">
      <header className="health-head">
        <span className="health-head-icon" aria-hidden="true">
          <Icon name="shieldCheck" />
        </span>
        <strong className="health-head-title">体检</strong>
        <span className="health-head-meta">{headMeta(state)}</span>
        <button
          type="button"
          className="link-btn health-recheck"
          data-kind="health-recheck"
          disabled={!canRecheck(state)}
          onClick={onRecheck}
        >
          重新检查
        </button>
      </header>
      <p className="health-summary" data-kind="health-summary">
        {summary}
      </p>
      <div className="health-rows">
        {state.phase === 'checking' && report === null ? checkingRows(state, onRecheck) : null}
        {rows.map((row) => (
          <HealthRowLine key={row.id} row={row} onRecheck={onRecheck} />
        ))}
        {state.phase !== 'checking' && rows.length === 0 ? (
          <div className="health-row health-empty">
            还没有能体检的成员：到设置「成员」里添加并打开，会显示在这里
          </div>
        ) : null}
      </div>
      <footer className="health-footer">
        {/* 原始输出和日志是给排查的人看的：收进「技术细节」，平时不摊在面上（挑刺第二轮第 5 条）。 */}
        <details className="health-raw" data-kind="health-raw">
          <summary>技术细节</summary>
          <pre>{rawText(state)}</pre>
          <button
            type="button"
            className="link-btn"
            data-kind="health-open-logs"
            onClick={() =>
              callBridge('logs', (bridge) => bridge.openLogsFolder?.bind(bridge), setLogsFailure)
            }
          >
            打开日志文件夹
          </button>
          {logsFailure !== '' ? (
            <p className="health-row-help" role="alert" data-kind="health-action-failure">
              {logsFailure}
            </p>
          ) : null}
        </details>
        {hasProblem ? (
          <span className="health-footer-actions">
            <button
              type="button"
              className="link-btn"
              data-kind="health-ask-butler"
              onClick={onAskButler}
            >
              问风怎么处理
            </button>
          </span>
        ) : null}
      </footer>
    </section>
  );
}
