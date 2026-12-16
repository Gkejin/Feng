-- G5 定时任务：条目加名字和结果回送会话两列（老条目这两列是空，照常读），另建一张历次运行记录表。
-- 先按原结构补一张空表（个别老库没走过 010），已有这张表的跳过，表里的记录一行不动。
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

ALTER TABLE schedules ADD COLUMN name TEXT;
ALTER TABLE schedules ADD COLUMN result_session_id TEXT;

-- 一次运行一行，按 id（即任务编号）覆盖；时间列存 ISO 字符串。删定时任务时连它的运行记录一起删。
CREATE TABLE IF NOT EXISTS schedule_runs (
  id TEXT PRIMARY KEY NOT NULL,
  schedule_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  "trigger" TEXT NOT NULL,
  planned_at TEXT NOT NULL,
  started_at TEXT NOT NULL,
  status TEXT NOT NULL,
  finished_at TEXT,
  result TEXT,
  error TEXT
) STRICT;

CREATE INDEX IF NOT EXISTS schedule_runs_by_schedule ON schedule_runs (schedule_id, started_at);
