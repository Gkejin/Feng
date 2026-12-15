/**
 * 「我的资源」的两张弹窗：新增或编辑一条资源、删除前确认。
 * 焦点圈在弹窗里（宿主的 Dialog 自带），Esc 和右上角 × 都能关；正在保存或删除时不让关。
 */
import { Dialog, DialogCloseX, Icon } from '@host';
import { useId, useState, type ReactNode } from 'react';
import {
  CYCLE_OPTIONS,
  DATE_KIND_OPTIONS,
  EMPTY_BENEFIT,
  EMPTY_PROMO,
  STATUS_OPTIONS,
  type BenefitDraft,
  type Cycle,
  type DateKind,
  type Promo,
  type ResourceDraft,
  type ResourceView,
} from './model';

/** 一条资源最多记几条权益、几个活动，和后端的上限一致。 */
const MAX_BENEFITS = 30;
const MAX_PROMOS = 20;

function DialogShell({
  title,
  busy,
  wide = false,
  onClose,
  children,
}: {
  readonly title: string;
  readonly busy: boolean;
  readonly wide?: boolean;
  readonly onClose: () => void;
  readonly children: ReactNode;
}) {
  return (
    <Dialog.Root open onOpenChange={(next) => (next || busy ? undefined : onClose())}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content
          className={wide ? 'dialog dialog-wide mr-dialog' : 'dialog mr-dialog'}
          aria-describedby={undefined}
          onOpenAutoFocus={(event) => {
            // 有输入框的先落到第一个输入框：默认会落到右上角 ×，一按回车对话框就关了（真机复测第 4 条）。
            const first =
              event.currentTarget instanceof HTMLElement
                ? event.currentTarget.querySelector<HTMLElement>('input, textarea, select')
                : null;
            if (first === null) return;
            event.preventDefault();
            first.focus();
          }}
        >
          <Dialog.Title className="dialog-title">{title}</Dialog.Title>
          <DialogCloseX />
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function TextField({
  label,
  value,
  max,
  placeholder,
  onChange,
}: {
  readonly label: string;
  readonly value: string;
  readonly max: number;
  readonly placeholder?: string;
  readonly onChange: (value: string) => void;
}) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      <input
        className="field-input"
        value={value}
        maxLength={max}
        placeholder={placeholder}
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  );
}

function DateField({
  label,
  value,
  disabled = false,
  onChange,
}: {
  readonly label: string;
  readonly value: string;
  readonly disabled?: boolean;
  readonly onChange: (value: string) => void;
}) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      <input
        className="field-input"
        type="date"
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  );
}

function replaceAt<T>(list: readonly T[], at: number, item: T): T[] {
  return list.map((current, index) => (index === at ? item : current));
}

function removeAt<T>(list: readonly T[], at: number): T[] {
  return list.filter((_, index) => index !== at);
}

function BenefitRows({
  benefits,
  onChange,
}: {
  readonly benefits: readonly BenefitDraft[];
  readonly onChange: (next: BenefitDraft[]) => void;
}) {
  return (
    <fieldset className="field mr-group">
      <legend className="field-label">权益（可以多条）</legend>
      {benefits.length === 0 ? <p className="field-hint">还没写权益。</p> : null}
      {benefits.map((benefit, at) => (
        <div className="mr-row" key={at}>
          <div className="mr-row-head">
            <span className="mr-row-title">第 {at + 1} 条权益</span>
            <button
              type="button"
              className="btn mr-row-remove"
              onClick={() => onChange(removeAt(benefits, at))}
            >
              <Icon name="trash" small />
              去掉这条
            </button>
          </div>
          <div className="mr-grid">
            <TextField
              label="是什么"
              value={benefit.what}
              max={200}
              placeholder="比如：云端额度、高级模型"
              onChange={(what) => onChange(replaceAt(benefits, at, { ...benefit, what }))}
            />
            <TextField
              label="额度"
              value={benefit.quota}
              max={200}
              placeholder="比如：每月 10 美元"
              onChange={(quota) => onChange(replaceAt(benefits, at, { ...benefit, quota }))}
            />
            <TextField
              label="怎么用"
              value={benefit.howTo}
              max={200}
              onChange={(howTo) => onChange(replaceAt(benefits, at, { ...benefit, howTo }))}
            />
            <TextField
              label="哪些 AI 能用"
              value={benefit.aiUsers}
              max={400}
              placeholder="用逗号或顿号隔开，比如：Claude、Gemini"
              onChange={(aiUsers) => onChange(replaceAt(benefits, at, { ...benefit, aiUsers }))}
            />
          </div>
        </div>
      ))}
      <button
        type="button"
        className="btn mr-add-row"
        disabled={benefits.length >= MAX_BENEFITS}
        onClick={() => onChange([...benefits, { ...EMPTY_BENEFIT }])}
      >
        <Icon name="plus" small />
        加一条权益
      </button>
    </fieldset>
  );
}

