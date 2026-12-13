CREATE TABLE IF NOT EXISTS worktrees (
  id TEXT PRIMARY KEY NOT NULL,
  task_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  repo_path TEXT NOT NULL,
  worktree_path TEXT NOT NULL,
  branch TEXT NOT NULL,
  base_ref TEXT NOT NULL,
  allowed_paths TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  merged_commit TEXT,
  pre_merge_head TEXT,
  merged_at INTEGER,
  undo_deadline INTEGER
) STRICT;

CREATE INDEX IF NOT EXISTS worktrees_task_id_idx ON worktrees (task_id);
CREATE INDEX IF NOT EXISTS worktrees_repo_path_idx ON worktrees (repo_path);
CREATE UNIQUE INDEX IF NOT EXISTS worktrees_branch_idx ON worktrees (branch);
CREATE UNIQUE INDEX IF NOT EXISTS worktrees_worktree_path_idx ON worktrees (worktree_path);
