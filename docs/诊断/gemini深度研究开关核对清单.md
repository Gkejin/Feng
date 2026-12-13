# Gemini 深度研究开关核对清单（page-changed）

现象（12-04）：`deepResearch:true` 两次都在 15–60 秒内以 `page-changed` 结束，普通提问能 `done`。

结论（12-04 本人截图）：现行页面上深度研究**不在工具条上**，入口是「+ → 更多工具 › → Deep Research」三级菜单。
「+」菜单含：上传文件、从云端硬盘添加、更多上传选项、在 Google 上搜索、制作图片、制作视频、制作音乐、Canvas、更多工具 ›；
「更多工具」子菜单含：Deep Research（悬停提示「获取详细报告」）、学习辅导、个性化智能服务。
选中后输入框里出现「Deep Research」标签，下方多「来源」「文件」两个按钮。
原来的 `findDeepResearchToggle()` 只看页面上有没有写着 Deep Research 的元素，菜单没展开就找不到 → 立刻 `page-changed`。

本文所有行号指 `plugins/gemini-bridge/extension/src/content.js`（`gemini.google.com` 的 content script；
`ai-mode-content.js` 只管 `www.google.com/search`，没有深度研究逻辑）。

## 1. `page-changed` 的全部出处

| 行   | 触发条件                                                                 |
| ---- | ------------------------------------------------------------------------ |
| 527  | 等输入框期间 `onGeminiPage()` 为假（hostname 不是 gemini.google.com）    |
| 558  | 深度研究三步菜单任一步找不到：`page-changed:deep-research:<step>`        |
| 611  | 等「开始研究」期间离开 gemini.google.com                                  |
| 646  | 等回答写完期间离开 gemini.google.com                                      |
| 682  | `beforeunload` / `pagehide`：标签页卸载或整页跳走                        |
| 706  | `handleAsk` 抛异常的统一兜底                                             |

558 的 `<step>` 取值：`plus`（找不到「+」）、`more-tools`（找不到「更多工具」）、`deep-research`（找不到 Deep Research 项）。
出错时直接看这一步就知道卡在哪：`page-changed:deep-research:more-tools` 表示菜单开了但没有「更多工具」这一项。

**待办（本次未改，超出改动范围）**：`plugins/gemini-bridge/server/index.mjs` 用 `reason === 'page-changed'` 精确比对来设
`page-error` 状态条，带上步骤后缀后不再命中，界面只剩错误文字、少了那条状态提示。要恢复就把那处比较改成前缀匹配
（`reason.startsWith('page-changed')`）。连接器 `connector/bridge.mjs` 只是把 reason 当错误文字透传，不受影响。

时长判断：527 立刻返回（找到输入框后同步执行，几百毫秒内），与「15–60 秒」不符；
611 / 646 都要求离开站点；682 要求页面卸载；706 是任何一步抛异常。原 402（开关没找到）正是本次修掉的那条。

## 2. 依赖的选择器与文字

