# member-gemini（Gemini 命令行成员）

Gemini 命令行（`gemini`）成员的插件入口。目前只管一件事：群会话彻底删掉后，把 Gemini 为这次会话的工作目录（`数据/会话/<编号>`）存在用户目录里的对话记录一起删；用户自己平时用命令行留下的记录一律不碰。成员进程本身由 `acp-driver` 按 `member-registry` 的启动参数拉起，风不碰它的登录。

## 已实现

- 订阅 `groups/session-deleted`：只在这个会话里有 Gemini 说过话时动手，删 `<家目录>/.gemini/tmp/<哈希>` 和 `<家目录>/.gemini/history/<哈希>` 两份记录。
- 哈希按会话文件夹现算（sha256 前 16 位），算出来的目录必须正好在 `.gemini/tmp` 或 `.gemini/history` 下一层；`history/<哈希>/.project_root` 写着别的工作目录时不删，只记一条日志。
- 用户自己开的项目哈希不一样，不会被碰到；工作目录是显式指定的项目文件夹或工作副本的会话，工作目录不是会话文件夹，也不会被删。
- 插件关掉时退订，不再去删文件。

## 计划开发

- Gemini 成员还没登记进 `member-registry`，也没有自己的启动参数；接的时候照 Claude 成员的做法，用风自己的 ACP 端拉起原样不改的官方 `gemini`，用户在官方程序里登自己的订阅。
- 补 Gemini 的登录体检、额度识别和用量上报。
