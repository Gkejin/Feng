/**
 * 输入框底栏的权限档（走查 19）：收起时写当前档名（会话定过的档，没定是设置里的默认档），
 * 点开三档「仅可查看、工作区内修改、完全权限」，当前档打勾，悬停看每档能做什么；
 * 会话定过自己的档时，底下给「跟默认档」。还没发第一句的新对话也能选，群插件记在 pendingScope 里。
 */
import { useState } from 'react';
import { Icon, messageOf } from '@host';
import { ChoiceMenu, type ChoiceRow } from './ChoiceMenu';
import {
  chooseTier,
  defaultTierLabel,
  PERMISSION_TIER_DESCRIPTIONS,
  PERMISSION_TIER_LABELS,
  PERMISSION_TIERS,
  tierView,
  type PermissionTier,
  type SettingsRead,
} from './composer-scope';
import { useWorkspaceService } from './workspace';

export function PermissionTierPicker({
  sessionId,
  sessionTier,
  settings,
  reloadSettings,
  disabled,
}: {
  readonly sessionId: string;
  readonly sessionTier: string;
  readonly settings: SettingsRead;
  readonly reloadSettings: () => void;
  readonly disabled: boolean;
}) {
  const ws = useWorkspaceService();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const view = tierView(sessionTier, settings);
  const fallback = defaultTierLabel(settings);

  async function pick(tier: PermissionTier | ''): Promise<void> {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await chooseTier(ws, sessionId, tier);
      setOpen(false);
    } catch (failure: unknown) {
      setError(`没换成：${messageOf(failure)}。再选一次试试`);
    } finally {
      setBusy(false);
    }
  }

  const rows: ChoiceRow[] = PERMISSION_TIERS.map((tier) => ({
    key: tier,
    icon: <Icon name="shieldCheck" small />,
    name: PERMISSION_TIER_LABELS[tier],
    title: PERMISSION_TIER_DESCRIPTIONS[tier],
    checked: view.tier === tier,
    off: busy,
  }));

  return (
    <ChoiceMenu
      idPrefix="tier"
      label="权限档"
      open={open}
      onOpenChange={(next) => {
        if (next) {
          setError('');
          reloadSettings();
        }
        setOpen(next);
      }}
      trigger={
        <button
          type="button"
          className="composer-pick"
          aria-label={view.label === '' ? '权限档' : `权限档：${view.label}`}
          title={view.description === '' ? '权限档' : view.description}
          aria-busy={settings.phase === 'loading' && view.label === '' ? true : undefined}
          disabled={disabled}
          data-kind="permission-tier"
          data-source={view.source}
        >
          <Icon name="shieldCheck" small />
          <span className="composer-pick-text">{view.label === '' ? '权限档' : view.label}</span>
          <Icon name="chevronDown" small />
        </button>
      }
      rows={rows}
      onPick={(row) => void pick(row.key as PermissionTier)}
      extra={
        <>
          {view.source === 'session' && (
            <div className="choice-extra">
              <button
                type="button"
                className="link-btn"
                disabled={busy}
                onClick={() => void pick('')}
              >
                {fallback === '' ? '跟默认档' : `跟默认档（${fallback}）`}
              </button>
            </div>
          )}
          {view.source === 'default' && settings.phase === 'error' && (
            <p className="choice-error" role="alert">
              没读到设置里的默认档：{settings.message}
            </p>
          )}
          {error !== '' && (
            <p className="choice-error" role="alert">
              {error}
            </p>
          )}
        </>
      }
    />
  );
}
