/**
 * 「模型服务」里风的思考程度：八档下拉，名字用契约的 THINKING_LEVEL_LABELS（G7 契约）。
 * 存的是八档原值（feng.thinkingLevel）；认不出的旧值按「自动」显示，和后端 normalizeThinkingLevel 读法一样。
 * 成员不支持某一档时怎么换是后端的事（memberThinkingValue），这里只写选了哪一档。
 */
import { useId } from 'react';
import {
  normalizeThinkingLevel,
  THINKING_LEVEL_LABELS,
  THINKING_LEVELS,
  type ThinkingLevel,
} from '@feng/contracts';

export const THINKING_LEVEL_SETTING_KEY = 'feng.thinkingLevel';

/** 下拉的几项，按八档的先后。 */
export function thinkingLevelOptions(): readonly { value: ThinkingLevel; label: string }[] {
  return THINKING_LEVELS.map((value) => ({ value, label: THINKING_LEVEL_LABELS[value] }));
}

export function ThinkingLevelRow({
  value,
  modified,
  onChange,
  onRestore,
}: {
  readonly value: unknown;
  readonly modified: boolean;
  readonly onChange: (level: ThinkingLevel) => void;
  readonly onRestore: (() => void) | undefined;
}) {
  const id = useId();
  const description = '风回话前想多深：档越高答得越细、越慢；自动是跟着模型自己的默认走';
  return (
    <div
      className="settings-group-row settings-field"
      data-settings-key={THINKING_LEVEL_SETTING_KEY}
    >
      <div className="settings-field-text">
        {/* 说明放悬停提示和读屏，不挂灰色小字（走查 81）。 */}
        <label className="settings-field-label" htmlFor={id} title={description}>
          思考程度
          {modified ? (
            <span
              className="settings-modified-tag"
              data-testid={'settings-modified-' + THINKING_LEVEL_SETTING_KEY}
            >
              已改
            </span>
          ) : null}
        </label>
        <span className="sr-only" id={id + '-desc'}>
          {description}
        </span>
      </div>
      <div className="settings-field-control">
        {modified && onRestore !== undefined ? (
          <button type="button" className="link-btn settings-restore-link" onClick={onRestore}>
            恢复
          </button>
        ) : null}
        <select
          id={id}
          className="settings-control settings-control-select"
          aria-describedby={id + '-desc'}
          data-testid="settings-thinking-level"
          value={normalizeThinkingLevel(value)}
          onChange={(event) => onChange(normalizeThinkingLevel(event.target.value))}
        >
          {thinkingLevelOptions().map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}
