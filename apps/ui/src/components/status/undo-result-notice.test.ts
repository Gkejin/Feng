import { describe, expect, it } from 'vitest';
import type { WorktreeUndoResult } from '@feng/contracts';
import {
  acceptUndoResult,
  fileNameOf,
  undoCenterShowingIn,
  undoResultNoticeOf,
  UNDO_NOTICE_AUTO_CLOSE_MS,
} from './useUndoResultNotice';

function result(overrides: Partial<WorktreeUndoResult> = {}): WorktreeUndoResult {
  return {
    resultId: 'r1',
    kind: 'done',
    entryId: 'u1',
    relativePath: 'src/界面/首页.tsx',
    reason: '',
    ...overrides,
  };
}

describe('撤回结果的窗口级提示', () => {
  it('撤回了：普通提示条写文件名，8 秒自己收', () => {
    expect(undoResultNoticeOf(result())).toEqual({
      resultId: 'r1',
      kind: 'done',
      entryId: 'u1',
      text: '已撤回：首页.tsx',
      tone: 'neutral',
      role: 'status',
      autoCloseMs: UNDO_NOTICE_AUTO_CLOSE_MS,
    });
  });

  it('审批没通过：普通提示条，8 秒自己收', () => {
    const view = undoResultNoticeOf(result({ kind: 'denied', reason: '审批没通过' }));
    expect(view.text).toBe('没撤回：审批没通过，文件保持原样');
    expect(view.tone).toBe('neutral');
    expect(view.autoCloseMs).toBe(UNDO_NOTICE_AUTO_CLOSE_MS);
  });

  it('别的原因没撤成：失败色、role=alert，关掉才收', () => {
    const view = undoResultNoticeOf(result({ kind: 'failed', reason: '副本已经删了' }));
    expect(view.text).toBe('撤回没成：副本已经删了');
    expect(view.tone).toBe('danger');
    expect(view.role).toBe('alert');
    expect(view.autoCloseMs).toBeNull();
    expect(undoResultNoticeOf(result({ kind: 'failed', reason: ' ' })).text).toBe(
      '撤回没成：原因没报上来，到撤回中心看那一条',
    );
  });

  it('文件名取路径最后一段，没有路径写「这处改动」', () => {
    expect(fileNameOf('a\\b\\c.md')).toBe('c.md');
    expect(fileNameOf('')).toBe('这处改动');
  });

  it('同一个结果只提示一次', () => {
    const seen = new Set<string>();
    expect(acceptUndoResult(seen, result(), false)).not.toBeNull();
    expect(acceptUndoResult(seen, result(), false)).toBeNull();
    expect(acceptUndoResult(seen, result({ resultId: 'r2' }), false)).not.toBeNull();
  });

  it('撤回中心开着且看得见时不出，关上后同一个结果也不补出', () => {
    const seen = new Set<string>();
    expect(acceptUndoResult(seen, result(), true)).toBeNull();
    expect(acceptUndoResult(seen, result(), false)).toBeNull();
  });

  it('认撤回中心开没开着：要有它的对话框，窗口还得在前台', () => {
    expect(undoCenterShowingIn(['设置', '撤回中心'], true)).toBe(true);
    expect(undoCenterShowingIn(['撤回中心'], false)).toBe(false);
    expect(undoCenterShowingIn(['设置'], true)).toBe(false);
  });
});