| 行      | 内容                                                                       |
| ------- | -------------------------------------------------------------------------- |
| 52–60   | `SELECTORS.plusButton`：button 的 aria-label 含「+」「上传」「添加」「Upload」「Add」「tools」，共 6 条 |
| 61–70   | `SELECTORS.deepResearch`：button/switch/menuitem/menuitemradio/option 的 aria-label 含 Deep Research 或深度研究，共 7 条 |
| 88      | `MENU_STEP_TIMEOUT_MS` = 5 秒：菜单每一步最多等这么久                     |
| 253–261 | `waitFor(finder, timeoutMs)`：每 100ms 找一次，超时回 null                |
| 264–274 | `findPlusButton()`：先按 `SELECTORS.plusButton` 找可见按钮，再按文字就是 `+` / `＋` 兜底 |
| 278–297 | `findMenuItem(re)`：在 button/menuitem/menuitemradio/option/role=button/label/span/div 里按 aria-label 或整条文字（前缀）找，尺寸 16–400 宽、14–90 高，命中后取 `closest(button/menuitem/...)` |
| 299     | `MORE_TOOLS_RE`：`^(更多工具|more\s*tools)`（前缀匹配，容忍后面的 `›`）    |
| 305–321 | `openDeepResearchMenu()`：点「+」→ 等「更多工具」→ 点它 → 等 Deep Research 项；每步失败回 `{ ok:false, step }` |
| 323–349 | `findDeepResearchToggle()`：先按选择器找可见元素，再走文字兜底（`deep\s*research` / `深度研究`） |
| 378–379 | `DEEP_CHIP_RE`：整条文字正好是 `Deep Research` / `深度研究`                 |
| 380     | `DEEP_PLACEHOLDER_RE`：`你想研究什么` / `what do you want to research`（辅证） |
| 381–383 | `MENU_ANCESTOR_SEL`：menu/menuitem/menuitemradio/option/listbox/dialog —— 菜单里的同名项不算「已开」 |
| 385–397 | `chipIn(scope)`：范围内找文字或 aria-label 正好是 Deep Research 的标签       |
| 400–408 | `findDeepResearchChip()`：从输入框往上三层容器里找这个标签（主判据）        |
| 411–424 | `hasDeepResearchPlaceholder()`：输入框容器的 placeholder / data-placeholder / aria-label 命中「你想研究什么？」 |
| 431–440 | `isActiveToggle(el)`：标签 → 占位字 → 老页面的 `aria-pressed`/`aria-checked`/class 兜底 |
| 443–450 | `waitDeepResearchOn()`：点完 Deep Research 后最多等 5 秒标签出现，等不到也照常往下填词 |
| 198–240 | `dispatchRealClick()`：按元素中心派发 pointerdown/mousedown/pointerup/mouseup，最后 `el.click()` |
| 71–77   | `SELECTORS.startResearch`：button / role=button 的 aria-label 含 Start research 或开始研究，共 4 条 |
| 351     | `START_RESEARCH_RE`：`开始研究` 或 `start\s*research`（忽略大小写）          |
| 354–376 | `findStartResearch()`：兜底扫描 button/role=button/menuitem/…，尺寸 16–320 宽、14–120 高 |
| 12–21 / 177 | `editor` + `findEditor()`：`rich-textarea div.ql-editor[contenteditable="true"]` 起 |
| 23–31   | `sendButton`：`button.send-button`、aria-label 含 Send message / 发送 等       |
| 33–43   | `stopButton`：判断「还在写」                                             |
| 44–47   | `response`：`model-response` / `.response-container` / `message-content`      |
| 48–50   | `userQuery`：`user-query` / `.user-query-container` 等                        |
| 96–99   | `onGeminiPage()`：`location.hostname === 'gemini.google.com'`                |

## 3. 点击顺序（`handleAsk`，517–677）

1. 523–544：等输入框出现，每 200ms 轮询 `findEditor()`。
2. 546–567（仅 deepResearch）：
   - 547：`isActiveToggle(null)` 为真（输入框里已有「Deep Research」标签或占位字已是「你想研究什么？」）就不再动菜单；
   - 549–553：老页面兜底——`findDeepResearchToggle()` 能直接找到开关就点它，等 400ms；
   - 554–563：现行页面——`openDeepResearchMenu()` 连点「+」→「更多工具」→（`findDeepResearchToggle()` 找到的）Deep Research 项，
     每步最多等 5 秒，任一步失败就 `page-changed:deep-research:<step>`；
   - 561–562：`waitDeepResearchOn()` 等输入框里出现「Deep Research」标签（最多 5 秒）；
   - 566：菜单交互可能重建输入框，`editor = findEditor() || editor` 重新取一次。
3. 569–571：`fillEditor(editor, prompt)`。
4. 573–590：点发送。`sendButton` 可见且未 disabled / `aria-disabled!=='true'` 才点，否则往编辑器派发 Enter。
5. 604–626（仅 deepResearch）：最多等 120 秒「开始研究 / Start research」，出现就点一次；期间回答已开始、离开站点、限流就跳出。
6. 628–637：等回答开始 15 秒。
7. 639–677：等回答写完；深度研究要求连续 60 秒无变化且没有停止按钮。

## 4. 仍需在 Edge 真页面核对的元素

12-04 截图已确认入口层级（见开头结论）。剩下这几条只有真页面能给答案，每条记「有 / 无 + 实际值」并附截图。

