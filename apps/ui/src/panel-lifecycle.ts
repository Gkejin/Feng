export interface HiddenPanelRetainer {
  hide(): void;
  show(): void;
  dispose(): void;
}

/** 面板切走先保活（滚动位置和表单状态还在），超过约定时间才真正销毁。 */
export function createHiddenPanelRetainer(options: {
  readonly destroy: () => void;
  readonly timeoutMs?: number;
}): HiddenPanelRetainer {
  const timeoutMs = options.timeoutMs ?? 60_000;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cancel = (): void => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  };
  return {
    hide() {
      cancel();
      timer = setTimeout(() => {
        timer = undefined;
        options.destroy();
      }, timeoutMs);
    },
    show: cancel,
    dispose: cancel,
  };
}
