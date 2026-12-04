# 摸底：Marvis 自动确认怎么认卡，为什么替你选方案、锁住会话

只读代码摸底，2026-12-05，摸底 t655。没启动 Marvis、没点任何卡片、没开浏览器。需求见 `04-二、需求逐条对照.md:14`「Marvis 也进群」：多方案的卡不替你选、发通知等你自己选；自动确认不锁住 Marvis 里正在执行的会话。结论：两处都在自动确认这条链上，认卡本身没错，错在①`clickCard` 对选项卡无条件点第一项，②`listPendingCards` / `clickCard` 每次都要先把侧栏切到目标会话，而服务层每 600 毫秒就调一次。

## 一、认卡的判据（每步带文件:行号）

卡片范围只认三种 `dt-eid`：`xiaobao_ask_user_confirm`、`xiaobao_ask_user_file`、`xiaobao_ask_user_text`（`plugins/member-marvis/driver.mjs:94-95`，由 `askCards` 收）。卡的类型由 `askType` 定：`ask_user_file` → file，`ask_user_text` → text，其余 → confirm（`driver.mjs:96`）。

**按钮文字：不看文字，看 `dt-eid` 后缀。** `askAction(card, true)` 找 `dt-eid` 以 `_yes_btn` 或 `_confirm_btn` 结尾、且不以 `_cancel_btn` 结尾的那个元素；`askAction(card, false)` 找 `_cancel_btn`（`driver.mjs:97-100`）。文字只在两处判已完成：`askDone` 命中「已确认｜已取消｜已完成｜已处理｜已关闭｜已执行」就当这张卡办过了（`driver.mjs:93`）。

**一张卡进待确认列表要同时满足**（`askInfo`，`driver.mjs:105-133`）：

- 有确认按钮（`!yes` 就丢），确认按钮不是「已完成」文字，卡和按钮都不带 `data-mac-test` / `mac_dup_` 测试标记（`driver.mjs:114`）。
- 取消按钮若在但被禁用 → 丢（`driver.mjs:115`），这是「已经办完的卡」的第二个信号。
- 确认按钮禁用时只有两种情况留着：文件卡且有可点的「全选」→ `needSelect`（`driver.mjs:116`）；文本卡且有可点的选项 → `needPick`（`driver.mjs:117`）。两者都不满足就丢（`driver.mjs:118`）。
- **选项个数**：`askOptionEls` 收 `[role="radio"]`、`[role="option"]`、`class` 含 `option`/`Option` 的元素，排除文件卡的「全选」钮，且要求有文字、没禁用、没测试标记、没标已完成（`driver.mjs:101`）。个数就是 `options.length`，只有「大于 0 且确认按钮禁用」才叫 `needPick`（`driver.mjs:117`）——**1 个和 3 个走同一支，没有更多细分**。
- **勾选框**：文件卡的勾选不靠 `input[type=checkbox]`，靠一个「全选」按钮 `dt-eid="xiaobao_ask_user_file_select_all"`（`driver.mjs:116`，点击在 `driver.mjs:629-631`）。卡里有没有输入框由 `askInputOf` 单独报成 `hasInput`（`driver.mjs:102`、`132`），自动确认不用它。
- 卡的身份：`cardId = dt-eid#类型|同类序号|前 80 字`（`askFingerprint`，`driver.mjs:104`；拼装在 `driver.mjs:123`），每次动手前用它重认卡，认不出就放弃（`driver.mjs:608-622`）。

服务层再筛一遍，`eligibleAutoCard`（`plugins/member-marvis/index.mjs:204-214`）：`historical`/`test` 为真、`disabled` 且既不需要全选也不需要选项、正文已含「已确认」等字样、`cardId` 为空，任一命中就不自动点。

## 二、点击流程（`clickCard`，driver.mjs:591-673）

1. **先切会话**：`driver.mjs:594` 调 `openConversation(page, sessionId)` → `driver.mjs:521-536`，内部 `clickConv`（`driver.mjs:144-149`）在侧栏当前项不是这个会话时直接 `item.click()`，然后最多等 4 秒（40×100ms）看它变 active，等不到抛「切到对话后 4 秒还没显示出来」（`driver.mjs:525-530`；抛错在 `driver.mjs:533`）。
2. 记进度 `opened`（`driver.mjs:595-605`）。
3. **每步动手前重查**：`verify` 片段（`driver.mjs:608-616`）确认 active 还是这张会话、用 `cardById` 重认卡、`askInfo` 重看按钮状态；对不上就 `abandon` 记日志并清进度（`driver.mjs:619-622`）。
4. 选全选（`selecting`，`driver.mjs:625-634`）：只有文件卡 `needSelect` 才点「全选」。
5. **选选项（`picking`，`driver.mjs:637-645`）：`const option = askOptionEls(cardNow)[0]; option.click()`——不管卡上有几个方案，一律点第一个**（`driver.mjs:640-641`）。这就是「三个方案被自动选了第一个」的那一行。
6. 点确认（`confirming`，`driver.mjs:648-668`）：最多等 12×50ms 让按钮可点（`driver.mjs:652-661`），期间再查会话和卡片；仍然禁用或已「已完成」就放弃；最后 `wanted.click()`（`driver.mjs:666`）。
7. 记 `clicked`、清进度（`driver.mjs:671-673`）。

