/**
 * 往图片块上加字：写字、选位置（九个方位）、字号和颜色。字不改原图，导出时画进去。
 */
import { Dialog } from '@host';
import { useState } from 'react';

export interface LabelDraft {
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly size: number;
  readonly color: string;
}

const SPOTS: readonly { label: string; x: number; y: number }[] = [
  { label: '左上', x: 0.2, y: 0.12 },
  { label: '上方居中', x: 0.5, y: 0.12 },
  { label: '右上', x: 0.8, y: 0.12 },
  { label: '左边', x: 0.2, y: 0.5 },
  { label: '正中', x: 0.5, y: 0.5 },
  { label: '右边', x: 0.8, y: 0.5 },
  { label: '左下', x: 0.2, y: 0.88 },
  { label: '下方居中', x: 0.5, y: 0.88 },
  { label: '右下', x: 0.8, y: 0.88 },
];

const SIZES: readonly { label: string; size: number }[] = [
  { label: '小', size: 0.05 },
  { label: '中', size: 0.08 },
  { label: '大', size: 0.14 },
];

export function LabelDialog({
  color,
  onCancel,
  onDone,
}: {
  /** 颜色选择框的初值：画板上文字的颜色。 */
  readonly color: string;
  readonly onCancel: () => void;
  readonly onDone: (draft: LabelDraft) => void;
}) {
  const [text, setText] = useState('');
  const [spot, setSpot] = useState(1);
  const [size, setSize] = useState(1);
  const [ink, setInk] = useState(color);
  const where = SPOTS[spot] ?? SPOTS[1]!;
  const height = SIZES[size] ?? SIZES[1]!;

  return (
    <Dialog.Root open onOpenChange={(open) => (open ? undefined : onCancel())}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="dialog" aria-describedby={undefined}>
          <Dialog.Title className="dialog-title">在图上加字</Dialog.Title>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (text.trim() === '') return;
              onDone({ text: text.trim(), x: where.x, y: where.y, size: height.size, color: ink });
            }}
          >
            <label className="field">
              <span className="field-label">写什么</span>
              <input
                className="field-input"
                value={text}
                autoFocus
                maxLength={500}
                onChange={(event) => setText(event.target.value)}
              />
            </label>
            <label className="field">
              <span className="field-label">放在哪儿</span>
              <select
                className="field-input"
                value={spot}
                onChange={(event) => setSpot(Number(event.target.value))}
              >
                {SPOTS.map((item, index) => (
                  <option key={item.label} value={index}>
                    {item.label}
                  </option>
                ))}
              </select>
            </label>
            <fieldset className="field">
              <legend className="field-label">字号</legend>
              <div className="cv-segment" role="radiogroup" aria-label="字号">
                {SIZES.map((item, index) => (
                  <button
                    key={item.label}
                    type="button"
                    role="radio"
                    aria-checked={size === index}
                    className="cv-segment-item"
                    onClick={() => setSize(index)}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </fieldset>
            <label className="field">
              <span className="field-label">颜色</span>
              <input
                className="cv-color"
                type="color"
                value={ink}
                onChange={(event) => setInk(event.target.value)}
              />
            </label>
            <div className="dialog-actions">
              <button type="button" className="btn" onClick={onCancel}>
                取消
              </button>
              <button type="submit" className="btn btn-primary" disabled={text.trim() === ''}>
                加上
              </button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
