/**
 * 别处递来的记忆草稿（资料库「存进记忆」）：当场答应接住，开记忆页放到这一拍跑完以后。
 * 递草稿的那边接着会收起自己的整页（layout.show），收整页时宿主会请记忆页让位；
 * 当场开页就会被这一下收掉，所以等它跑完再开。
 */

/** 草稿事件里带的两样；类型不对就当没递来。 */
export interface MemoryDraftDetail {
  readonly label: string;
  readonly text: string;
}

function readDetail(event: Event): MemoryDraftDetail | null {
  const detail = (event as CustomEvent<{ text?: unknown; label?: unknown }>).detail;
  if (typeof detail?.text !== 'string' || typeof detail?.label !== 'string') return null;
  return { label: detail.label, text: detail.text };
}

/**
 * 造一个接草稿的监听：认得的就 preventDefault（告诉递草稿的那边有人接了），
 * 等当前这一拍跑完再交给 open；认不得的不拦，递的那边照「没人接」告诉人。
 */
export function memoryDraftListener(
  open: (label: string, text: string) => void,
  later: (run: () => void) => void = queueMicrotask,
): (event: Event) => void {
  return (event) => {
    const detail = readDetail(event);
    if (detail === null) return;
    event.preventDefault();
    later(() => open(detail.label, detail.text));
  };
}