function PromoRows({
  promos,
  onChange,
}: {
  readonly promos: readonly Promo[];
  readonly onChange: (next: Promo[]) => void;
}) {
  return (
    <fieldset className="field mr-group">
      <legend className="field-label">临时活动（可不填）</legend>
      {promos.length === 0 ? <p className="field-hint">没有活动就不用加。</p> : null}
      {promos.map((promo, at) => (
        <div className="mr-row" key={at}>
          <div className="mr-row-head">
            <span className="mr-row-title">第 {at + 1} 个活动</span>
            <button
              type="button"
              className="btn mr-row-remove"
              onClick={() => onChange(removeAt(promos, at))}
            >
              <Icon name="trash" small />
              去掉这个
            </button>
          </div>
          <TextField
            label="是什么活动"
            value={promo.what}
            max={200}
            onChange={(what) => onChange(replaceAt(promos, at, { ...promo, what }))}
          />
          <div className="mr-grid">
            <DateField
              label="开始"
              value={promo.start}
              onChange={(start) => onChange(replaceAt(promos, at, { ...promo, start }))}
            />
            <DateField
              label="结束"
              value={promo.untilStopped ? '' : promo.end}
              disabled={promo.untilStopped}
              onChange={(end) => onChange(replaceAt(promos, at, { ...promo, end }))}
            />
          </div>
          <label className="check">
            <input
              type="checkbox"
              checked={promo.untilStopped}
              onChange={(event) =>
                onChange(
                  replaceAt(promos, at, {
                    ...promo,
                    untilStopped: event.target.checked,
                    end: event.target.checked ? '' : promo.end,
                  }),
                )
              }
            />
            没有结束日，到我说停为止
          </label>
        </div>
      ))}
      <button
        type="button"
        className="btn mr-add-row"
        disabled={promos.length >= MAX_PROMOS}
        onClick={() => onChange([...promos, { ...EMPTY_PROMO }])}
      >
        <Icon name="plus" small />
        加一个活动
      </button>
    </fieldset>
  );
}

