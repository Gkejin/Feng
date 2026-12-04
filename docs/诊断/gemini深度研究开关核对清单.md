# Gemini 深度研究开关核对清单（page-changed）

现象（12-04）：`deepResearch:true` 两次都在 15–60 秒内以 `page-changed` 结束，普通提问能 `done`。
本文只做定位与核对，不改代码。所有行号指 `plugins/gemini-bridge/extension/src/content.js`（`gemini.google.com` 的 content script；
`ai-mode-content.js` 只管 `www.google.com/search`，没有深度研究逻辑）。

## 1. `page-changed` 的全部出处

| 行   | 触发条件                                                                 |
| ---- | ------------------------------------------------------------------------ |
| 379  | 等输入框期间 `onGeminiPage()` 为假（hostname 不是 gemini.google.com）    |
| 402  | `deepResearch:true` 时 `findDeepResearchToggle()` 返回 null（开关没找到） |
| 453  | 等「开始研究」期间离开 gemini.google.com                                  |
| 488  | 等回答写完期间离开 gemini.google.com                                      |
| 524  | `beforeunload` / `pagehide`：标签页卸载或整页跳走                        |
| 548  | `handleAsk` 抛异常的统一兜底                                             |

时长判断：379 和 402 都是立刻返回（找到输入框后同步执行，几百毫秒内），与「15–60 秒」不符；
453 / 488 / 524 都要求离开站点或页面卸载；548 是任何一步抛异常（典型：点到已从 DOM 移除的节点、
编辑器被重建后 `execCommand` 报错）。所以核对重点是**点下开关之后页面到底变成了什么**。

## 2. 依赖的选择器与文字

| 行      | 内容                                                                       |
| ------- | -------------------------------------------------------------------------- |
| 52–60   | `SELECTORS.deepResearch`：button/switch/menuitem/menuitemradio/option 的 aria-label 含 Deep Research 或深度研究，共 7 条 |
| 241–268 | `findDeepResearchToggle()`：先按选择器找可见元素，再走文字兜底            |
| 247     | 兜底正则 `deep\s*research` 或 `深度研究`（忽略大小写），匹配 aria-label / title / innerText |
| 248–268 | 兜底扫描范围 `button, [role=switch], [role=menuitem], [role=menuitemradio], [role=option], [role=radio], [role=tab], label, span, div`；尺寸必须在 16–280 宽、14–90 高，命中后取 `closest(button/switch/menuitem/...)` |
| 296–303 | `isActiveToggle()`：只认 `aria-pressed="true"`、`aria-checked="true"`、className 含 `selected/active/checked/mdc-tab--active` |
| 187–229 | `dispatchRealClick()`：按元素中心派发 pointerdown/mousedown/pointerup/mouseup，最后 `el.click()` |
| 62–67   | `SELECTORS.startResearch`：button / role=button 的 aria-label 含 Start research 或开始研究，共 4 条 |
| 269     | `START_RESEARCH_RE`：`开始研究` 或 `start\s*research`（忽略大小写）          |
| 272–294 | `findStartResearch()`：兜底扫描 `button, [role=button], [role=menuitem], [role=menuitemradio], label, span, div`，尺寸 16–320 宽、14–120 高 |
| 11–21 / 166 | `editor` + `findEditor()`：`rich-textarea div.ql-editor[contenteditable="true"]` 起                    |
| 23–31   | `sendButton`：`button.send-button`、aria-label 含 Send message / 发送 等       |
| 33–43   | `stopButton`：判断「还在写」                                           |
| 44–47   | `response`：`model-response` / `.response-container` / `message-content`      |
| 48–50   | `userQuery`：`user-query` / `.user-query-container` 等                        |
| 86–88   | `onGeminiPage()`：`location.hostname === 'gemini.google.com'`                |

## 3. 点击顺序（`handleAsk`，372–460）

1. 374–396：等输入框出现，每 200ms 轮询 `findEditor()`。
2. 398–406（仅 deepResearch）：`findDeepResearchToggle()` → 找不到直接 `page-changed`；没开就 `dispatchRealClick(toggle)` 后 `sleep(400)`。
3. 407–409：`fillEditor(editor, prompt)`——**用的是第 1 步拿到的 editor 引用**，第 2 步若把编辑器重建，这里会填进旧节点。
4. 411–427：点发送。`sendButton` 可见且未 disabled / `aria-disabled!=='true'` 才点，否则往编辑器派发 Enter。
5. 448–462（仅 deepResearch）：最多等 120 秒「开始研究 / Start research」，出现就点一次；期间回答已开始、离开站点、限流就跳出。
6. 464–475：等回答开始 15 秒。
7. 477–518：等回答写完；深度研究要求连续 60 秒无变化且没有停止按钮。

