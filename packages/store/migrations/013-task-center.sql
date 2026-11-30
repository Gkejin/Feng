-- 任务中心：每件任务一行存整份 JSON；事件一行一条，看谁在什么时候做了什么；meta 一行存序号、暂停、谁当调度。
CREATE TABLE IF NOT EXISTS task_center_tasks (
  id TEXT PRIMARY KEY,
  data TEXT NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS task_center_events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL,
  at INTEGER NOT NULL,
  actor TEXT NOT NULL,
  kind TEXT NOT NULL,
  text TEXT NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS task_center_events_task ON task_center_events (task_id, seq);

CREATE TABLE IF NOT EXISTS task_center_meta (
  slot INTEGER PRIMARY KEY CHECK (slot = 1),
  data TEXT NOT NULL
) STRICT;
