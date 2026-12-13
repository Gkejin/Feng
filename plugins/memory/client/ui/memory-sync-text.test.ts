import { describe, expect, it } from 'vitest';
import { SYNC_CLIENTS_EXPLAIN, SYNCED_TO_CLIENTS, syncedLine } from './memory-sync-text';

describe('记忆页同步成功那行', () => {
  it('没设记忆同步目录、路径是空串时，不写空文件名', () => {
    expect(syncedLine('')).toEqual({ kind: 'clients', text: SYNCED_TO_CLIENTS });
    expect(SYNCED_TO_CLIENTS).toBe('已同步到勾上的 AI 应用');
  });

  it('只有空白的路径也算没设', () => {
    expect(syncedLine('   ').kind).toBe('clients');
  });

  it('有路径照旧写到哪个文件', () => {
    expect(syncedLine('D:/记忆/通用记忆.md')).toEqual({
      kind: 'file',
      path: 'D:/记忆/通用记忆.md',
    });
  });
});

describe('同步到其他 AI 应用的说明', () => {
  it('讲清写什么、什么时候更新、取消会怎样', () => {
    expect(SYNC_CLIENTS_EXPLAIN).toBe(
      '勾上的 AI 应用：风把你的通用记忆和这家的专属规则写进它的记忆文件，单独占一段；勾上、取消、改了通用记忆或专属规则都马上更新。取消勾选就把这段删掉，文件里别的内容不动。',
    );
  });
});
