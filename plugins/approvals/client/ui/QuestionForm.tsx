import { useId } from 'react';
import type { QuestionField } from '@host';
import { OTHER, type AnswerValue, type Answers } from './question-answers';

/**
 * 成员问你的几个问题：选项一行一个、说明跟在下面；多选用方框；选项外想自己写就点「其他」。
 * 只管填，交不交、核不核由签条的按钮做。
 */
export function QuestionForm({
  fields,
  answers,
  others,
  disabled,
  onChange,
  onOtherChange,
}: {
  readonly fields: readonly QuestionField[];
  readonly answers: Answers;
  readonly others: Readonly<Record<string, string>>;
  readonly disabled: boolean;
  readonly onChange: (name: string, value: AnswerValue) => void;
  readonly onOtherChange: (name: string, value: string) => void;
}) {
  const formId = useId();
  return (
    <div className="slip-question">
      {fields.map((field) => {
        const id = `${formId}-${field.name}`;
        const value = answers[field.name];
        return (
          <fieldset key={field.name} className="slip-field" disabled={disabled}>
            <legend className="slip-field-title">
              {field.title}
              {field.required ? '' : <span className="slip-field-optional">（可不答）</span>}
            </legend>
            {field.description !== undefined && (
              <p className="slip-field-note">{field.description}</p>
            )}
            {field.kind === 'choice' && (
              <div
                className="slip-options"
                role={field.multiple === true ? 'group' : 'radiogroup'}
                aria-label={field.title}
              >
                {[
                  ...(field.options ?? []),
                  ...(field.allowOther === true ? [{ value: OTHER, label: '其他' }] : []),
                ].map((option) => {
                  const picked = Array.isArray(value)
                    ? value.includes(option.value)
                    : value === option.value;
                  return (
                    <label
                      key={option.value}
                      className={picked ? 'slip-option is-picked' : 'slip-option'}
                    >
                      <input
                        type={field.multiple === true ? 'checkbox' : 'radio'}
                        name={id}
                        checked={picked}
                        onChange={() => {
                          if (field.multiple !== true) {
                            onChange(field.name, option.value);
                            return;
                          }
                          const current: string[] = Array.isArray(value)
                            ? value.filter((item): item is string => typeof item === 'string')
                            : [];
                          onChange(
                            field.name,
                            picked
                              ? current.filter((item) => item !== option.value)
                              : [...current, option.value],
                          );
                        }}
                      />
                      <span className="slip-option-text">
                        <span className="slip-option-label">{option.label}</span>
                        {'description' in option && option.description !== undefined && (
                          <span className="slip-option-note">{option.description}</span>
                        )}
                      </span>
                    </label>
                  );
                })}
                {field.allowOther === true && hasPicked(value, OTHER) && (
                  <input
                    className="field-input slip-other"
                    aria-label={`${field.title}：自己写`}
                    placeholder="写下你的回答"
                    value={others[field.name] ?? ''}
                    onChange={(event) => onOtherChange(field.name, event.target.value)}
                  />
                )}
              </div>
            )}
            {field.kind === 'boolean' && (
              <div className="slip-options" role="radiogroup" aria-label={field.title}>
                {[
                  { label: '是', value: true },
                  { label: '否', value: false },
                ].map((option) => (
                  <label
                    key={option.label}
                    className={value === option.value ? 'slip-option is-picked' : 'slip-option'}
                  >
                    <input
                      type="radio"
                      name={id}
                      checked={value === option.value}
                      onChange={() => onChange(field.name, option.value)}
                    />
                    <span className="slip-option-label">{option.label}</span>
                  </label>
                ))}
              </div>
            )}
            {(field.kind === 'text' || field.kind === 'number' || field.kind === 'integer') && (
              <input
                id={id}
                className="field-input slip-answer"
                aria-label={field.title}
                inputMode={field.kind === 'text' ? undefined : 'decimal'}
                value={typeof value === 'string' || typeof value === 'number' ? String(value) : ''}
                onChange={(event) => onChange(field.name, event.target.value)}
              />
            )}
          </fieldset>
        );
      })}
    </div>
  );
}

function hasPicked(value: AnswerValue | undefined, option: string): boolean {
  return Array.isArray(value) ? value.includes(option) : value === option;
}
