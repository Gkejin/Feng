# 危险动作拦截（guard）插件

给成员干的活装一道闸门：成员一碰到删除、强杀进程、`git push`、改全局配置、碰敏感文件、联网外发这类动作，当场拦下、写清楚为什么，并强制送进审批，不能悄悄执行。

## 已实现

| 功能 | 现状与为什么 |
| --- | --- |
| 五类危险动作 | `rules.mjs` 的 `GUARD_CATEGORIES` 固定五类：`delete`、`push`、`config`、`denylist`、`outbound`。删除认 `rm/rmdir/del/erase/remove-item/rd`；推送认 `git push`；配置认 `git config --global` 和 `.claude/.npmrc/.gitconfig/%appdata%/appdata`；敏感文件认 `.ssh/.aws/.kube`、浏览器配置、`%appdata%\...个人助手/风`、`个人助手配置`、`运行数据缓存`；外发认 `curl/wget/invoke-webrequest/iwr/fetch/axios/http.request`。强杀进程（`taskkill/kill/pkill/killall` 带 `/F`、`-9` 或 `force`）和带 `force` 的删除也算危险，归到 `delete`。 |
| 硬清单先于白名单 | `rules.mjs` 的 `evaluateAction` 先看硬清单：删除命令只要有一条路径落在工作副本或任务卡白名单之外就拦，注释写明就算路径在白名单里也不自动放行；强杀进程、带 `force` 的删除、`git push`、全局配置、敏感文件、联网外发都直接拦。这个顺序是故意的，免得白名单把危险动作洗白。 |
| 工作副本白名单 | `withinScope` 把路径、工作副本和 `allowedPaths` 都统一成斜杠、小写再比，路径必须落在其中一条下面（或等于它）；非删除动作带路径却不全在允许范围内，按「路径不在白名单工作副本内」拦下。 |
| 闸门总开关 | `evaluateAction` 收到 `enabled: false` 时五类动作全放行，规则写「闸门已关闭」；`server/index.mjs` 里默认开着，`guard/command` 的 `setEnabled` 能改，`state` 能问当前开没开和攒了哪些命中。 |
| 认成员动作 | `parseMemberUpdate` 只吃 ACP `member/update` 里的 `tool_call`，从 JSON 文本里取出 `memberId`、`sessionId`、`taskId`、`command`、`paths`、`workCopy`、`allowedPaths`；不是 `tool_call` 或没命令就当没看见。 |
| 命中后发事件、记审计、进审批 | `server/index.mjs` 订阅 `member/update`，命中就 `buildHit` 攒一条带编号、任务号、命令、路径、规则和时间戳的记录，发 `guard/hit`，再发一条 `audit/entry`（`kind: guard_hit`），最后给审批插件发 `approvals/command` 的 `enqueue`，把审批卡塞进队列。 |
| 审批卡写清来龙去脉 | `cardFor` 给每张卡写来源 `guard`、任务号、审批单号 `ap-...`、命令、路径、工作副本、能不能撤销（`push` 和 `config` 算可逆，其他不算）、为什么拦、不拦的后果和改法；删除、推送、配置三类写「改动可能收不回来」，其余写「可能超出这次任务允许的范围」。 |
| 退出时收监听 | `server/index.mjs` 的 `ctx.effect` 返回清理函数，插件关掉时把 `member/update` 和 `guard/command` 两个监听都停掉，不留悬挂的回调。 |

## 计划开发

- 闸门自己的界面还没做：`client/index.mjs` 的 `mount()` 现在是空的（注释写明 M7 只做后端），命中后目前靠 `guard/hit` 事件和审批卡给用户看，没有专门的开关和命中列表界面。
