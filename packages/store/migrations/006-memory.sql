-- M11 记忆三层：记忆块、改动日志与撤销回退。scope=member 时 group_id 按设置留空或带群编号。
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

CREATE INDEX IF NOT EXISTS memory_blocks_scope_idx ON memory_blocks (scope, group_id, member_id, label);
CREATE INDEX IF NOT EXISTS memory_blocks_member_idx ON memory_blocks (member_id, scope, group_id);

CREATE TABLE IF NOT EXISTS memory_changes (
  id TEXT PRIMARY KEY NOT NULL,
  block_id TEXT NOT NULL REFERENCES memory_blocks(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  before_text TEXT NOT NULL,
  after_text TEXT NOT NULL,
  actor TEXT NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS memory_changes_block_idx ON memory_changes (block_id, version, created_at);