1. **「+」按钮的 aria-label 原文**：`SELECTORS.plusButton` 按「上传 / 添加 / Upload / Add / tools / +」找；真值不同就要补一条。
2. **「更多工具」项的 role 与文字**：是否带 `›`、是 menuitem 还是普通 div（`findMenuItem` 两种都认，只需确认文字前缀是「更多工具」）。
3. **Deep Research 项的文字**：是否就是 `Deep Research`（英文界面）/ `深度研究`（中文界面），有没有附加说明文字。
4. **标签在哪**：选中后「Deep Research」标签是否落在输入框往上三层容器之内（`findDeepResearchChip` 只找三层）；
   标签的文字或 aria-label 是否正好是 `Deep Research`（带别的字就认不出）。
5. **占位字**：深度研究模式下输入框占位字是否变成「你想研究什么？ / What do you want to research?」。
6. **点完后 URL**：`/app` → `/app/<id>`？hostname 是否仍是 `gemini.google.com`（决定 611 / 646 会不会误判）。
7. **输入框是否被重建**：点菜单前后 `document.querySelector('div.ql-editor')` 是否是同一个节点（第 566 行已重新取，确认够用）。
8. **发送按钮是否变样**：点完 Deep Research 后 aria-label / disabled / aria-disabled 有没有变化。
9. **「开始研究」确认**：真实文案（开始研究 / Start research / 开始深度研究？）、role、弹窗还是消息气泡、尺寸是否在 16–320 × 14–120。
10. **回答容器**：深度研究的回答还在 `model-response` 里，还是单独的 deep-research 面板 / iframe？`user-query` 是否照常出现（628–637 靠它们判断「回答已开始」）。
11. **账号权限**：账号是否有 Deep Research 权限。无权限时菜单里没有 Deep Research 项，会停在 `page-changed:deep-research:deep-research`。

## 5. Edge 控制台只读片段（只打印，不点击）

先手动点开「+」→「更多工具」，再在 Console 粘贴运行，确认每一步的元素都能被按文字找到：

```js
(() => {
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const rows = [];
  for (const el of document.querySelectorAll(
    'button,[role="menuitem"],[role="menuitemradio"],[role="option"],[role="button"],label,span,div',
  )) {
    const text = norm(el.innerText || el.textContent || '');
    const label = norm(el.getAttribute('aria-label') || el.getAttribute('title') || '');
    if (!/deep\s*research|深度研究|更多工具|more\s*tools|^\+$/i.test(text + ' ' + label)) continue;
    const r = el.getBoundingClientRect();
    rows.push({
      tag: el.tagName,
      role: el.getAttribute('role'),
      ariaLabel: label.slice(0, 40),
      text: text.slice(0, 40),
      w: Math.round(r.width),
      h: Math.round(r.height),
    });
  }
  console.table(rows);
})();
```

尺寸要落在「更多工具」项 16–400 × 14–90、Deep Research 项 16–280 × 14–90 之内，超出会被过滤掉。

## 6. 单测

`content.test.js`（`plugins/gemini-bridge/extension/src/`，node:test + 假 DOM，不起浏览器）：

```bash
node --test 'plugins/gemini-bridge/extension/**/*.test.js'
```

Node 24 起 `node --test <目录>` 不再接受目录参数（会当成模块路径报 MODULE_NOT_FOUND），要写 glob。
覆盖：三步都在（点按顺序 `+ → 更多工具 → Deep Research`，出现标签后照常发题）、缺「更多工具」（`page-changed:deep-research:more-tools`，不再往下点）、
缺「+」（`page-changed:deep-research:plus`）、输入框里已有标签（不点菜单直接发题）。

## 7. 回填

| #   | 核对项           | 结果（有/无、aria-label、role、尺寸） | 结论 |
| --- | ---------------- | ------------------------------------- | ---- |
| 1   | 「+」按钮        |                                       |      |
| 2   | 「更多工具」项   |                                       |      |
| 3   | Deep Research 项 |                                       |      |
| 4   | 标签位置/文字    |                                       |      |
| 5   | 占位字           |                                       |      |
| 6   | 点完后 URL       |                                       |      |
| 7   | 输入框重建       |                                       |      |
| 8   | 发送按钮变化     |                                       |      |
| 9   | 开始研究按钮     |                                       |      |
| 10  | 回答容器         |                                       |      |
| 11  | 账号权限         |                                       |      |
