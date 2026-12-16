/**
 * 往画板上放素材：「图片」按钮弹系统窗口选、粘贴、拖入、对话里「放进画布」，块里截帧、改色出的新素材。
 * 字节经外壳直接落进这张画布的「素材/」，不走 64 KB 上限的命令通道；
 * 放好后按扩展名分块：svg 是矢量块，mp4、webm 是视频块，别的是图片块。
 */
import type { PluginHost } from '@host';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ask, assetPathOf, type NodeKind } from './api';
import type { PutFile } from './board-context';
import { DEFAULT_SIZE, newId } from './flow-model';
import type { Placed } from './layout';
import { base64Of, placedNote, skippedOf, type SkippedFile } from './paste';
import { finishPlace, type PlaceRequest } from './place-request';

/** 一次放多块时排成网格：最多 4 列，块与块之间留 24 的缝；落点压着已有的就往右下错开。 */
const GRID_COLUMNS = 4;
const GRID_GAP = 24;
const STAGGER = 32;
/** 粘贴、拖入收哪些：图片和视频。 */
const ACCEPTED = /^(image|video)\//u;
const RETRY_HINT = '没放进来，再试一次；还是不行就点「图片」或「视频」选择';

type Note = { text: string; tone: 'ok' | 'warn' } | null;

/** 后端、外壳回来的每份素材：相对路径，读得到宽高就带上。 */
export function importedOf(value: unknown): PutFile[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item: unknown) => {
    if (typeof item !== 'object' || item === null) return [];
    const record = item as Record<string, unknown>;
    const src = assetPathOf(record['relative']);
    if (src === undefined) return [];
    const width = typeof record['width'] === 'number' ? record['width'] : undefined;
    const height = typeof record['height'] === 'number' ? record['height'] : undefined;
    return [
      {
        src,
        ...(width === undefined ? {} : { width }),
        ...(height === undefined ? {} : { height }),
      },
    ];
  });
}

/** 素材按扩展名是哪种块。 */
export function kindOfAsset(src: string): Exclude<NodeKind, 'text'> {
  const ext = src.slice(src.lastIndexOf('.') + 1).toLowerCase();
  if (ext === 'svg') return 'vector';
  if (ext === 'mp4' || ext === 'webm') return 'video';
  return 'image';
}

/** 外壳回的那份：新外壳回 {files, skipped}，旧外壳只回放好的那组；出错回 {error}。 */
function recordOf(reply: unknown): Record<string, unknown> {
  return typeof reply === 'object' && reply !== null && !Array.isArray(reply)
    ? (reply as Record<string, unknown>)
    : { files: reply };
}

/** 放好的素材以 at 为中心排成网格，块的高按原图宽高比算。 */
export function gridOf(
  files: readonly PutFile[],
  at: { x: number; y: number },
  taken: (x: number, y: number) => boolean,
): Placed[] {
  const sized = files.map((file) => {
    const kind = kindOfAsset(file.src);
    const width = DEFAULT_SIZE[kind].width;
    const height =
      file.width !== undefined && file.height !== undefined && file.width > 0
        ? Math.round((width * file.height) / file.width)
        : DEFAULT_SIZE[kind].height;
    return { file, kind, width, height };
  });
  const columns = Math.min(GRID_COLUMNS, Math.max(1, sized.length));
  const cell = Math.max(...sized.map((item) => item.width), 0);
  const rows: number[] = [];
  sized.forEach((item, index) => {
    const row = Math.floor(index / columns);
    rows[row] = Math.max(rows[row] ?? 0, item.height);
  });
  const width = columns * cell + (columns - 1) * GRID_GAP;
  const height = rows.reduce((sum, row) => sum + row, 0) + (rows.length - 1) * GRID_GAP;
  let left = at.x - width / 2;
  let top = at.y - height / 2;
  while (taken(left, top)) {
    left += STAGGER;
    top += STAGGER;
  }
  return sized.map((item, index) => {
    const row = Math.floor(index / columns);
    const above = rows.slice(0, row).reduce((sum, h) => sum + h + GRID_GAP, 0);
    return {
      id: newId(item.kind),
      type: item.kind,
      position: {
        x: Math.round(left + (index % columns) * (cell + GRID_GAP)),
        y: Math.round(top + above),
      },
      width: item.width,
      height: item.height,
      data: { src: item.file.src },
    };
  });
}

