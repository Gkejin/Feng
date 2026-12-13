/**
 * 画布界面跟插件后端说话：发 canvas/command（带 requestId），等 canvas/state 里同一个 requestId 的回执。
 * 回执的解析写成纯函数，单测直接引。
 */
import type { PluginHost } from '@host';

const STATE_EVENT = 'canvas/state';
/** 后端一直不回就当失败：读写本机文件，正常一两百毫秒内就回。 */
const REPLY_TIMEOUT_MS = 15_000;
/** 导入、导出要等人在系统窗口里选文件或文件夹，人慢慢选也不算没响应。 */
const PICKER_TIMEOUT_MS = 10 * 60_000;

/** 一条命令最多等多久回执：导入、导出按人选文件的工夫算，别的按读写本机文件算。 */
export function replyTimeoutOf(op: string): number {
  return op === 'canvas.import' || op === 'canvas.export' ? PICKER_TIMEOUT_MS : REPLY_TIMEOUT_MS;
}

export interface CanvasSummary {
  readonly name: string;
  readonly updatedAt: number;
}

interface Box {
  readonly width?: number;
  readonly height?: number;
}

/** 裁剪框：按原图宽高的比例记（0~1），换了分辨率也对得上；原图不动。 */
export interface Crop {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** 画布里一块东西，和 画布.json 里 nodes 一项同形。 */
export type StoredNode =
  | {
      readonly id: string;
      readonly type: 'text';
      readonly position: { readonly x: number; readonly y: number };
      readonly data: { readonly text: string } & Box;
    }
  | {
      readonly id: string;
      readonly type: 'image';
      readonly position: { readonly x: number; readonly y: number };
      /** src 是画布文件夹里「素材/」下的相对路径。 */
      readonly data: { readonly src: string; readonly crop?: Crop } & Box;
    };

export interface StoredEdge {
  readonly id: string;
  readonly source: string;
  readonly target: string;
}

export interface StoredCanvas {
  readonly nodes: readonly StoredNode[];
  readonly edges: readonly StoredEdge[];
}

export type Reply =
  | { readonly ok: true; readonly fields: Record<string, unknown> }
  | {
      readonly ok: false;
      readonly error: string;
      /** 存盘时别处先存过（后端回 conflict）：fields 里带着磁盘上最新的画布。 */
      readonly conflict?: { readonly fields: Record<string, unknown> };
    };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function finite(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** 存盘撞上别处先存过时的那句话：已经换成最新的，刚才没存上的几步丢了。 */
export const CONFLICT_TEXT = '这张画布刚在别处改过，已换成最新的，刚才这几步没存上';

/** 后端回的错误码换成一句人话；不认识的原样带上，方便对日志。 */
export function errorText(code: string): string {
  switch (code) {
    case 'unknown-op':
      return '这个版本的风还不支持这个操作，更新风后再试';
    case 'timeout':
      return '画布没有响应，再试一次；一直这样就重启风';
    case 'invalid-name':
      return '名字不能有斜杠、冒号这类符号，也不能超过 60 个字';
    case 'exists':
      return '已经有同名的画布了，换个名字';
    case 'not-found':
      return '这个画布找不到了，可能被移走或删掉了';
    case 'bad-file':
      return '这个画布的文件损坏了，打不开，新建一个画布接着用';
    default:
      return code === '' ? '出了没认出来的错，再试一次；一直这样就重启风' : code;
  }
}

/** 从 canvas/state 事件里认出某个 requestId 的回执；不是这一条返回 null。 */
export function replyOf(event: unknown, requestId: string): Reply | null {
  if (!isRecord(event)) return null;
  const state = isRecord(event['state']) ? event['state'] : event;
  if (state['requestId'] !== requestId) return null;
  if (state['ok'] === true) return { ok: true, fields: state };
  if (state['conflict'] === true) {
    return { ok: false, error: CONFLICT_TEXT, conflict: { fields: state } };
  }
  const error = typeof state['error'] === 'string' ? state['error'] : '';
  return { ok: false, error: errorText(error) };
}

export function summariesOf(value: unknown): CanvasSummary[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!isRecord(item) || typeof item['name'] !== 'string' || item['name'] === '') return [];
    return [{ name: item['name'], updatedAt: finite(item['updatedAt']) ?? 0 }];
  });
}

