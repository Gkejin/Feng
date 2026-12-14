/**
 * 主窗口记住上次的位置、大小和是否最大化：关窗（收进托盘）和退出时记一次，下次打开照着摆。
 * 记的那块屏幕拔了、分辨率改小了，窗口落不到能看见的地方，就当没记过，回到首启的尺寸。
 */
import { readFileSync, renameSync, writeFileSync } from 'node:fs';

export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface WindowPlacement extends Rect {
  readonly maximized: boolean;
}

/** 放在数据文件夹「设置」里，跟着数据走，换电脑也带过去。 */
export const WINDOW_PLACEMENT_FILE = '窗口位置.json';

/** 至少这么大一块落在某块屏幕的可用区域里，才认上次的位置：标题栏露出来，人才拖得回来。 */
const MIN_VISIBLE_WIDTH = 200;
const MIN_VISIBLE_HEIGHT = 120;

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function parsePlacement(value: unknown): WindowPlacement | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const { x, y, width, height, maximized } = record;
  if (!isFiniteNumber(x) || !isFiniteNumber(y) || !isFiniteNumber(width) || !isFiniteNumber(height))
    return null;
  if (width <= 0 || height <= 0) return null;
  return {
    x: Math.round(x),
    y: Math.round(y),
    width: Math.round(width),
    height: Math.round(height),
    maximized: maximized === true,
  };
}

function overlap(a: Rect, b: Rect): { width: number; height: number } {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return { width: Math.max(0, width), height: Math.max(0, height) };
}

/**
 * 上次的位置还落在哪块屏幕上：露出的部分够大才认，并把大小收进那块屏幕的可用区域；
 * 一块都落不上（屏幕拔了、分辨率变了）返回 null，调用方按首启摆。
 */
export function placementOnScreen(
  saved: WindowPlacement,
  workAreas: readonly Rect[],
): WindowPlacement | null {
  let best: Rect | null = null;
  let bestArea = 0;
  for (const area of workAreas) {
    const shared = overlap(saved, area);
    if (shared.width < MIN_VISIBLE_WIDTH || shared.height < MIN_VISIBLE_HEIGHT) continue;
    if (shared.width * shared.height > bestArea) {
      best = area;
      bestArea = shared.width * shared.height;
    }
  }
  if (best === null) return null;
  const width = Math.min(saved.width, best.width);
  const height = Math.min(saved.height, best.height);
  // 收小以后整个挪进这块屏幕的可用区域：打开时窗口不会有一截在屏幕外。
  const x = Math.min(Math.max(saved.x, best.x), best.x + best.width - width);
  const y = Math.min(Math.max(saved.y, best.y), best.y + best.height - height);
  return { x, y, width, height, maximized: saved.maximized };
}

export function readPlacement(
  file: string,
  workAreas: readonly Rect[],
  read: (path: string) => string = (path) => readFileSync(path, 'utf8'),
): WindowPlacement | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(read(file));
  } catch {
    // 没记过、读不到或写坏了，都当第一次打开。
    return null;
  }
  const saved = parsePlacement(parsed);
  return saved === null ? null : placementOnScreen(saved, workAreas);
}

/** 先写同目录临时文件再改名替换：关窗时断电也只会留下上一次完整的那份。 */
export function writePlacement(
  file: string,
  placement: WindowPlacement,
  io: {
    readonly write: (path: string, text: string) => void;
    readonly rename: (from: string, to: string) => void;
  } = {
    write: (path, text) => writeFileSync(path, text, 'utf8'),
    rename: (from, to) => renameSync(from, to),
  },
): void {
  const temp = `${file}.${process.pid}.tmp`;
  io.write(temp, JSON.stringify(placement, null, 2) + '\n');
  io.rename(temp, file);
}

/** 键盘事件里认 F11：按下那一下、不带 Ctrl/Alt/Shift/Win，进出全屏。 */
export function isFullScreenToggle(input: {
  readonly type: string;
  readonly key: string;
  readonly control?: boolean;
  readonly alt?: boolean;
  readonly shift?: boolean;
  readonly meta?: boolean;
}): boolean {
  return (
    input.type === 'keyDown' &&
    input.key === 'F11' &&
    input.control !== true &&
    input.alt !== true &&
    input.shift !== true &&
    input.meta !== true
  );
}
