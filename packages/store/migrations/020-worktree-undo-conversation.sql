-- 工作副本改动记录带上派活对话号：旧行留空串，右栏据此只列本段对话改的文件。
-- 有些老库只造了任务中心那几张表（user_version 停在 18）：先按原结构补一张空表，再统一加列；
-- 已有这张表的库 CREATE IF NOT EXISTS 直接跳过，表里的记录一行不动。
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

ALTER TABLE worktree_undo_entries ADD COLUMN conversation_id TEXT NOT NULL DEFAULT '';
