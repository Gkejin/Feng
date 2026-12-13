-- 工作副本写入撤销快照：只存风经写命令留下的文本，不收用户未跟踪的文件。
CREATE TABLE IF NOT EXISTS worktree_undo_entries (
  id TEXT PRIMARY KEY NOT NULL,
  worktree_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  path TEXT NOT NULL,
  relative_path TEXT NOT NULL,
  kind TEXT NOT NULL,
  risk TEXT NOT NULL,
  state TEXT NOT NULL,
  reason TEXT NOT NULL,
  before_text TEXT,
  after_text TEXT NOT NULL,
  before_hash TEXT,
  after_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  deadline INTEGER NOT NULL,
  undone_at INTEGER
) STRICT;

CREATE INDEX IF NOT EXISTS worktree_undo_worktree_idx ON worktree_undo_entries (worktree_id, created_at DESC);
CREATE INDEX IF NOT EXISTS worktree_undo_state_idx ON worktree_undo_entries (state, created_at DESC);
