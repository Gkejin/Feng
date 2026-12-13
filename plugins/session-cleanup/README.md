# 清理帮手对话（session-cleanup）插件

设置页里的「清理帮手对话」：每天自动把派活用过、已经不用的帮手对话清掉，也能自己挑几条马上清；只碰风和 Marvis 干活留下的对话，用户在群里跟风聊天留下的会话和别的对话不列也不碰。删由各家成员服务做：风进回收站能还原，Antigravity 和 Marvis 由它们自己删。

## 已实现

| 功能 | 现状与为什么 |
| --- | --- |
| 每天自动清一次 | server/index.mjs：装好后先等 10 分钟（躲开启动时的会话恢复），之后每 24 小时跑一次 cleanAll。上一轮没跑完就跳过这一拍；定时器连同命令监听在卸载时一起清掉，卸载后再推进时间也不会再跑。 |
| 脚本只列和判 | scripts/清理辅助蜂群会话.cjs 的 collect()／plan()：--list 只列、--plan 只输出能删的条目（带 cli、会话号、路径）和留下的原因，自己不删任何文件。只认派活登记过的会话；没登记的群聊会话（含 h- 哈希编号）不碰，Claude 由用户自己删；回执还写着「等回答」且不满 24 小时的留着（超时照删并写明原因）；待派队列还要接着用的连 --force 也不删；最近 15 分钟有改动、Marvis 界面读不到或侧栏显示还在跑的都不删。 |
| 真删按成员调服务 | server/index.mjs 的 deleteByMembers()：真删那一步从脚本拿计划，按成员分组调 ctx 的 member-feng:service、member-antigravity:service、member-marvis:service 的 deleteSessions；删成的用脚本 --forget 从清单划掉。汇总只把真删掉的算「清掉了」，成员标 missing（文件本来就不在）的单列一句「本来就不在」，没删成的按成员给的原因单列。成员插件没开的那家整批留下，原因写「成员插件关着，删不了」；成员回的失败原因原样写进留下的原因。演示那一步只要计划，不调成员。 |
| 按条挑、按条删 | client/ui/session.ts 的 toggleSelected()／cleanSelected() 只挑风、Antigravity、Marvis 的编号，buildCleanupArgs() 转成 cleanSome；先演示一遍，再带 confirm 真删一遍。 |
| 结果照旧回界面 | server/index.mjs 发 session-cleanup/state：删了几条、留下的按原因数条数；界面只按服务端给的结果画，不改界面代码。 |
| 每次跑都留回执 | receipts.mjs：每次真跑（每天自动、设置页手动删、删群会话顺带清）往插件数据目录的 `清理回执.jsonl` 追加一行，记时刻、触发方式、看了几条、删了几条、按成员分、删不掉的条数和原因摘要，只留最近 90 行；脚本没设置、跑挂、超时也留一行写明原因。回执不记会话编号、路径和对话正文。服务 `session-cleanup:receipts` 的 `recentReceipts()` 按时间倒序取最近几次（默认 5 行），界面据此写「上次清理：几点，删了几条」。 |
| 清单维护与坏行兜底 | --register 记派活会话，--forget 划掉删成的；parseJsonLines() 跳过坏行，一条坏记录不挡整张列表。readScriptPath() 先看环境变量和设置.json，都没有用自带脚本。 |

## 计划开发

暂无。