三个调用点：风派出去的会话 `index.mjs:358`（`runAutoConfirm` 里，`choice:'confirm'`）；你自己在 Marvis 里开的会话 `index.mjs:784`（`confirmCardsIn`）；审批队列点允许/拒绝 `index.mjs:714`（`handleApprovalDecision`，这条是你本人拍的，本来就该点）。

## 三、为什么锁住会话（原因逐条带行号）

**主因：每 600 毫秒把侧栏切到风派的会话。** `autoConfirmMs` 默认 600（`index.mjs:183`；server 没覆盖，`plugins/member-marvis/server/index.mjs:122-127` 只传了 `pollMs`、`watchMs`）。`runAutoConfirm` 对每个仍在跑的会话调 `driver.listPendingCards(session.conversationId)`（`index.mjs:319-321`），而 `listPendingCards` 第一件事就是 `openConversation`（`driver.mjs:571-572`）→ 侧栏 `item.click()` 切过去（`driver.mjs:144-149`）。你刚新建或切到别的会话，0.6 秒后就被点回执行中的那个；这条路径**点完不切回你原来的会话**（对照：你自己开的会话那条有还原，`index.mjs:841-848`）。

**次因：你自己开的会话那条也走同一个切会话。** `watchOnce` 每 1500 毫秒（`server/index.mjs:126`）→ `driver.peek`（`index.mjs:813`，纯读、不切）→ 但 `index.mjs:826-827` 只要侧栏当前项不归风派就无条件塞进 `targets`，接着 `confirmCardsIn`（`index.mjs:774`）再走一次 `listPendingCards` → 又切一次；点完在 `index.mjs:841-848` 切回 `activeId`，于是两边轮询把界面来回拉。

**占住界面/排队：** 所有界面动作串在一条 `withUiLock` 链上（`driver.mjs:381-386`），切会话那次最长占 4 秒（`driver.mjs:525-530`），CDP 单次调用 60 秒超时（`driver.mjs:219-234`）。你在 Marvis 里的点击不在风这条链上，所以不是「界面卡死」，是「被反复切走」。

**抢窗口的实际程度：** 没有 `Page.bringToFront`、没有 `activate`（在 driver.mjs、index.mjs 里 grep 零命中），不抢系统焦点、不改窗口置顶。但 `CdpPage.open` 一上线就 `Emulation.setFocusEmulationEnabled {enabled:true}`（`driver.mjs:215`），让页面里 `document.hasFocus()` 恒真、`visibilityState` 恒 `visible` → `peek` 报的 `focused`（`driver.mjs:765`）**永远 true** → `index.mjs:828`「Marvis 在后台才去点别的会话」那段实际是死分支（单测里靠假驱动 `focused:false` 才走到，`tests/unit/member-marvis-auto-confirm.test.ts:545`）。真实环境里 `focused` 这个判据不可信。

**旁证（跑的状态被判错）：** `observeDone`（`index.mjs:106-118`）只把 `in_progress|running|generating` 当在跑，`requires_action`（有卡等你）落进「没在跑」→ 连续 2 次就判这一轮跑完（`index.mjs:97`、`115-116`），`prompt` 里的 `waitDone`（`index.mjs:532-550`）因此提前收尾去 `enqueueCards`（`index.mjs:606-607`）；同时 `session.status` 仍是 `running`，600 毫秒那套继续切会话。

## 四、改法一：多方案的卡判成「要本人选」，进审批队列等你批

要改的文件和函数：

- `plugins/member-marvis/driver.mjs` 的 `askInfo`（`driver.mjs:105-133`）：返回值补 `optionCount: options.length`（`options` 文字列表已有，`driver.mjs:131`），`needPick` 语义不动。
- `plugins/member-marvis/driver.mjs` 的 `clickCard`（`driver.mjs:637-645`）：`picking` 那段先看个数——`optionCount > 1` 时不点任何选项、也不点确认，写进度 `step:'needs_human'` 后清记录，抛出带标记的错误（`Object.assign(new Error('卡上有 N 个方案，等本人选'), { code: 'needs_human_options', options })`）；`optionCount === 1` 才按现在的做法点那一项；0 照旧报「选项卡没有可选项目」。
- `plugins/member-marvis/index.mjs` 的 `eligibleAutoCard`（`index.mjs:204-214`）：`Array.isArray(card.options) && card.options.length > 1` → 返回 false，自动确认不碰。
- `plugins/member-marvis/index.mjs` 的 `runAutoConfirm`（`index.mjs:339-410`）：被筛掉的多选项卡收集起来，按 `sessionId+cardId` 去重后调 `enqueueCards(session, cards)`（`index.mjs:511-531`，emit `approvals/command op:'enqueue'`；`buildApprovalCard`（`index.mjs:125-152`）已经把选项原文写进 command 和 `options` 字段，审批卡自带方案清单）；再 `emitAttention(session, 'needs_human', 'Marvis 等你选方案', …)`（`index.mjs:449-453`）让风发通知。
- `plugins/member-marvis/index.mjs` 的 `confirmCardsIn`（`index.mjs:773-806`，你自己开的会话）：同样跳过多选项卡；会话不在 `sessions` 里，走一条不带 session 的入队分支（或只发 attention 加通知），别静默不理。
- `plugins/member-marvis/fake-driver.mjs` 的 `clickCard`（`fake-driver.mjs:87-90`）：现在 `needPick` 时无条件点 `options[0]`，改成多选项抛 `code:'needs_human_options'`，否则单测测不到这条。

