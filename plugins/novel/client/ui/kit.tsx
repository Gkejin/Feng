/** 界面小零件。多用 Tailwind 类名，字号取风的字号令牌；弹窗用风的 Dialog。 */
import { createContext, useCallback, useContext, useState, type ReactNode } from 'react';
import { Dialog, DialogCloseX } from '@host';
import type { NovelClient } from './client';

export const ClientContext = createContext<NovelClient | null>(null);

export function useClient(): NovelClient {
  const c = useContext(ClientContext);
  if (!c) throw new Error('NovelClient 未注入');
  return c;
}

/** 统一处理异步操作的加载态与错误提示。 */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 只用到两个 setState，引用保持不变，放进 useEffect 的依赖也不会反复触发。
  const run = useCallback(async <T,>(fn: () => Promise<T>): Promise<T | undefined> => {
    setBusy(true);
    setError(null);
    try {
      return await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return undefined;
    } finally {
      setBusy(false);
    }
  }, []);
  return { busy, error, setError, run };
}

interface BtnProps {
  children: ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  kind?: 'primary' | 'ghost' | 'danger';
  title?: string;
  small?: boolean;
}

export function Button({ children, onClick, disabled, kind = 'ghost', title, small }: BtnProps) {
  const base = small
    ? 'px-[var(--space-2)] py-[var(--space-0-5)] text-[length:var(--text-label)]'
    : 'px-[var(--space-3)] py-[calc(var(--space-1)*1.5)] text-[length:var(--text-base)]';
  const tone =
    kind === 'primary'
      ? 'bg-primary text-primary-foreground hover:opacity-90'
      : kind === 'danger'
        ? 'text-destructive hover:bg-destructive/10'
        : 'hover:bg-muted';
  return (
    <button
      type="button"
      title={title}
      disabled={disabled}
      onClick={onClick}
      className={`${base} ${tone} rounded-md disabled:opacity-40`}
    >
      {children}
    </button>
  );
}

export function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <label className="mb-[var(--space-3)] block">
      <span className="mb-[var(--space-1)] block text-[length:var(--text-label)] font-medium text-muted-foreground">
        {label}
      </span>
      {children}
      {hint ? (
        <span className="mt-[var(--space-1)] block text-[length:var(--text-label)] text-muted-foreground">
          {hint}
        </span>
      ) : null}
    </label>
  );
}

const inputCls =
  'w-full rounded-md border border-border bg-transparent px-[var(--space-2)] py-[calc(var(--space-1)*1.5)] text-[length:var(--text-base)]';

export function TextInput(props: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  type?: string;
  onBlur?: () => void;
}) {
  return (
    <input
      className={inputCls}
      type={props.type ?? 'text'}
      value={props.value}
      placeholder={props.placeholder}
      autoComplete="off"
      onChange={(e) => props.onChange(e.target.value)}
      onBlur={props.onBlur}
    />
  );
}

export function TextArea(props: {
  value: string;
  onChange: (v: string) => void;
  rows?: number;
  placeholder?: string;
  onBlur?: () => void;
}) {
  return (
    <textarea
      className={inputCls}
      rows={props.rows ?? 3}
      value={props.value}
      placeholder={props.placeholder}
      onChange={(e) => props.onChange(e.target.value)}
      onBlur={props.onBlur}
    />
  );
}

export function Select<T extends string>(props: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
}) {
  return (
    <select
      className={inputCls}
      value={props.value}
      onChange={(e) => props.onChange(e.target.value as T)}
    >
      {props.options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

export function ErrorLine({ error }: { error: string | null }) {
  return error ? (
    <p className="my-[var(--space-2)] rounded-md bg-destructive/10 px-[var(--space-2)] py-[var(--space-1)] text-[length:var(--text-label)] text-destructive">
      {error}
    </p>
  ) : null;
}

export function Tabs<T extends string>({
  value,
  tabs,
  onChange,
}: {
  value: T;
  tabs: { value: T; label: string }[];
  onChange: (v: T) => void;
}) {
  return (
    <div className="flex gap-[var(--space-1)] border-b border-border px-[var(--space-2)]">
      {tabs.map((t) => (
        <button
          key={t.value}
          type="button"
          onClick={() => onChange(t.value)}
          className={`px-[var(--space-2)] py-[calc(var(--space-1)*1.5)] text-[length:var(--text-base)] ${t.value === value ? 'border-b-2 border-primary font-medium' : 'text-muted-foreground'}`}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}

/**
 * 弹窗：用风统一的对话框（暗色遮罩、焦点围栏、Esc 和右上角 × 关），默认 640 宽，wide 摊开看的 1080 宽。
 * 2026-12-14 真机走查：原来自画的弹窗很小、看不出遮罩。
 */
export function Modal({
  title,
  onClose,
  children,
  wide = false,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
}) {
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content
          className={wide ? 'dialog dialog-wide novel-dialog' : 'dialog novel-dialog'}
          aria-describedby={undefined}
        >
          <Dialog.Title className="dialog-title">{title}</Dialog.Title>
          <DialogCloseX />
          <div className="novel-dialog-body">{children}</div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** 列表字段：每行一项。 */
export function lines(v: string): string[] {
  return v
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
}
