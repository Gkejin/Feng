# job-object

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`packages/job-object`（包名 `@feng/job-object`）

Windows 作业对象：成员和插件拉起的子进程跟着父进程一起结束，不留孤儿进程

## 文件

### `index.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `isProcessAlive(pid)` | 函数 |  |
| `spawnInJob(command, args, options)` | 函数 |  |
