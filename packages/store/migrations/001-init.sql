-- 设置项：value 是当前生效值，default_value_at_version 记这条默认值出自哪个版本，
-- 升级后默认值变了要能标「默认值已更新，你的值仍生效」。
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY NOT NULL,
  value TEXT NOT NULL,
  default_value_at_version TEXT NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;

-- 整份设置的快照：恢复默认前先落一份，坏值回退与一键还原都用它。
CREATE TABLE IF NOT EXISTS settings_snapshot (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at INTEGER NOT NULL,
  payload TEXT NOT NULL
) STRICT;

-- 库级元信息，键值对。
CREATE TABLE IF NOT EXISTS store_meta (
  name TEXT PRIMARY KEY NOT NULL,
  value TEXT NOT NULL
) STRICT;