/** 裁剪框四个数都得在 0~1 里、宽高大于 0、不出原图；不合格当没裁。 */
export function cropOf(value: unknown): Crop | undefined {
  if (!isRecord(value)) return undefined;
  const x = finite(value['x']);
  const y = finite(value['y']);
  const width = finite(value['width']);
  const height = finite(value['height']);
  if (x === undefined || y === undefined || width === undefined || height === undefined) {
    return undefined;
  }
  const inside = x >= 0 && y >= 0 && width > 0 && height > 0;
  return inside && x + width <= 1.0001 && y + height <= 1.0001
    ? { x, y, width, height }
    : undefined;
}

/** 素材路径只认「素材/」下的相对路径，带 .. 或绝对路径的不要。 */
export function assetPathOf(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const path = value.replaceAll('\\', '/');
  if (!path.startsWith('素材/') || path.split('/').includes('..')) return undefined;
  return path;
}

/** 读回来的画布只留界面认得的：未知类型、缺 id、坐标不是数、图片路径不对的都丢掉。 */
export function canvasOf(value: unknown): StoredCanvas {
  if (!isRecord(value)) return { nodes: [], edges: [] };
  const rawNodes = Array.isArray(value['nodes']) ? value['nodes'] : [];
  const nodes = rawNodes.flatMap((item): StoredNode[] => {
    if (!isRecord(item) || typeof item['id'] !== 'string') return [];
    const position = isRecord(item['position']) ? item['position'] : {};
    const x = finite(position['x']);
    const y = finite(position['y']);
    if (x === undefined || y === undefined) return [];
    const data = isRecord(item['data']) ? item['data'] : {};
    const width = finite(data['width']);
    const height = finite(data['height']);
    const box = {
      ...(width === undefined ? {} : { width }),
      ...(height === undefined ? {} : { height }),
    };
    if (item['type'] === 'text') {
      const text = typeof data['text'] === 'string' ? data['text'] : '';
      return [{ id: item['id'], type: 'text', position: { x, y }, data: { text, ...box } }];
    }
    if (item['type'] === 'image') {
      const src = assetPathOf(data['src']);
      if (src === undefined) return [];
      const crop = cropOf(data['crop']);
      return [
        {
          id: item['id'],
          type: 'image',
          position: { x, y },
          data: { src, ...(crop === undefined ? {} : { crop }), ...box },
        },
      ];
    }
    return [];
  });
  const ids = new Set(nodes.map((node) => node.id));
  const rawEdges = Array.isArray(value['edges']) ? value['edges'] : [];
  const edges = rawEdges.flatMap((item): StoredEdge[] => {
    if (!isRecord(item)) return [];
    const { id, source, target } = item;
    if (typeof id !== 'string' || typeof source !== 'string' || typeof target !== 'string') {
      return [];
    }
    return ids.has(source) && ids.has(target) ? [{ id, source, target }] : [];
  });
  return { nodes, edges };
}

let sequence = 0;

/** 发一条命令，等它的回执；超时、发不出去都回 ok:false，不抛。 */
export function ask(
  host: PluginHost,
  op: string,
  fields: Record<string, unknown> = {},
): Promise<Reply> {
  sequence += 1;
  const requestId = `canvas-${Date.now().toString(36)}-${sequence}`;
  return new Promise<Reply>((resolve) => {
    let settled = false;
    const finish = (reply: Reply): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      stop();
      resolve(reply);
    };
    const stop = host.events.on(STATE_EVENT, (event) => {
      const reply = replyOf(event, requestId);
      if (reply !== null) finish(reply);
    });
    const timer = setTimeout(
      () => finish({ ok: false, error: errorText('timeout') }),
      replyTimeoutOf(op),
    );
    host.backend.command({ ...fields, op, requestId }).catch((error: unknown) => {
      host.log.error(`画布命令 ${op} 没发出去`, error);
      finish({ ok: false, error: '画布还没准备好，稍等一下再试；一直这样就重启风' });
    });
  });
}
