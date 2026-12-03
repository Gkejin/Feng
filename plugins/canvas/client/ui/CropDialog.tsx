/**
 * 裁剪对话框：整张原图摆在中间，上面一个裁剪框，框外压暗。拖框内部是移动，拖四个角是改大小；
 * 框有焦点时方向键每次挪 1%（按住 Shift 挪 5%）。「还原原图」只是把框拉回整张，点「裁好了」才生效。
 */
import { Dialog } from "@host";
import { useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import type { Crop } from "./api";
import { FULL, moveCrop, resizeCrop, type Corner } from "./crop";

const CORNERS: readonly Corner[] = ["nw", "ne", "sw", "se"];
const CORNER_NAMES: Readonly<Record<Corner, string>> = {
  nw: "左上角",
  ne: "右上角",
  sw: "左下角",
  se: "右下角",
};

type Drag = { kind: "move" } | { kind: "corner"; corner: Corner };

export function CropDialog({
  url,
  initial,
  onCancel,
  onDone,
}: {
  readonly url: string;
  readonly initial: Crop;
  readonly onCancel: () => void;
  readonly onDone: (crop: Crop) => void;
}) {
  const [crop, setCrop] = useState<Crop>(initial);
  const stage = useRef<HTMLDivElement>(null);
  const drag = useRef<{ mode: Drag; x: number; y: number } | null>(null);

  const start = (mode: Drag) => (event: PointerEvent<HTMLElement>) => {
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { mode, x: event.clientX, y: event.clientY };
  };

  const onMove = (event: PointerEvent<HTMLElement>): void => {
    const current = drag.current;
    const rect = stage.current?.getBoundingClientRect();
    if (
      current === null ||
      rect === undefined ||
      rect.width === 0 ||
      rect.height === 0
    )
      return;
    const dx = (event.clientX - current.x) / rect.width;
    const dy = (event.clientY - current.y) / rect.height;
    drag.current = { ...current, x: event.clientX, y: event.clientY };
    setCrop((value) =>
      current.mode.kind === "move"
        ? moveCrop(value, dx, dy)
        : resizeCrop(value, current.mode.corner, dx, dy),
    );
  };

  const stop = (): void => {
    drag.current = null;
  };

  const onKey = (event: KeyboardEvent<HTMLDivElement>): void => {
    const step = event.shiftKey ? 0.05 : 0.01;
    const moves: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    };
    const move = moves[event.key];
    if (move === undefined) return;
    event.preventDefault();
    setCrop((value) => moveCrop(value, move[0], move[1]));
  };

  return (
    <Dialog.Root open onOpenChange={(next) => (next ? undefined : onCancel())}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content
          className="dialog dialog-wide cv-crop"
          aria-describedby={undefined}
        >
          <Dialog.Title className="dialog-title">裁剪图片</Dialog.Title>
          <div className="cv-crop-area">
            <div className="cv-crop-stage" ref={stage}>
              <img className="cv-crop-img" src={url} alt="" draggable={false} />
              <div
                className="cv-crop-box"
                role="group"
                tabIndex={0}
                aria-label="裁剪框：拖动移动，方向键微调"
                style={{
                  left: `${crop.x * 100}%`,
                  top: `${crop.y * 100}%`,
                  width: `${crop.width * 100}%`,
                  height: `${crop.height * 100}%`,
                }}
                onPointerDown={start({ kind: "move" })}
                onPointerMove={onMove}
                onPointerUp={stop}
                onPointerCancel={stop}
                onKeyDown={onKey}
              >
                {CORNERS.map((corner) => (
                  <span
                    key={corner}
                    className="cv-crop-corner"
                    data-corner={corner}
                    aria-label={`拖${CORNER_NAMES[corner]}改大小`}
                    onPointerDown={start({ kind: "corner", corner })}
                    onPointerMove={onMove}
                    onPointerUp={stop}
                    onPointerCancel={stop}
                  />
                ))}
              </div>
            </div>
          </div>
          <p className="cv-crop-tip">
            拖框移动，拖四角改大小
            <br />
            按方向键微调，按住 Shift 步子更大
          </p>
          <div className="dialog-actions cv-crop-actions">
            <button type="button" className="btn" onClick={() => setCrop(FULL)}>
              还原原图
            </button>
            <span className="cv-crop-spacer" />
            <button type="button" className="btn" onClick={onCancel}>
              取消
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => onDone(crop)}
            >
              裁好了
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
