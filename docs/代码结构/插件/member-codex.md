# member-codex

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/member-codex`（包名 `@feng/member-codex`）

Codex 成员：生成 codex exec 的无界面启动参数、登录体检命令，解析命令输出

为什么这么做、怎么用：[README](../../../plugins/member-codex/README.md)

## 文件

### `launch.mjs`

Codex 成员适配：headless 启动参数、登录体检、额度识别的解析逻辑。

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `MEMBER_ID` | 常量 | Codex 成员适配：headless 启动参数、登录体检、额度识别的解析逻辑。 |
| `buildLaunchArgs(options)` | 函数 | 生成 codex exec 的 headless 启动参数。续接走 exec resume [SESSION_ID]。 |
| `buildLaunchEnv()` | 函数 | 代码生成配置用的环境：不设置全局禁用变量，记忆由 developer_instructions 逐会话注入。 |
| `buildAuthStatusArgs()` | 函数 | 登录体检命令：codex login status（exit 0 表示已登录）。 |
| `parseAuthStatus(stdout, exitCode)` | 函数 | 解析 codex login status 的输出；文本里出现 not logged in 或 exit 1 都视为未登录。 |
| `checkAuth(executor)` | 函数 | 用注入的执行器跑登录体检。 |
| `parseQuota(events)` | 函数 | 额度识别：从 codex exec --json 的事件流里提取 token 用量。事件形如 { type: 'turn.completed', usage: { input_tokens, cached_input_tokens, output_tokens } }。 |
| `checkQuota(executor, events)` | 函数 | 用注入的执行器跑额度识别（登录体检 + 事件流用量）。 |
