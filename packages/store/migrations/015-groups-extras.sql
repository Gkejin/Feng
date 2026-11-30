-- 群服务重启后还在的东西：会话的归档时刻；排队等发的话、输入框里没发的草稿、收件箱、用量、压缩记录、预览，
-- 按「类别 + 编号」整份存成 JSON，读回来原样摊开（形状由群服务定，和 messages.extra 一个写法）。
ALTER TABLE sessions ADD COLUMN archived_at INTEGER;

CREATE TABLE IF NOT EXISTS group_extras (
  kind TEXT NOT NULL,
  id TEXT NOT NULL,
  payload TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (kind, id)
) STRICT;

-- 004 建的这三张表从来没有代码写过，形状也和现在的数据对不上（用量的 token 数可以是「没报」）：
-- 收件箱、用量、压缩记录改存进上面这张表，三张空表删掉，免得以后有人以为数据在那里。
DROP TABLE IF EXISTS activity_inbox;
DROP TABLE IF EXISTS usage_daily;
DROP TABLE IF EXISTS context_compactions;
