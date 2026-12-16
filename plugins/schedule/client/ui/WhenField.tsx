/**
 * 表单里的「什么时候」：平常只选「多久一次」和「几点」，cron 写法收在「高级」里（2026-12-14 真机走查：
 * 一般人看不懂 0 9 * * *）。下面实时翻成一句人话；时间按这台电脑算，不写时区名（走查 80）。
 */
import { useState } from 'react';
import { cronOfSimple, cronText, REPEAT_OPTIONS, simpleWhenOf } from './cron-text';

export function WhenField({
  idPrefix,
  cron,
  onChange,
}: {
  readonly idPrefix: string;
  readonly cron: string;
  readonly onChange: (cron: string) => void;
}) {
  const simple = simpleWhenOf(cron);
  // 「几点」没填完整（清空了、只敲了一半）时先记在这里，不改 cron：以前一清空就按 9:00 拼回，改不了时间。
  // null 表示跟着 cron 显示；输入框是必填，空着点保存表单会挡下。
  const [timeDraft, setTimeDraft] = useState<string | null>(null);
  // 「多久一次 + 几点」说不清的时间（例子、老条目）一开始就展开「高级」。
  const [advanced, setAdvanced] = useState(() => simple === null);
  const human = cronText(cron);
  const understood = human !== cron.trim();
  const hintId = `${idPrefix}-when-hint`;
  return (
    <fieldset className="field schedule-when-field">
      <legend className="field-label">什么时候</legend>
      <div className="schedule-when">
        <select
          className="field-input"
          aria-label="多久一次"
          aria-describedby={hintId}
          value={simple?.repeat ?? ''}
          onChange={(event) =>
            onChange(
              cronOfSimple({
                repeat: event.target.value,
                time: simple === null || simple.time === '' ? '09:00' : simple.time,
              }),
            )
          }
        >
          {simple === null ? <option value="">按高级里写的时间</option> : null}
          {REPEAT_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
        {simple !== null && simple.repeat !== 'hourly' ? (
          <input
            type="time"
            className="field-input schedule-time-input"
            aria-label="几点"
            aria-describedby={hintId}
            required
            value={timeDraft ?? simple.time}
            onChange={(event) => {
              const time = event.target.value;
              if (!/^\d{1,2}:\d{2}$/u.test(time)) {
                setTimeDraft(time);
                return;
              }
              setTimeDraft(null);
              onChange(cronOfSimple({ repeat: simple.repeat, time }));
            }}
          />
        ) : null}
      </div>
      <details
        className="schedule-advanced"
        open={advanced}
        onToggle={(event) => setAdvanced(event.currentTarget.open)}
      >
        <summary>高级：自己写定时写法</summary>
        <input
          className="field-input schedule-cron-input"
          aria-label="自定义时间（高级写法）"
          aria-describedby={hintId}
          spellCheck={false}
          value={cron}
          onChange={(event) => {
            setTimeDraft(null);
            onChange(event.target.value);
          }}
        />
      </details>
      <p className="field-hint" id={hintId} aria-live="polite">
        {understood
          ? `${human}，按这台电脑的时间`
          : '高级写法：依次写分、时、日、月、星期，比如「30 8 * * 1-5」是工作日 8:30；保存时会核对写法，按这台电脑的时间'}
      </p>
    </fieldset>
  );
}
