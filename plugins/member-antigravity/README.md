# member-antigravity（Antigravity 成员）

Antigravity 命令行（`agy acp`）成员的插件入口。目前只管一件事：群会话彻底删掉后，把 Antigravity 为这次会话的工作目录（`数据/会话/<编号>`）存在用户目录里的对话记录一起删；用户自己平时用命令行留下的记录一律不碰。成员进程本身由 `acp-driver` 按 `member-registry` 的启动参数拉起（谷歌那池和 Claude 那池是同一个命令行），风不碰它的登录和设置。

## 已实现

- 订阅 `groups/session-deleted`：只在这个会话里有 Antigravity 说过话时动手。
- Antigravity 不按项目分目录、只按对话分（`conversations/<对话编号>.db`、`brain/<对话编号>/`），所以按它自己写的 `history.jsonl` 认：`workspace` 正好等于这次会话文件夹的对话才删，用户自己开的项目（`workspace` 是项目目录）一律留着。
- 对话编号要过格式校验、算出来的路径要落在 `.gemini/antigravity-cli` 下，否则不删并记一条日志；`history.jsonl` 只读不写，那是用户自己的输入历史。
- 插件关掉时退订，不再去删文件。

## 计划开发

- 对话与工作目录的对应关系目前只认 `history.jsonl` 里写了 `conversationId` 的那些行；等 Antigravity 的对话摘要库（`conversation_summaries.db` 的 `workspace_uris`）有稳定的只读读法，再补上没写编号的那些对话。
- 补 Antigravity 的额度识别与用量上报（现在只在它自己的窗口里看）。
