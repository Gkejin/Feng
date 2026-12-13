-- M11 便签软删：deleted_at 有值表示已删，列表、读取和新对话首条都不带它；撤销找回。
-- 有些老库只造了任务中心那几张表（user_version 停在 18）：先按原结构补一张空表，再统一加列；
-- 已有这张表的库 CREATE IF NOT EXISTS 直接跳过，表里的记录一行不动。
CREATE TABLE IF NOT EXISTS memory_blocks (
  id TEXT PRIMARY KEY NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('group', 'member')),
  group_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  label TEXT NOT NULL,
  content TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  limit_bytes INTEGER NOT NULL DEFAULT 8192,
  limit_lines INTEGER NOT NULL DEFAULT 200,
  updated_at INTEGER NOT NULL
) STRICT;

ALTER TABLE memory_blocks ADD COLUMN deleted_at INTEGER;