## 4. 需在 Edge 真页面逐条核对的元素

每条记录「有 / 无 + 实际 aria-label、role、尺寸」，并附截图。

1. **入口层级**：深度研究入口直接在输入框工具条上（chip），还是要先点「+」/「工具」/「更多」才展开？记下那个展开按钮的 aria-label。
2. **入口元素本身**：role 是 button / switch / menuitem / menuitemradio / option / radio / tab 中的哪个？aria-label 原文（大小写、括号、是否只有 title 没 aria-label）。
3. **尺寸**：`getBoundingClientRect()` 的宽高是否落在 16–280 × 14–90 之内（超出会被 248–268 的兜底跳过）。
4. **开启状态怎么表达**：`aria-pressed` / `aria-checked` 是否为 `"true"`，还是只靠 class（含 selected / active / checked / mdc-tab--active）？`isActiveToggle`（296）只认这三种。
5. **点开关后 URL**：`/app` → `/app/<id>`，还是跳到别的路径/子域？hostname 是否仍是 `gemini.google.com`（决定 453 / 488 会不会误判）。
6. **是否新标签页 / 整页跳转**：点开关后有没有开新标签或整页跳走（决定 524 的 pagehide 会不会触发）。
7. **输入框是否被重建**：点开关前后 `document.querySelector('div.ql-editor')` 是否是同一个节点（不同就说明第 3 步的 editor 引用已失效）。
8. **发送按钮是否变样**：点开关后发送按钮的 aria-label / disabled / aria-disabled 有没有变化。
9. **「开始研究」确认**：真实文案（开始研究 / Start research / 开始深度研究？）、role、出现在弹窗还是消息气泡、尺寸是否在 16–320 × 14–120。
10. **回答容器**：深度研究的回答还在 `model-response` 里，还是单独的 deep-research 面板 / iframe？`user-query` 是否照常出现（464–475 靠它们判断「回答已开始」）。
11. **账号权限**：账号是否有 Deep Research 权限。无权限时入口根本不出现（对应 402，会立刻失败而不是 15–60 秒，顺手确认即可）。

## 5. Edge 控制台只读片段（只打印，不点击）

在 Gemini 会话页按 F12 → Console 粘贴运行：

```js
(() => {
  const rows = [];
  for (const el of document.querySelectorAll(
    'button,[role="switch"],[role="menuitem"],[role="menuitemradio"],[role="option"],[role="radio"],[role="tab"],label,span,div',
  )) {
    const label =
      (el.getAttribute('aria-label') || '') +
      ' ' +
      (el.getAttribute('title') || '') +
      ' ' +
      (el.innerText || '').slice(0, 80);
    if (!/deep\s*research|深度研究/i.test(label)) continue;
    const r = el.getBoundingClientRect();
    rows.push({
      tag: el.tagName,
      role: el.getAttribute('role'),
      ariaLabel: el.getAttribute('aria-label'),
      title: el.getAttribute('title'),
      pressed: el.getAttribute('aria-pressed'),
      checked: el.getAttribute('aria-checked'),
      cls: String(el.className).slice(0, 60),
      w: Math.round(r.width),
      h: Math.round(r.height),
      text: (el.innerText || '').slice(0, 40),
    });
  }
  console.table(rows);
})();
```

跑两次对比：一次在未展开任何菜单时，一次手动展开「+」/ 工具菜单后。两次都为空说明入口在 iframe / shadow root 里或当前账号没有该功能。

## 6. 回填

| #   | 核对项           | 结果（有/无、aria-label、role、尺寸） | 结论 |
| --- | ---------------- | ------------------------------------- | ---- |
| 1   | 入口层级         |                                       |      |
| 2   | 入口元素 role/文案 |                                     |      |
| 3   | 尺寸             |                                       |      |
| 4   | 开启状态表达     |                                       |      |
| 5   | 点开关后 URL     |                                       |      |
| 6   | 新标签/整页跳转  |                                       |      |
| 7   | 输入框重建       |                                       |      |
| 8   | 发送按钮变化     |                                       |      |
| 9   | 开始研究按钮     |                                       |      |
| 10  | 回答容器         |                                       |      |
| 11  | 账号权限         |                                       |      |
