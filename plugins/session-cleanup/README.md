# 清理帮手对话（session-cleanup）插件

设置页里的「清理帮手对话」：每天自动把派活用过、已经不用的帮手对话清掉，也能自己挑几条马上清；只碰风和 Marvis 干活留下的对话，用户在群里跟风聊天留下的会话和别的对话不列也不碰，清掉的进回收站。

## 已实现

| 功能 | 现状与为什么 |
| --- | --- |
| 每天自动清一次 | `server/index.mjs`：装好后先等 10 分钟（躲开启动时的会话恢复），之后每 24 小时跑一次 `cleanAll`。上一轮没跑完就跳过这一拍；定时器连同命令监听在卸载时一起清掉，卸载后再推进时间也不会再跑。删不删全由脚本里的保护规则定。 |
| 自动清哪些对话 | `scripts/清理辅助蜂群会话.cjs` 的 `collect()`／`plan()`／`run()`：只认派活登记表里登记过的会话；风的家 `sessions` 下没登记的群聊会话（含 `h-` 哈希编号）不碰，只有回执、台账或待派队列里对得上编号的才收；Claude 会话由用户自己删；回执还写着「等回答」且不满 24 小时的会话不删（超时照删并写明原因）；待派队列还要 `--resume`／`--continue` 接着用的连 `--force` 也不删；会话路径是目录时按里面最新文件的修改时间算，最近 15 分钟有改动（还在跑）的不删；Marvis 侧栏显示还在跑或读不到界面的不删；时间读不到的标「时间读不到，留着」不删；其余不在用的会话点一次清理就清掉，不再按天数或交回时间留。 |
| 只列帮手留下的对话 | `client/ui/session.ts` 的 `isExecutionCli()` 只留 `风` 和 `marvis`，`client/ui/SessionCleanup.tsx` 的表格也只画这两类；Claude 等别的对话不进列表、不进删除参数。界面写明「只列风和 Marvis 干活留下的对话，别的对话不列也不碰」。 |
| 按条挑、按条删 | `client/ui/SessionCleanup.tsx` 每条一个勾选框，另有「全选」和「清理选中的 N 条」；`client/ui/session.ts` 的 `toggleSelected()`／`setSelectedAll()` 只挑这两类编号，`cleanSelected()` 一次命令只发这些编号；`server/index.mjs` 的 `buildCleanupArgs()` 转成 `cleanSome`。 |
| 先演示、再真删 | `client/ui/session.ts` 的 `cleanSelected()` 连发两次 `cleanSome`：第一遍不带确认（脚本加 `--dry-run` 只演示），第二遍带确认才真删；`server/index.mjs` 的 `handleSessionCleanupCommand()` 一次命令只跑一遍脚本，确认标记只决定带不带 `--dry-run`。点一次按钮走完两步。 |
| 清掉的进回收站、留下的写明原因 | `scripts/清理辅助蜂群会话.cjs` 的 `apply()`／`recycle()` 把文件和临时项分批送回收站、不弹确认，Marvis 对话走它自己的界面删、不留副本；`client/ui/session.ts` 的 `readKept()` 只取原因第一句，`client/ui/SessionCleanup.tsx` 在组底列「留着 N 条没清」及各自原因（如「最近 15 分钟有改动，还在跑」「回执还写着等回答」）。 |
| 顺带清临时目录 | `scripts/清理辅助蜂群会话.cjs` 的 `scanTemp()` 按前缀认任务卡和自测留下的临时项，`--list` 只列、`--clean` 送回收站；`%TEMP%\claude\`、30 分钟内改动过的、运行时文件和有活 lock 的都不动，调研抓的网页副本和截图只列出不删。 |
| 脚本位置可配置、坏行不挡列表 | `server/index.mjs` 的 `readScriptPath()` 先看环境变量和 `设置.json`，都没有就用自带的 `scripts/清理辅助蜂群会话.cjs`；`parseJsonLines()` 跳过坏行，一条坏记录不挡整张列表。`exec.mjs` 用基座给的受控执行器按 Node 模式跑脚本，单测注入假执行器不会真删文件。 |

## 计划开发

暂无。
