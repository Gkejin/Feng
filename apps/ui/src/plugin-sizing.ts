export interface ResizeSize {
  readonly w: number;
  readonly h: number;
}

export function resizeParams(w: number, h: number): ResizeSize {
  return { w, h };
}

export function applyResizeHeight(current: number, params: ResizeSize, maxHeight: number): number {
  if (!Number.isFinite(params.h) || params.h <= 0) {
    return current;
  }
  return Math.min(params.h, maxHeight);
}

export interface ResizeReporterOptions {
  readonly send: (params: ResizeSize) => void;
  readonly raf: (callback: () => void) => number;
  readonly intervalMs?: number;
}

/** ResizeObserver 的回调节流：只把最后一次尺寸放进消息，不回读接收方布局。 */
export function createResizeReporter(
  options: ResizeReporterOptions,
): (w: number, h: number) => void {
  const intervalMs = options.intervalMs ?? 100;
  let pending: ResizeSize | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  return (w: number, h: number) => {
    pending = resizeParams(w, h);
    if (timer !== undefined) {
      return;
    }
    timer = setTimeout(() => {
      timer = undefined;
      const size = pending;
      pending = null;
      if (size !== null) {
        options.raf(() => options.send(size));
      }
    }, intervalMs);
  };
}