要补的单测：

- `plugins/member-marvis/auto-confirm.test.ts`（离线 DOM）：造一张 `ask_user_text` 三选一的卡，断言 `clickCard` 抛出的错误带 `code:'needs_human_options'`、三个 `role=option` 元素 `clicks` 全是 0、确认按钮 `clicks` 是 0、进度文件已清（照 `auto-confirm.test.ts:181-256` 的写法）。
- `tests/unit/member-marvis-auto-confirm.test.ts`（服务层加假驱动）：多选项卡 → `clickCard` 不被调用 confirm、`service.approvals` 多一条、emit 序列里出现 `approvals/command op:'enqueue'` 与 `member/attention reason:'needs_human'`；再守一例单选项卡仍自动确认（护住第 124 行那例「选项首项」行为不改）。

## 五、改法二：轮询不切会话、不抢窗口

要改的文件和函数：

- `plugins/member-marvis/index.mjs` 的 `runAutoConfirm`（`index.mjs:319-321`）：先用 `driver.listConversations()`（`driver.mjs:513-518`，纯读侧栏、不切会话）看这一会话 `status === 'requires_action'` 没有，没有就别调 `listPendingCards`。配套修 `observeDone`（`index.mjs:106-118`）：`requires_action` 不累加 `idleChecks`、也不算 done，避免「有卡等你」被当成跑完提前收尾。
- `plugins/member-marvis/driver.mjs` 的 `listPendingCards`（`driver.mjs:569-586`）与 `clickCard`（`driver.mjs:591-594`）：切会话前把 `activeItem()` 的 key 存下来，读完或点完用 `showConversation(saved)`（`driver.mjs:812-815`）切回；已经 active 就不点（`clickConv` 已有该判断，`driver.mjs:146`）。给这两个函数加 `{ keepActive: true }` 选项，服务层轮询时传；点审批卡时你本人在看，不必还原。
- `plugins/member-marvis/index.mjs` 的 `watchOnce`（`index.mjs:811-850`）：`index.mjs:827` 改成「`activeId` 那行的 `status` 是 `requires_action` 才读卡」，不再无条件塞；`index.mjs:841-848` 的强制切回只在真点过卡时执行（现在一张没点也会走一遍 `showConversation`）。
- 节流：`server/index.mjs:126` 的 `watchMs` 1500 → 3000～5000；`autoConfirmMs`（`index.mjs:183`）600 → 2000 左右（改 `createMarvisService` 的调用参数或默认值）。切会话次数先降下来，界面才不被抢。
- 让路：`runAutoConfirm` 与 `watchOnce` 每轮开头先 `peek()` 记 `activeId`，与上一轮不同（你刚切了会话或新开了一个）这一轮直接跳过。
- `plugins/member-marvis/driver.mjs:215`：`Emulation.setFocusEmulationEnabled` 改成只在真要点击那一段开、点完 `{enabled:false}` 关掉（或整段去掉），`peek` 报的 `focused`（`driver.mjs:765`）才有真实含义，`index.mjs:828` 那支才不是死码。

要补的单测：

- `plugins/member-marvis/auto-confirm.test.ts`：会话不是 `requires_action` 时不调 `listPendingCards`（spy 断言 0 次，照 `auto-confirm.test.ts:558-592` 的 spy 写法）；`listPendingCards` 前后侧栏 active 项不变、侧栏项 `clicks === 0`；点过一张卡后侧栏回到原来那一项。
- `tests/unit/member-marvis-auto-confirm.test.ts`：假驱动 `peek` 报 `focused:false` 且没有 `requires_action` 时 `showConversation` 调用 0 次；只有 `requires_action` 才切一次并切回（需给 `fake-driver.mjs:54-60` 的 `listConversations` 补 `requires_action` 状态与切会话计数）。

## 六、只读边界与仍待定

- 这次没启动 Marvis、没点任何卡片、没开浏览器，所有结论出自代码；真机上「被切走」的观感与 600 毫秒轮询的对应关系，按 `AGENTS.md`「不动用户电脑上已登录的 AI 客户端」，要另建环境实测。
- 需求 `04-二、需求逐条对照.md:14` 还有一句「要先勾选文件的那种由插件按你的批准勾选后再确认」——现在 `clickCard` 的无条件全选（`driver.mjs:629-631`）就是这个做法，改法一不动全选，只动选项卡。
- 接审批队列后 `buildApprovalCard` 的 `command`（`index.mjs:143`）会把方案原样列出，界面侧要不要单独渲染选项列表由指挥定，本次没碰界面。
