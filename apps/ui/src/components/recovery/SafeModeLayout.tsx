import { useEffect, useState } from 'react';
import { CHAT_COMPOSER } from '../../host/contracts/chat-composer';
import { useService } from '../../host/react';
import { HealthCard } from '../health/HealthCard';
import { useHealthRun, useHealthState } from '../health/useHealth';
import { skippedSummary, type RecoveryView } from './recovery-state';
import './recovery.css';

interface SafeRow {
  readonly id: 'butler' | 'health' | 'settings';
  readonly label: string;
  readonly href: string;
}

const SAFE_ROWS: readonly SafeRow[] = [
  { id: 'butler', label: '主会话', href: '#/safe/minimal' },
  { id: 'health', label: '体检', href: '#/settings/health' },
  { id: 'settings', label: '设置', href: '#/settings/theme' },
];

function isRowActive(row: SafeRow, hash: string): boolean {
  return (
    row.href === hash || (row.id === 'butler' && !SAFE_ROWS.some((item) => item.href === hash))
  );
}

/**
 * 安全模式左栏只做导航：点击改哈希，中栏仍由插件 Slot 渲染。
 * 设置插件不在当前档位的加载清单里时，不给出进不了的「设置」行。
 */
export function SafeModeLeftNav({ view }: { readonly view: RecoveryView }) {
  const [hash, setHash] = useState(() => window.location.hash);

  useEffect(() => {
    const sync = (): void => setHash(window.location.hash);
    window.addEventListener('hashchange', sync);
    return () => window.removeEventListener('hashchange', sync);
  }, []);

  const rows = SAFE_ROWS.filter(
    (row) => !(row.id === 'settings' && view.skipped.some((item) => item.id === 'settings')),
  );
  return (
    <nav className="safe-nav" aria-label="安全模式" data-testid="safe-mode-nav">
      <p className="safe-nav-title">安全模式</p>
      {rows.map((row) => (
        <button
          key={row.id}
          type="button"
          className="safe-nav-row"
          data-testid={'safe-nav-' + row.id}
          aria-current={isRowActive(row, hash) ? 'true' : undefined}
          onClick={() => {
            window.location.hash = row.href;
            setHash(row.href);
          }}
        >
          {row.label}
        </button>
      ))}
    </nav>
  );
}

/**
 * 安全模式中栏：体检卡在上，管家小对话在下。
 * 管家客户端当前是空壳、没有可挂的面板，按规格只出兜底句，避免整块空白。
 */
export function SafeModeCenter({ view }: { readonly view: RecoveryView }) {
  const health = useHealthState();
  const run = useHealthRun();
  const composer = useService(CHAT_COMPOSER);
  const askButler = (): void => {
    composer?.askButler('帮我看看这次体检结果');
  };

  return (
    <section className="safe-center" data-testid="safe-mode-center" data-mode={view.kind}>
      <HealthCard
        state={health}
        onRecheck={() => {
          void run();
        }}
        onAskButler={askButler}
      />
      <section className="safe-butler" data-testid="safe-butler-fallback">
        <p className="safe-butler-title">主会话</p>
        <p className="safe-butler-fallback">
          没能启动主会话：原因记在日志里。先点上方提示里的「回到正常启动」；还不行，点上面体检里的「技术细节」，再点「打开日志文件夹」
        </p>
      </section>
    </section>
  );
}

/** 右栏在插件清单之后追加：只在退档档显示，空清单不造空行。 */
export function SafeModeSkippedList({ view }: { readonly view: RecoveryView }) {
  const skipped = view.skipped;
  return (
    <section className="safe-skipped" aria-label="这次没启动的插件" data-testid="safe-skipped">
      <p className="safe-skipped-title">这次没启动的插件</p>
      <p className="safe-skipped-summary" data-testid="safe-skipped-summary">
        {skippedSummary(skipped.length)}
      </p>
      {skipped.length > 0 && (
        <>
          <ul className="safe-skipped-items">
            {skipped.map((item) => (
              <li key={item.id} data-testid="safe-skipped-item">
                <span className="safe-skipped-name">{item.title}</span>
                <span className="safe-skipped-state">没启动</span>
              </li>
            ))}
          </ul>
          <p className="safe-skipped-note">回到正常启动后它们会跟着启动</p>
        </>
      )}
    </section>
  );
}

/** 状态栏只报当前档位；窄窗口用短写，避免挤掉连接和体检信息。 */
export function SafeModeStatusChip({
  view,
  compact,
}: {
  readonly view: RecoveryView;
  readonly compact: boolean;
}) {
  const fullText = view.kind === 'safe' ? '当前：安全模式' : '当前：已退回上次可用配置';
  const compactText = view.kind === 'safe' ? '安全模式' : '上次可用';
  // 窄窗口只摆短写：悬停给全句，读屏念隐藏的全句、不念短写
  return (
    <span
      className="safe-mode-chip"
      data-testid="safe-mode-chip"
      data-mode={view.kind}
      title={compact ? fullText : undefined}
    >
      {compact ? (
        <>
          <span aria-hidden="true">{compactText}</span>
          <span className="safe-mode-chip-full">{fullText}</span>
        </>
      ) : (
        fullText
      )}
    </span>
  );
}
