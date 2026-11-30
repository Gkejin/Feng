-- M8 群、消息时间线、会话元数据与头像引用：迁移写法沿用 M7，全部严格表。
CREATE TABLE IF NOT EXISTS groups (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  roles TEXT NOT NULL,
  members TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY NOT NULL,
  group_id TEXT NOT NULL REFERENCES groups(id),
  title TEXT NOT NULL,
  title_source TEXT NOT NULL,
  archived INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS sessions_group_id_idx ON sessions (group_id);
CREATE INDEX IF NOT EXISTS sessions_title_idx ON sessions (title);

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY NOT NULL,
  session_id TEXT NOT NULL REFERENCES sessions(id),
  group_id TEXT NOT NULL REFERENCES groups(id),
  text TEXT NOT NULL,
  member_id TEXT NOT NULL,
  role TEXT NOT NULL,
  at INTEGER NOT NULL,
  seq INTEGER NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS messages_session_time_idx ON messages (session_id, at, seq);

-- 活动收件箱、用量与占用记录：背后数据由 M5 的 usage/updated、context/compacted、member/attention 事件写入。
CREATE TABLE IF NOT EXISTS activity_inbox (
  id TEXT PRIMARY KEY NOT NULL,
  session_id TEXT NOT NULL REFERENCES sessions(id),
  group_id TEXT NOT NULL REFERENCES groups(id),
  member_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  reason TEXT NOT NULL,
  message TEXT NOT NULL,
  read INTEGER NOT NULL DEFAULT 0,
  at INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS usage_daily (
  day TEXT NOT NULL,
  member_id TEXT NOT NULL,
  used INTEGER NOT NULL,
  size INTEGER NOT NULL,
  cost REAL,
  at INTEGER NOT NULL,
  PRIMARY KEY (day, member_id)
) STRICT;

CREATE TABLE IF NOT EXISTS context_compactions (
  id TEXT PRIMARY KEY NOT NULL,
  session_id TEXT NOT NULL REFERENCES sessions(id),
  member_id TEXT NOT NULL,
  status TEXT NOT NULL,
  summary TEXT NOT NULL,
  at INTEGER NOT NULL
) STRICT;

-- 头像文件放在应用数据目录，库里只存文件名/相对引用；没上传时接口返回默认图标名。
CREATE TABLE IF NOT EXISTS avatar_refs (
  kind TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  name TEXT NOT NULL,
  reference TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (kind, owner_id)
) STRICT;