export function useBoardImport({
  host,
  name,
  loaded,
  place,
  center,
  placeBlocks,
  setNote,
}: {
  readonly host: PluginHost;
  readonly name: string;
  readonly loaded: boolean;
  readonly place: PlaceRequest | null;
  readonly center: () => { x: number; y: number };
  /** 把放好的素材摆上画板（一批全选中）。 */
  readonly placeBlocks: (files: readonly PutFile[], at: { x: number; y: number }) => void;
  readonly setNote: (note: Note) => void;
}) {
  const [importing, setImporting] = useState(false);
  const busy = useRef(false);
  const warn = useCallback(
    (text: string) => setNote(text === '' ? null : { text, tone: 'warn' }),
    [setNote],
  );

  /** 块里截帧、改色出的新素材：直接落盘，回放好的；没放好抛错，错误里写原因。 */
  const putFiles = useCallback(
    async (files: readonly { fileName: string; base64: string }[]): Promise<PutFile[]> => {
      const put = host.backend.putCanvasAsset;
      if (put === undefined) throw new Error('这一版风还不能直接存新素材，更新风后再试');
      const record = recordOf(await put({ canvas: name, files: [...files] }));
      if (typeof record['error'] === 'string') throw new Error(record['error']);
      const placed = importedOf(record['files']);
      const skipped = skippedOf(record['skipped']);
      if (placed.length === 0) {
        throw new Error(skipped[0]?.reason ?? '新素材没存上，再试一次');
      }
      return placed;
    },
    [host, name],
  );

  // 「图片」按钮：后端请外壳弹系统窗口选图。
  const addImages = useCallback(async () => {
    setImporting(true);
    warn('');
    const reply = await ask(host, 'canvas.import', { name });
    setImporting(false);
    if (!reply.ok) {
      warn(reply.error);
      return;
    }
    if (reply.fields['canceled'] === true) return;
    const files = importedOf(reply.fields['files']);
    setNote(placedNote(files.length, skippedOf(reply.fields['skipped'])));
    placeBlocks(files, center());
  }, [host, name, warn, setNote, placeBlocks, center]);

  // 粘贴、拖入、「视频」按钮：字节经外壳直接落进素材文件夹。
  const addFiles = useCallback(
    async (picked: readonly File[], at: { x: number; y: number }) => {
      if (busy.current) {
        warn('上一批还在放，稍等一下再放');
        return;
      }
      const put = host.backend.putCanvasAsset;
      const media = picked.filter((file) => ACCEPTED.test(file.type));
      const others: SkippedFile[] = picked
        .filter((file) => !ACCEPTED.test(file.type))
        .map((file) => ({ name: file.name, reason: '不是图片或视频，画布放不了' }));
      if (media.length === 0) {
        setNote(placedNote(0, others));
        return;
      }
      if (put === undefined) {
        warn('这一版风还不能粘贴或拖入，请点「图片」选择');
        return;
      }
      busy.current = true;
      setImporting(true);
      warn('');
      try {
        const payload = await Promise.all(
          media.map(async (file, index) => ({
            fileName: file.name === '' ? `粘贴-${Date.now().toString(36)}-${index}.png` : file.name,
            base64: await base64Of(file),
          })),
        );
        const record = recordOf(await put({ canvas: name, files: payload }));
        if (typeof record['error'] === 'string') {
          warn(record['error']);
          return;
        }
        const files = importedOf(record['files']);
        const skipped = [...others, ...skippedOf(record['skipped'])];
        const missing = media.length - files.length - skippedOf(record['skipped']).length;
        for (let i = 0; i < missing; i += 1) skipped.push({ name: '', reason: '没放进来' });
        setNote(placedNote(files.length, skipped));
        placeBlocks(files, at);
      } catch {
        warn(RETRY_HINT);
      } finally {
        busy.current = false;
        setImporting(false);
      }
    },
    [host, name, warn, setNote, placeBlocks],
  );

  // 对话里「放进画布」：外壳照导入规矩按路径拷进素材，摆在视野正中，页顶说放进了哪张。
  const placed = useRef(0);
  useEffect(() => {
    if (place === null || !loaded || placed.current === place.seq || busy.current) return;
    placed.current = place.seq;
    const put = host.backend.putCanvasAsset;
    if (put === undefined) {
      warn('这一版风还不能从对话放图进画布，请点「图片」选择');
      finishPlace(place);
      return;
    }
    busy.current = true;
    setImporting(true);
    warn('');
    // files 留空，paths 给外壳：类型上没列 paths，外壳和预加载都收（见 apps/shell/src/canvas-import.ts）。
    const payload = { canvas: name, files: [], paths: [place.path] } as Parameters<typeof put>[0];
    void put(payload)
      .then((reply) => {
        const record = recordOf(reply);
        if (typeof record['error'] === 'string') {
          warn(record['error']);
          return;
        }
        const files = importedOf(record['files']);
        if (files.length === 0) {
          setNote(
            placedNote(0, skippedOf(record['skipped'])) ?? {
              text: '图片没放进来，再试一次',
              tone: 'warn',
            },
          );
          return;
        }
        placeBlocks(files, center());
        setNote({ text: `已放进「${name}」`, tone: 'ok' });
      })
      .catch(() => warn('图片没放进来，再试一次；还是不行就点「图片」选择'))
      .finally(() => {
        busy.current = false;
        setImporting(false);
        finishPlace(place);
      });
  }, [place, loaded, host, name, warn, setNote, placeBlocks, center]);

  return { importing, putFiles, addFiles, addImages };
}
