-- M19 调度存档：时间列统一存 ISO 字符串，整条记录按 id 覆盖。
CREATE TABLE IF NOT EXISTS schedules (
  id TEXT PRIMARY KEY NOT NULL,
  cron TEXT NOT NULL,
  timezone TEXT NOT NULL,
  "text" TEXT NOT NULL,
  member_id TEXT NOT NULL,
  session_mode TEXT NOT NULL,
  session_id TEXT,
  worktree TEXT,
  catch_up TEXT NOT NULL,
  paused INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  last_run TEXT,
  resumed_at TEXT,
  anchor_at TEXT
) STRICT;
