/**
 * 折叠行（走查第 24 条）：名字 · 条数，后面一个箭头。<details> 的 <summary> 里放 FoldLabel，
 * 自己管开关的列表用 FoldToggle；箭头和样式在 fold.css，一处定，全软件一个样。
 */
import type { ReactNode } from 'react';
import './fold.css';

export interface FoldLabelProps {
  readonly label: ReactNode;
  /** 里面有几条；不给就不写条数。 */
  readonly count?: number | undefined;
  /** 条数的量词，默认「个」。 */
  readonly unit?: string | undefined;
}

/** 折叠行上的字：「开发用 · 1 个」。 */
export function FoldLabel({ label, count, unit = '个' }: FoldLabelProps) {
  return (
    <>
      <span className="fold-label">{label}</span>
      {/* 两段之间留一个空格：读屏和按名字找按钮时读成「已结束 · 2 件」。 */}
      {count === undefined ? null : (
        <>
          {' '}
          <span className="fold-count" data-fold-count={count}>
            · {count} {unit}
          </span>
        </>
      )}
    </>
  );
}

export interface FoldToggleProps extends FoldLabelProps {
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly className?: string;
  readonly disabled?: boolean;
  /** 悬停提示：原来挂在折叠行下面的灰色说明字放到这里（走查第 81 条）。 */
  readonly title?: string;
  readonly 'aria-controls'?: string;
  readonly 'aria-label'?: string;
  readonly 'data-testid'?: string;
}

/** 自己管开关的折叠行：一个按钮，aria-expanded 跟着开关，箭头随它转。 */
export function FoldToggle({
  open,
  onToggle,
  className,
  disabled,
  label,
  count,
  unit,
  ...rest
}: FoldToggleProps) {
  return (
    <button
      type="button"
      className={'fold-head' + (className === undefined ? '' : ' ' + className)}
      aria-expanded={open}
      disabled={disabled}
      onClick={onToggle}
      {...rest}
    >
      <FoldLabel label={label} count={count} unit={unit} />
    </button>
  );
}
