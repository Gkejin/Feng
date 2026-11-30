-- 会话「最近删除」：删会话先进这里，过了保留期（默认 7 天）才连消息一起彻底删；期间能恢复。
ALTER TABLE sessions ADD COLUMN deleted_at INTEGER;
