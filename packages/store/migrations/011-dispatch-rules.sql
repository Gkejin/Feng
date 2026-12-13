-- 派活规则存档：整份规则 JSON 只占一行，slot 1 是唯一槽位，version 跟规则版本走。
CREATE TABLE IF NOT EXISTS dispatch_rules (
  slot INTEGER PRIMARY KEY CHECK (slot = 1),
  data TEXT NOT NULL,
  version INTEGER NOT NULL
) STRICT;
