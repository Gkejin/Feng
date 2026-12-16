/**
 * 输入框底栏的模式（走查 97）：普通、计划、目标三种，收起时写当前模式。
 * 选「目标」先换成一小张表：目标正文（可空，空着就拿你发的第一句当目标）和最多几轮（默认读设置）。
 * 新对话还没发第一句时也能选，群插件记在 pendingScope 里，建会话时一起交过去。
 */
import { useState } from 'react';
import { Icon, messageOf } from '@host';
import { ChoiceMenu, type ChoiceRow } from './ChoiceMenu';
import {
  CHAT_MODE_DESCRIPTIONS,
  CHAT_MODE_LABELS,
  CHAT_MODES,
  chooseMode,
  defaultMaxRounds,
  GOAL_MAX_ROUNDS_LIMIT,
  GOAL_OBJECTIVE_LIMIT,
  parseMaxRounds,
  type ChatMode,
  type ComposerScope,
  type SettingsRead,
} from './composer-scope';
import { MODE_ICON } from './mode-icons';
import { useWorkspaceService } from './workspace';

export function ModeSwitch({
  sessionId,
  scope,
  settings,
  reloadSettings,
  disabled,
}: {
  readonly sessionId: string;
  readonly scope: ComposerScope;
  readonly settings: SettingsRead;
  readonly reloadSettings: () => void;
  readonly disabled: boolean;
}) {
  const ws = useWorkspaceService();
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<'list' | 'goal'>('list');
  const [objective, setObjective] = useState('');
  const [rounds, setRounds] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const label = CHAT_MODE_LABELS[scope.mode];

  /** 打开目标那张表：已经在跑的目标、新对话上先填过的照原样带上，轮数没填过就用设置里的默认。 */
  function openGoalForm(): void {
    const current = scope.goal;
    setObjective(current?.objective ?? scope.pendingObjective);
    const max =
      current !== null && current.maxRounds > 0
        ? current.maxRounds
        : scope.pendingMaxRounds > 0
          ? scope.pendingMaxRounds
          : defaultMaxRounds(settings);
    setRounds(String(max));
    setError('');
    setStep('goal');
  }

  async function apply(
    mode: ChatMode,
    goal?: { objective: string; maxRounds: number },
  ): Promise<void> {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await chooseMode(ws, sessionId, mode, goal);
      setOpen(false);
    } catch (failure: unknown) {
      setError(`没换成：${messageOf(failure)}。再试一次`);
    } finally {
      setBusy(false);
    }
  }

  const rows: ChoiceRow[] = CHAT_MODES.map((mode) => ({
    key: mode,
    icon: <Icon name={MODE_ICON[mode]} small />,
    name: CHAT_MODE_LABELS[mode],
    title: CHAT_MODE_DESCRIPTIONS[mode],
    checked: scope.mode === mode,
    off: busy,
  }));

  const goalForm = (
    <form
      className="goal-form"
      aria-label="目标模式"
      onSubmit={(event) => {
        event.preventDefault();
        void apply('goal', {
          objective,
          maxRounds: parseMaxRounds(rounds, defaultMaxRounds(settings)),
        });
      }}
    >
      <label className="goal-field">
        <span>目标</span>
        <textarea
          className="field-input"
          autoFocus
          rows={3}
          maxLength={GOAL_OBJECTIVE_LIMIT}
          value={objective}
          placeholder="空着就拿你发的第一句当目标"
          onChange={(event) => setObjective(event.target.value)}
        />
      </label>
      <label className="goal-field goal-rounds">
        <span>最多几轮</span>
        <input
          className="field-input"
          type="number"
          inputMode="numeric"
          min={1}
          max={GOAL_MAX_ROUNDS_LIMIT}
          value={rounds}
          onChange={(event) => setRounds(event.target.value)}
        />
      </label>
      {error !== '' && (
        <p className="choice-error" role="alert">
          {error}
        </p>
      )}
      <div className="goal-actions">
        <button type="submit" className="btn btn-primary" aria-disabled={busy}>
          定下目标
        </button>
        <button
          type="button"
          className="link-btn"
          onClick={() => {
            setStep('list');
            setError('');
          }}
        >
          返回
        </button>
      </div>
    </form>
  );

  return (
    <ChoiceMenu
      idPrefix="mode"
      label="模式"
      open={open}
      onOpenChange={(next) => {
        if (next) {
          setStep('list');
          setError('');
          reloadSettings();
        }
        setOpen(next);
      }}
      trigger={
        <button
          type="button"
          className="composer-pick"
          aria-label={`模式：${label}`}
          title={CHAT_MODE_DESCRIPTIONS[scope.mode]}
          disabled={disabled}
          data-kind="chat-mode"
          data-mode={scope.mode}
        >
          <Icon name={MODE_ICON[scope.mode]} small />
          <span className="composer-pick-text">{label}</span>
          <Icon name="chevronDown" small />
        </button>
      }
      rows={rows}
      onPick={(row) => {
        if (row.key === 'goal') openGoalForm();
        else void apply(row.key as ChatMode);
      }}
      {...(step === 'goal' ? { body: goalForm } : {})}
      extra={
        step === 'list' && error !== '' ? (
          <p className="choice-error" role="alert">
            {error}
          </p>
        ) : undefined
      }
    />
  );
}