/** 新增或编辑：除了名称都可以不填；日子用系统的日期选择，校验交给后端，错误原样显示在底部。 */
export function ResourceDialog({
  title,
  initial,
  busy,
  error,
  submitLabel,
  onSubmit,
  onClose,
}: {
  readonly title: string;
  readonly initial: ResourceDraft;
  readonly busy: boolean;
  readonly error: string;
  readonly submitLabel: string;
  readonly onSubmit: (draft: ResourceDraft) => void;
  readonly onClose: () => void;
}) {
  const [draft, setDraft] = useState<ResourceDraft>(initial);
  const formId = useId();
  const ready = draft.name.trim() !== '' && !busy;
  const set = <K extends keyof ResourceDraft>(key: K, value: ResourceDraft[K]): void =>
    setDraft((current) => ({ ...current, [key]: value }));
  return (
    <DialogShell title={title} busy={busy} wide onClose={onClose}>
      <form
        className="mr-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (ready) onSubmit(draft);
        }}
      >
        <div className="mr-grid">
          <TextField
            label="名称"
            value={draft.name}
            max={80}
            placeholder="比如：某某会员"
            onChange={(value) => set('name', value)}
          />
          <TextField
            label="套餐（可不填）"
            value={draft.plan}
            max={80}
            onChange={(value) => set('plan', value)}
          />
          <TextField
            label="价格（可不填）"
            value={draft.price}
            max={40}
            placeholder="比如：20 美元"
            onChange={(value) => set('price', value)}
          />
          <label className="field" htmlFor={`${formId}-cycle`}>
            <span className="field-label">周期</span>
            <select
              id={`${formId}-cycle`}
              className="field-input"
              value={draft.cycle}
              onChange={(event) => set('cycle', event.target.value as Cycle)}
            >
              {CYCLE_OPTIONS.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.label}
                </option>
              ))}
            </select>
          </label>
          <label className="field" htmlFor={`${formId}-date-kind`}>
            <span className="field-label">日子是</span>
            <select
              id={`${formId}-date-kind`}
              className="field-input"
              value={draft.dateKind}
              onChange={(event) => set('dateKind', event.target.value as DateKind)}
            >
              {DATE_KIND_OPTIONS.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.label}
                </option>
              ))}
            </select>
          </label>
          <DateField
            label={draft.dateKind === 'expire' ? '到期日（可不填）' : '续费日（可不填）'}
            value={draft.date}
            onChange={(value) => set('date', value)}
          />
        </div>
        <fieldset className="field">
          <legend className="field-label">状态</legend>
          <div className="mr-choices">
            {STATUS_OPTIONS.map((item) => (
              <label className="check" key={item.id}>
                <input
                  type="radio"
                  name={`${formId}-status`}
                  checked={draft.status === item.id}
                  onChange={() => set('status', item.id)}
                />
                {item.label}
              </label>
            ))}
          </div>
        </fieldset>
        <BenefitRows benefits={draft.benefits} onChange={(next) => set('benefits', next)} />
        <PromoRows promos={draft.promos} onChange={(next) => set('promos', next)} />
        <div className="mr-grid">
          <TextField
            label="来源（可不填）"
            value={draft.source}
            max={300}
            placeholder="这些信息从哪儿看到的"
            onChange={(value) => set('source', value)}
          />
          <DateField
            label="核对日期（可不填）"
            value={draft.checkedOn}
            onChange={(value) => set('checkedOn', value)}
          />
        </div>
        <p className="field-hint">有效的资源离续费或到期还剩 3 天以内时，风会发一条系统通知。</p>
        {error === '' ? null : (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}
        <div className="dialog-actions">
          <button type="button" className="btn" disabled={busy} onClick={onClose}>
            取消
          </button>
          <button type="submit" className="btn btn-primary" disabled={!ready}>
            {busy ? '正在保存…' : draft.name.trim() === '' ? '先写上名称' : submitLabel}
          </button>
        </div>
      </form>
    </DialogShell>
  );
}

/** 删除确认：说清楚删的是哪一条、删了找不回。 */
export function RemoveDialog({
  resource,
  busy,
  error,
  onConfirm,
  onClose,
}: {
  readonly resource: ResourceView;
  readonly busy: boolean;
  readonly error: string;
  readonly onConfirm: () => void;
  readonly onClose: () => void;
}) {
  return (
    <DialogShell title={`删除「${resource.name}」`} busy={busy} onClose={onClose}>
      <p className="dialog-text">
        只从「我的资源」里删掉这条记录，不会退订或改动这项服务本身。删了找不回，要再记就重新新增。
      </p>
      {error === '' ? null : (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
      <div className="dialog-actions">
        <button type="button" className="btn" disabled={busy} onClick={onClose}>
          取消
        </button>
        <button type="button" className="btn btn-danger" disabled={busy} onClick={onConfirm}>
          {busy ? '正在删除…' : '删除'}
        </button>
      </div>
    </DialogShell>
  );
}
