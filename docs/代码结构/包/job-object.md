# job-object

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`packages/job-object`（包名 `@feng/job-object`）

Windows 作业对象：成员和插件拉起的子进程跟着父进程一起结束，不留孤儿进程

## 文件

### `index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `isProcessAlive(pid)` | 函数 | 182 |  |
| `spawnInJob(command, args, options)` | 函数 | 199 |  |
| `readProcessCreationTime(pid, processTable)` | 函数 | 272 | 读进程创建时刻（FILETIME 时间戳），读不到返回 0。processTable 可注入假表。 |
| `killProcessTree(pid, options)` | 函数 | 285 | 按编号结束整棵进程树。先核创建时刻和登记一致，对不上说明编号被复用，不杀并回原因。 |
