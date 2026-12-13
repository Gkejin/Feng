# member-claude（Claude Code 成员）

风自己的 ACP 端：驱动按 ACP 跟它说话，它拉起用户自己装的、原样不改的官方 `claude` 程序，用 claude 的无界面模式（`-p`，一行一个 JSON）收发。用户在官方程序里登录自己的账号，风不碰登录。供 `member-registry` 调用；另有一个只做会话记录清理的后端入口（`server/index.mjs`，见下）。

为什么不用别人的转接程序：那些转接程序底下是 Agent SDK，官方规定用 Agent SDK 做的产品要用 API 密钥、不能配订阅登录；用户拿自己的订阅登录原样不改的 Claude Code，官方写明不禁止。出处：[法律与合规](https://code.claude.com/docs/en/legal-and-compliance)，2026-11-30 核过。

## 已实现

- 启动：成员注册表经 `where claude` 找到官方程序（先 `.exe` 再 `.cmd`），用当前 Node 跑 `agent/acp-agent.mjs`（成员进程，不在插件宿主里跑，和插件代码分开放），路径经环境变量 `FENG_CLAUDE_EXECUTABLE` 交给它；没装就在这一轮报「找不到官方 claude 程序」。
- 一个会话一个 claude 进程，连着几轮都用它；新开用 `--session-id`，重开用 `--resume` 接上同一段对话，接不上就开一段新的接着做并说一声。
- 只读项目和本机设置（`--setting-sources project,local`），不读用户级全局设置和用户自己配的 MCP（`--strict-mcp-config`）；会话中途也切不到跳过确认；默认禁掉开子会话的工具。
- 审批：claude 要动手前经 `--permission-prompt-tool` 调风的审批工具（只在 127.0.0.1 上听、地址带随机段的 MCP 服务），风转成 ACP 的审批请求问用户，批了才做；等人不设超时。
- claude 的提问工具（AskUserQuestion）转成签条上的选择题，你选的或自己写的，照官方工具参数填进 `answers`（以问题原文为键）交回，claude 拿着答案接着做。
- 三种模式：每次改动都问、自动改文件（只放行工作目录里的改文件，跑命令还问）、只出方案（claude 自己的 plan）；驱动禁止改文件时切到每次都问。换模型、换思考强度、进出只出方案模式在下一轮前重开 claude。
- 输出翻成 ACP：文字、思考、工具调用和结果、上下文用量和估算花费（用订阅时不按这个扣钱）；claude 报的错（没登录、用量到上限这些）说成人话让这一轮失败；停下这一轮立刻结束 claude 和它起的子进程。
- 登录体检：生成并解析 `claude auth status`，以退出码判断登录，提取配置目录和额度重置日期；登录状态与最近一条用量整理成额度视图，识别上下文耗尽。命令由调用方注入的执行器跑，本模块不读登录文件和配置目录。
- 删会话清记录（`server/index.mjs` + `history.mjs`）：订阅 `groups/session-deleted`，只删工作目录正好是 `数据/会话/<编号>` 的那份 claude 记录——`.claude/projects/<工作目录转写名>/` 下 `cwd` 写着这个文件夹的 jsonl，转写撞名时同目录里用户自己项目的记录留着；目录算不出在 `.claude/projects` 下就不删并记一条日志；插件关掉时退订。

## 计划开发

- 将登录与额度解析接入体检和实际用量上报；目前注册表收集了这些函数，体检未使用 Claude 的登录查询。
