/**
 * 记忆页「同步到其他 AI 应用」一块的说明和同步成功那行。
 * 勾上的 AI 应用写进通用记忆加这家的专属规则，不依赖记忆同步目录；没设目录时成功结果里的路径是空串，
 * 这时成功那行写「已同步到勾上的 AI 应用」，不写空文件名。
 */

/** 「同步到其他 AI 应用」标题下的说明。 */
export const SYNC_CLIENTS_EXPLAIN =
  '勾上的 AI 应用：风把你的通用记忆和这家的专属规则写进它的记忆文件，单独占一段；勾上、取消、改了通用记忆或专属规则都马上更新。取消勾选就把这段删掉，文件里别的内容不动。';

/** 没设记忆同步目录、只同步了 AI 应用时，成功那行的话。 */
export const SYNCED_TO_CLIENTS = '已同步到勾上的 AI 应用';

export type SyncedLine =
  | { readonly kind: 'clients'; readonly text: string }
  | { readonly kind: 'file'; readonly path: string };

/** 同步成功那行写什么：路径是空的写「已同步到勾上的 AI 应用」，有路径照旧写到哪个文件。 */
export function syncedLine(path: string): SyncedLine {
  return path.trim() === '' ? { kind: 'clients', text: SYNCED_TO_CLIENTS } : { kind: 'file', path };
}
